import crypto from 'crypto';
import { BrowserWindow, MessageChannelMain, clipboard, type MessagePortMain, type WebContents } from 'electron';
import {
  createMirrorSessionConfig,
  type AndroidKeyCode,
  type KeyInputCommand,
  type LiveSnapshotReply,
  type LogcatEntry,
  type LogcatFilter,
  type MirrorDeviceInfo,
  type MirrorSessionConfigInput,
  type ScreenshotImage,
  type ScrollInputCommand,
  type StreamMetrics,
  type StreamSessionState,
  type TouchInputCommand,
  type TransferResult
} from '../../../shared/mirror-types';
import { encodeWireMediaPacket } from '../../../shared/mirror/wire-frame-codec';
import { IPC_CHANNELS } from '../../../shared/ipc-events';
import { AdbFallbackInputAdapter } from './adb-input-fallback';
import { AdbMirrorAdapter } from './adb-mirror-adapter';
import { ScrcpySessionManager } from './scrcpy-session-manager';

type StateListener = (state: StreamSessionState) => void;
type MetricsListener = (metrics: StreamMetrics) => void;
type ClipboardListener = (payload: { deviceId: string; text: string }) => void;
type LogcatListener = (payload: { deviceId: string; entry: LogcatEntry }) => void;

/**
 * Coordinates Android Device Mirror sessions inside Neemo:
 * - Zero-Base64 binary frame delivery via Electron `MessageChannelMain`
 * - Zero-ADB live canvas snapshots (with `adb exec:screencap -p` fallback)
 * - Low-latency HID touch, scroll, key, clipboard, APK drag-and-drop & file sync
 * - Physical screen ALWAYS ON invariant (`stayAwake=true`, `turnScreenOff=false`, `powerOffOnClose=false`)
 */
export class MirrorManager {
  private static initialized = false;
  private static mainWindowGetter: (() => BrowserWindow | null) | null = null;
  private static devicePorts = new Map<string, MessagePortMain>();
  private static deviceWebContents = new Map<string, WebContents>();
  private static pendingSnapshots = new Map<string, (img: ScreenshotImage | null) => void>();
  private static activeLogcatStops = new Map<string, () => void>();

  private static stateListeners = new Set<StateListener>();
  private static metricsListeners = new Set<MetricsListener>();
  private static clipboardListeners = new Set<ClipboardListener>();
  private static logcatListeners = new Set<LogcatListener>();

  public static readonly adbAdapter = new AdbMirrorAdapter();
  private static readonly fallbackInput = new AdbFallbackInputAdapter(MirrorManager.adbAdapter.socketClient, {
    readText: () => clipboard.readText(),
    writeText: (text: string) => clipboard.writeText(text)
  });

  public static readonly streamManager = new ScrcpySessionManager({
    tunnelDriver: MirrorManager.adbAdapter.socketClient,
    fallbackInput: MirrorManager.fallbackInput,
    liveFrameProvider: {
      captureFrame: (deviceId, opts) => MirrorManager.requestLiveFrameFromRenderer(deviceId, opts)
    },
    onSessionLifecycle: (deviceId, active) => {
      MirrorManager.adbAdapter.markMirroringState(deviceId, active);
      MirrorManager.syncBackgroundThrottling();
    }
  });

  public static init(opts: { getMainWindow: () => BrowserWindow | null }): void {
    this.mainWindowGetter = opts.getMainWindow;
    this.initialized = true;
  }

  public static onStateChanged(cb: StateListener): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  public static onMetrics(cb: MetricsListener): () => void {
    this.metricsListeners.add(cb);
    return () => this.metricsListeners.delete(cb);
  }

  public static onClipboardFromDevice(cb: ClipboardListener): () => void {
    this.clipboardListeners.add(cb);
    return () => this.clipboardListeners.delete(cb);
  }

  public static onLogcat(cb: LogcatListener): () => void {
    this.logcatListeners.add(cb);
    return () => this.logcatListeners.delete(cb);
  }

  public static handleSnapshotReply(reply: LiveSnapshotReply): void {
    const resolve = this.pendingSnapshots.get(reply.requestId);
    if (!resolve) return;
    this.pendingSnapshots.delete(reply.requestId);
    if (!reply.dataBase64) {
      resolve(null);
      return;
    }
    resolve({
      mimeType: reply.mimeType,
      dataBase64: reply.dataBase64,
      widthPx: reply.widthPx,
      heightPx: reply.heightPx,
      source: 'live_mirror'
    });
  }

  public static async getDeviceDetails(deviceId: string): Promise<MirrorDeviceInfo> {
    return await this.adbAdapter.getDeviceDetails(deviceId);
  }

  public static getSessions(): StreamSessionState[] {
    return this.streamManager.getAllSessions();
  }

  public static attachPortToSender(deviceId: string, sender: WebContents): boolean {
    const sess = this.streamManager.getSession(deviceId);
    if (!sess || (sess.status !== 'active' && sess.status !== 'starting')) return false;

    this.installFramePort(deviceId, sender);
    const senderPort = this.devicePorts.get(deviceId);
    if (senderPort) {
      for (const cfgPkt of this.streamManager.getCachedConfigPackets(deviceId)) {
        try {
          senderPort.postMessage(encodeWireMediaPacket(cfgPkt));
        } catch {
          /* ignore */
        }
      }
    }
    void this.streamManager.requestKeyFrame(deviceId);
    return true;
  }

  public static async startMirroring(rawConfig: MirrorSessionConfigInput, sender: WebContents): Promise<StreamSessionState> {
    await this.adbAdapter.requireReadyDevice(rawConfig.deviceId);
    const config = createMirrorSessionConfig(rawConfig);

    this.installFramePort(config.deviceId, sender);

    try {
      return await this.streamManager.startSession(config, {
        onVideoPacket: pkt => {
          const port = this.devicePorts.get(config.deviceId);
          if (!port) return;
          try {
            port.postMessage(encodeWireMediaPacket(pkt));
          } catch {
            /* port closed while tab unmounted */
          }
        },
        onAudioPacket: pkt => {
          const port = this.devicePorts.get(config.deviceId);
          if (!port) return;
          try {
            port.postMessage(encodeWireMediaPacket(pkt));
          } catch {
            /* ignore */
          }
        },
        onMetrics: metrics => {
          for (const l of this.metricsListeners) l(metrics);
        },
        onClipboardFromDevice: text => {
          try {
            clipboard.writeText(text);
          } catch {
            /* clipboard unavailable */
          }
          for (const l of this.clipboardListeners) l({ deviceId: config.deviceId, text });
        },
        onStateChange: state => {
          for (const l of this.stateListeners) l(state);
        }
      });
    } catch (err) {
      this.closeDevicePort(config.deviceId);
      throw err;
    }
  }

  public static async stopMirroring(deviceId: string): Promise<void> {
    this.closeDevicePort(deviceId);
    await this.streamManager.stopSession(deviceId);
  }

  public static async reconfigureBitrate(deviceId: string, bitrateMbps: number): Promise<void> {
    await this.streamManager.reconfigureBitrate(deviceId, bitrateMbps);
  }

  public static async requestKeyFrame(deviceId: string): Promise<void> {
    await this.streamManager.requestKeyFrame(deviceId);
  }

  public static async captureScreenshot(
    deviceId: string,
    options?: { readonly maxWidth?: number; readonly quality?: number }
  ): Promise<ScreenshotImage> {
    await this.adbAdapter.requireReadyDevice(deviceId);
    const live = await this.streamManager.captureLiveFrame(deviceId, options);
    if (live) return live;
    return await this.adbAdapter.captureAdbScreenshot(deviceId, options);
  }

  public static sendTouch(cmd: TouchInputCommand): void {
    void this.streamManager.sendTouch(cmd).catch(() => undefined);
  }

  public static sendScroll(cmd: ScrollInputCommand): void {
    void this.streamManager.sendScroll(cmd).catch(() => undefined);
  }

  public static sendKey(cmd: KeyInputCommand): void {
    void this.streamManager.sendKey(cmd).catch(() => undefined);
  }

  public static async pressAndroidKey(deviceId: string, key: AndroidKeyCode): Promise<void> {
    await this.streamManager.pressAndroidKey(deviceId, key);
  }

  public static async rotateDevice(deviceId: string): Promise<void> {
    await this.streamManager.rotateDevice(deviceId);
  }

  public static async expandNotifications(deviceId: string): Promise<void> {
    await this.streamManager.expandNotifications(deviceId);
  }

  public static async syncClipboardToDevice(deviceId: string, text: string, paste = false): Promise<void> {
    await this.streamManager.setDeviceClipboard(deviceId, text, paste);
  }

  public static async installApk(deviceId: string, localPath: string): Promise<TransferResult> {
    return await this.adbAdapter.installApk(deviceId, localPath);
  }

  public static async pushFile(deviceId: string, localPath: string, remotePath: string): Promise<TransferResult> {
    return await this.adbAdapter.pushFile(deviceId, localPath, remotePath);
  }

  public static async pullFile(deviceId: string, remotePath: string, localPath: string): Promise<TransferResult> {
    return await this.adbAdapter.pullFile(deviceId, remotePath, localPath);
  }

  public static async readLogs(deviceId: string, filter?: LogcatFilter): Promise<readonly LogcatEntry[]> {
    return await this.adbAdapter.readLogs(deviceId, filter);
  }

  public static startLogcat(deviceId: string): void {
    this.activeLogcatStops.get(deviceId)?.();
    const stop = this.adbAdapter.streamLogcat(deviceId, entry => {
      for (const l of this.logcatListeners) l({ deviceId, entry });
    });
    this.activeLogcatStops.set(deviceId, stop);
  }

  public static stopLogcat(deviceId: string): void {
    this.activeLogcatStops.get(deviceId)?.();
    this.activeLogcatStops.delete(deviceId);
  }

  public static async runShell(deviceId: string, command: string): Promise<string> {
    return await this.adbAdapter.runShell(deviceId, command);
  }

  public static async stopAll(): Promise<void> {
    for (const stop of this.activeLogcatStops.values()) stop();
    this.activeLogcatStops.clear();
    for (const id of [...this.devicePorts.keys()]) this.closeDevicePort(id);
    await this.streamManager.stopAll();
  }

  private static installFramePort(deviceId: string, sender: WebContents): void {
    this.closeDevicePort(deviceId);
    const { port1, port2 } = new MessageChannelMain();
    port1.start();
    this.devicePorts.set(deviceId, port1);
    this.deviceWebContents.set(deviceId, sender);
    if (!sender.isDestroyed()) {
      sender.postMessage(IPC_CHANNELS.MIRROR_FRAME_PORT, deviceId, [port2]);
    }
  }

  private static closeDevicePort(deviceId: string): void {
    const port = this.devicePorts.get(deviceId);
    if (port) {
      this.devicePorts.delete(deviceId);
      try {
        port.close();
      } catch {
        /* ignore */
      }
    }
    this.deviceWebContents.delete(deviceId);
  }

  private static syncBackgroundThrottling(): void {
    const win = this.mainWindowGetter?.();
    if (!win || win.isDestroyed()) return;
    const anyActive = this.streamManager.getAllSessions().some(s => s.status === 'active' || s.status === 'starting');
    try {
      win.webContents.setBackgroundThrottling(!anyActive);
    } catch {
      /* ignore */
    }
  }

  private static async requestLiveFrameFromRenderer(
    deviceId: string,
    options?: { readonly maxWidth?: number; readonly quality?: number }
  ): Promise<ScreenshotImage | null> {
    const target = this.deviceWebContents.get(deviceId) ?? this.mainWindowGetter?.()?.webContents ?? null;
    if (!target || target.isDestroyed()) return null;

    const requestId = crypto.randomUUID();
    return await new Promise<ScreenshotImage | null>(resolve => {
      const timer = setTimeout(() => {
        this.pendingSnapshots.delete(requestId);
        resolve(null);
      }, 800);

      this.pendingSnapshots.set(requestId, img => {
        clearTimeout(timer);
        resolve(img);
      });

      target.send(IPC_CHANNELS.MIRROR_REQUEST_LIVE_SNAPSHOT, {
        requestId,
        deviceId,
        ...(options?.maxWidth !== undefined ? { maxWidth: options.maxWidth } : {}),
        ...(options?.quality !== undefined ? { quality: options.quality } : {})
      });
    });
  }
}

