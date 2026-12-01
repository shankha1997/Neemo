import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import net from 'net';
import path from 'path';
import {
  StreamError,
  StreamInvariantViolationError,
  assertScreenAlwaysOnPolicy,
  type AndroidKeyCode,
  type EncodedMediaPacket,
  type KeyInputCommand,
  type MirrorConnectionType,
  type MirrorSessionConfig,
  type ScreenshotImage,
  type ScrollInputCommand,
  type StreamMetrics,
  type StreamSessionState,
  type SwipeGesture,
  type TouchInputCommand
} from '../../../shared/mirror-types';
import { VideoStreamDemuxer } from '../../../shared/mirror/nal-demuxer';
import { OpusAudioDemuxer } from '../../../shared/mirror/opus-demuxer';
import { AdaptiveWirelessController } from './adaptive-bitrate';
import { AnnexBAccessUnitFramer } from './annexb-framer';
import { LatencyBitrateController } from './latency-controller';
import {
  DEVICE_MIRROR_SERVER_PROTOCOL,
  SCRCPY_KEYCODES,
  ScrcpyDeviceControlParser,
  ScrcpyPacketStreamParser,
  buildScrcpyServerArgs,
  decodeCodecTag,
  encodeExpandNotifications,
  encodeInjectKeycode,
  encodeInjectScrollEvent,
  encodeInjectText,
  encodeInjectTouchEvent,
  encodeRequestKeyFrame,
  encodeRotateDevice,
  encodeSetBitrate,
  encodeSetClipboard,
  parseScrcpyVideoHeader
} from './scrcpy-protocol';

export interface AdbTunnelDriver {
  execText(serial: string, command: string): Promise<string>;
  openDeviceService(serial: string, service: string): Promise<{ readonly socket: net.Socket; close(): void }>;
  forward(serial: string, localSpec: string, remoteSpec: string, noRebind?: boolean): Promise<void>;
  removeForward(serial: string, localSpec: string): Promise<void>;
  syncPush(serial: string, remotePath: string, data: Uint8Array): Promise<void>;
}

export interface FallbackInputDriver {
  sendTouch(command: TouchInputCommand): Promise<void>;
  sendScroll(command: ScrollInputCommand): Promise<void>;
  sendKey(command: KeyInputCommand): Promise<void>;
  tap(deviceId: string, x: number, y: number): Promise<void>;
  longPress(deviceId: string, x: number, y: number, durationMs: number): Promise<void>;
  swipe(gesture: SwipeGesture): Promise<void>;
  typeText(deviceId: string, text: string, submit?: boolean): Promise<void>;
  pressAndroidKey(deviceId: string, key: AndroidKeyCode): Promise<void>;
  rotateDevice(deviceId: string): Promise<void>;
  expandNotifications(deviceId: string): Promise<void>;
  getDesktopClipboard(): Promise<string>;
  setDesktopClipboard(text: string): Promise<void>;
  setDeviceClipboard(deviceId: string, text: string, pasteImmediately?: boolean): Promise<void>;
}

export interface LiveFrameProvider {
  captureFrame(
    deviceId: string,
    options?: { readonly maxWidth?: number; readonly quality?: number }
  ): Promise<ScreenshotImage | null>;
}

export interface StreamSessionCallbacks {
  readonly onVideoPacket: (packet: EncodedMediaPacket) => void;
  readonly onAudioPacket: (packet: EncodedMediaPacket) => void;
  readonly onMetrics: (metrics: StreamMetrics) => void;
  readonly onClipboardFromDevice: (text: string) => void;
  readonly onStateChange: (state: StreamSessionState) => void;
}

export interface ScrcpySessionManagerOptions {
  readonly tunnelDriver: AdbTunnelDriver;
  readonly fallbackInput?: FallbackInputDriver;
  readonly liveFrameProvider?: LiveFrameProvider;
  readonly scrcpyServerPath?: string;
  readonly getDeviceConnectionType?: (deviceId: string) => MirrorConnectionType;
  readonly onSessionLifecycle?: (deviceId: string, active: boolean) => void;
}

interface ActiveSession {
  readonly sessionId: string;
  readonly deviceId: string;
  state: StreamSessionState;
  readonly callbacks: StreamSessionCallbacks;
  readonly adaptiveController: AdaptiveWirelessController;
  readonly videoDemuxer: VideoStreamDemuxer;
  readonly opusDemuxer: OpusAudioDemuxer;
  controlSocket: net.Socket | null;
  videoSocket: net.Socket | null;
  audioSocket: net.Socket | null;
  serverProcessConn: { close(): void } | null;
  forwardedLocalSpec: string | null;
  metricsTimer: ReturnType<typeof setInterval> | null;
  clipboardSeq: bigint;
  widthPx: number;
  heightPx: number;
  physicalW: number;
  physicalH: number;
  frameCountWindow: number;
  bytesWindow: number;
  droppedFrames: number;
  keyframeCount: number;
  lastMetricsTimeMs: number;
  disposed: boolean;
  framer: AnnexBAccessUnitFramer | null;
  restartTimer: ReturnType<typeof setTimeout> | null;
  gesture: { downX: number; downY: number; lastX: number; lastY: number; downAt: number; moved: boolean } | null;
  scrollAcc: { v: number; h: number; x: number; y: number } | null;
  scrollBusy: boolean;
  healStream: (() => void) | null;
  latency: LatencyBitrateController | null;
}

const SCREENRECORD_SEGMENT_SEC = 175;
const TAP_SLOP_PX = 14;
const LONG_PRESS_MS = 450;

async function allocateEphemeralPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(err => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function connectTcpWithRetry(port: number, retries = 25, delayMs = 80): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    let attempt = 0;
    const tryConnect = () => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.setNoDelay(true);
      socket.once('connect', () => resolve(socket));
      socket.once('error', err => {
        socket.destroy();
        attempt += 1;
        if (attempt >= retries) reject(err);
        else setTimeout(tryConnect, delayMs);
      });
    };
    tryConnect();
  });
}

async function connectAndReadDummyByte(
  port: number,
  serverFailure: () => string | null,
  attempts = 100,
  delayMs = 100
): Promise<{ readonly socket: net.Socket; readonly reader: SocketReader }> {
  for (let i = 0; i < attempts; i++) {
    const failure = serverFailure();
    if (failure) throw new StreamError(`Device server failed to start: ${failure}`);
    const socket = await connectTcpWithRetry(port, 5, delayMs);
    const reader = new SocketReader(socket);
    const ok = await reader.read(1, 2500).then(
      () => true,
      () => false
    );
    if (ok) return { socket, reader };
    reader.detach();
    socket.destroy();
    await new Promise(r => setTimeout(r, delayMs));
  }
  throw new StreamError('Timed out waiting for the device server');
}

class SocketReader {
  private buf: Buffer = Buffer.alloc(0);
  private pending: { n: number; resolve: (b: Buffer) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> | null } | null = null;
  private closed = false;
  private readonly onData = (chunk: Buffer) => {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    this.pump();
  };
  private readonly onClose = () => {
    this.closed = true;
    this.pump();
  };

  constructor(private readonly socket: net.Socket) {
    socket.on('data', this.onData);
    socket.on('close', this.onClose);
    socket.on('end', this.onClose);
    socket.on('error', this.onClose);
  }

  read(n: number, timeoutMs = 10_000): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        reject(new StreamError(`Timed out reading ${n} bytes from device`));
      }, timeoutMs);
      this.pending = { n, resolve, reject, timer };
      this.pump();
    });
  }

  detach(): Buffer {
    this.socket.off('data', this.onData);
    this.socket.off('close', this.onClose);
    this.socket.off('end', this.onClose);
    this.socket.off('error', this.onClose);
    const rest = this.buf;
    this.buf = Buffer.alloc(0);
    return rest;
  }

  private pump(): void {
    const p = this.pending;
    if (!p) return;
    if (this.buf.length >= p.n) {
      this.pending = null;
      if (p.timer) clearTimeout(p.timer);
      const out = this.buf.subarray(0, p.n);
      this.buf = this.buf.subarray(p.n);
      p.resolve(out);
    } else if (this.closed) {
      this.pending = null;
      if (p.timer) clearTimeout(p.timer);
      p.reject(new StreamError('Device stream closed'));
    }
  }
}

export class ScrcpySessionManager {
  private readonly sessions = new Map<string, ActiveSession>();
  private readonly tunnel: AdbTunnelDriver;

  constructor(private readonly options: ScrcpySessionManagerOptions) {
    this.tunnel = options.tunnelDriver;
  }

  public resolveScrcpyServerPath(): string | null {
    const candidates: string[] = [];
    if (this.options.scrcpyServerPath) candidates.push(this.options.scrcpyServerPath);
    if (process.env.NEEMO_MIRROR_SERVER_JAR) candidates.push(process.env.NEEMO_MIRROR_SERVER_JAR);
    if (process.env.MIRROR_SERVER_PATH) candidates.push(process.env.MIRROR_SERVER_PATH);
    if (process.resourcesPath) {
      candidates.push(path.join(process.resourcesPath, 'bin', 'devicemirror-server.jar'));
    }
    candidates.push(path.resolve(process.cwd(), 'bin', 'devicemirror-server.jar'));
    candidates.push(path.resolve(__dirname, '../../bin/devicemirror-server.jar'));
    candidates.push(path.resolve(__dirname, '../../../bin/devicemirror-server.jar'));

    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  public getSession(deviceId: string): StreamSessionState | null {
    return this.sessions.get(deviceId)?.state ?? null;
  }

  public getAllSessions(): StreamSessionState[] {
    return [...this.sessions.values()].map(s => s.state);
  }

  /**
   * Returns cached parameter sets (SPS/PPS/VPS and OpusHead) for an already-active session so a
   * newly-mounted renderer canvas can begin decoding immediately after an IDR request.
   */
  public getCachedConfigPackets(deviceId: string): EncodedMediaPacket[] {
    const session = this.sessions.get(deviceId);
    if (!session) return [];
    const packets: EncodedMediaPacket[] = [];
    const videoCfg = session.videoDemuxer.getCachedConfigHeader();
    if (videoCfg && videoCfg.byteLength > 0) {
      packets.push({
        kind: 'video',
        codec: session.state.config.codec,
        ptsUs: 0n,
        isConfig: true,
        isKeyFrame: false,
        captureTimestampMs: Date.now(),
        data: videoCfg
      });
    }
    const audioCfg = session.opusDemuxer.getCachedConfigHeader();
    if (audioCfg && audioCfg.byteLength > 0) {
      packets.push({
        kind: 'audio',
        codec: 'opus',
        ptsUs: 0n,
        isConfig: true,
        isKeyFrame: true,
        captureTimestampMs: Date.now(),
        data: audioCfg
      });
    }
    return packets;
  }

  public async startSession(config: MirrorSessionConfig, callbacks: StreamSessionCallbacks): Promise<StreamSessionState> {
    assertScreenAlwaysOnPolicy(config.powerPolicy);
    if (
      (config.powerPolicy as { turnScreenOff?: boolean }).turnScreenOff === true ||
      (config.powerPolicy as { stayAwake?: boolean }).stayAwake === false
    ) {
      throw new StreamInvariantViolationError('Screen-off mirroring is strictly prohibited.');
    }

    await this.stopSession(config.deviceId);

    const sessionId = crypto.randomUUID();
    const connType =
      this.options.getDeviceConnectionType?.(config.deviceId) ??
      (/^emulator-\d+$/.test(config.deviceId) ? 'emulator' : config.deviceId.includes(':') ? 'wifi' : 'usb');

    const initialState: StreamSessionState = {
      sessionId,
      deviceId: config.deviceId,
      status: 'starting',
      config,
      startedAtMs: Date.now(),
      ...(config.virtualDisplay?.displayId !== undefined ? { virtualDisplayId: config.virtualDisplay.displayId } : {})
    };
    callbacks.onStateChange(initialState);

    const session: ActiveSession = {
      sessionId,
      deviceId: config.deviceId,
      state: initialState,
      callbacks,
      adaptiveController: new AdaptiveWirelessController({
        initialBitrateMbps: config.bitrateMbps,
        targetFps: config.targetFps,
        connectionType: connType
      }),
      videoDemuxer: new VideoStreamDemuxer(config.codec),
      opusDemuxer: new OpusAudioDemuxer(),
      controlSocket: null,
      videoSocket: null,
      audioSocket: null,
      serverProcessConn: null,
      forwardedLocalSpec: null,
      metricsTimer: null,
      clipboardSeq: 1n,
      widthPx: config.virtualDisplay?.widthPx ?? 1080,
      heightPx: config.virtualDisplay?.heightPx ?? 2400,
      physicalW: config.virtualDisplay?.widthPx ?? 1080,
      physicalH: config.virtualDisplay?.heightPx ?? 2400,
      frameCountWindow: 0,
      bytesWindow: 0,
      droppedFrames: 0,
      keyframeCount: 0,
      lastMetricsTimeMs: Date.now(),
      disposed: false,
      framer: null,
      restartTimer: null,
      gesture: null,
      scrollAcc: null,
      scrollBusy: false,
      healStream: null,
      latency: null
    };
    this.sessions.set(config.deviceId, session);

    void this.tunnel.execText(config.deviceId, 'svc power stayon true').catch(() => undefined);

    const serverPath = this.resolveScrcpyServerPath();
    try {
      let started = false;
      if (serverPath) {
        try {
          await this.startScrcpySession(session, serverPath, connType);
          started = true;
        } catch (err) {
          console.warn(`[mirror] ${config.deviceId}: device server failed, using screenrecord fallback: ${String(err)}`);
          this.teardownServerResources(session);
          if (session.disposed) throw err;
        }
      }
      if (!started) {
        await this.startBuiltInScreenrecordFallback(session, connType);
      }
      this.options.onSessionLifecycle?.(config.deviceId, true);
      return session.state;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      session.state = { ...session.state, status: 'error', errorMessage: msg };
      callbacks.onStateChange(session.state);
      await this.stopSession(config.deviceId);
      throw err instanceof Error ? err : new StreamError(msg);
    }
  }

  public async stopSession(deviceId: string): Promise<void> {
    const existing = this.sessions.get(deviceId);
    if (!existing) return;
    existing.disposed = true;
    this.sessions.delete(deviceId);

    if (existing.metricsTimer) clearInterval(existing.metricsTimer);
    if (existing.restartTimer) clearTimeout(existing.restartTimer);
    existing.framer?.dispose();
    existing.controlSocket?.destroy();
    existing.videoSocket?.destroy();
    existing.audioSocket?.destroy();
    existing.serverProcessConn?.close();

    if (existing.forwardedLocalSpec) {
      await this.tunnel.removeForward(deviceId, existing.forwardedLocalSpec).catch(() => undefined);
    }

    existing.state = { ...existing.state, status: 'stopped' };
    existing.callbacks.onStateChange(existing.state);
    this.options.onSessionLifecycle?.(deviceId, false);
  }

  public async stopAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map(id => this.stopSession(id)));
  }

  public async reconfigureBitrate(deviceId: string, bitrateMbps: number): Promise<void> {
    const session = this.sessions.get(deviceId);
    if (!session) return;
    if (session.controlSocket && !session.controlSocket.destroyed) {
      session.controlSocket.write(encodeSetBitrate(bitrateMbps));
      return;
    }
    const nextConfig: MirrorSessionConfig = { ...session.state.config, bitrateMbps };
    await this.startSession(nextConfig, session.callbacks);
  }

  public async requestKeyFrame(deviceId: string): Promise<void> {
    const session = this.sessions.get(deviceId);
    if (!session) return;
    if (session.controlSocket && !session.controlSocket.destroyed) {
      session.controlSocket.write(encodeRequestKeyFrame());
    } else {
      session.healStream?.();
    }
  }

  private teardownServerResources(session: ActiveSession): void {
    session.controlSocket?.destroy();
    session.videoSocket?.destroy();
    session.audioSocket?.destroy();
    session.serverProcessConn?.close();
    session.controlSocket = null;
    session.videoSocket = null;
    session.audioSocket = null;
    session.serverProcessConn = null;
    if (session.forwardedLocalSpec) {
      void this.tunnel.removeForward(session.deviceId, session.forwardedLocalSpec).catch(() => undefined);
      session.forwardedLocalSpec = null;
    }
  }

  private agentScreenSize(session: ActiveSession): { readonly w: number; readonly h: number } {
    const short = Math.min(session.physicalW, session.physicalH);
    const long = Math.max(session.physicalW, session.physicalH);
    const landscape = session.widthPx > session.heightPx;
    return landscape ? { w: long, h: short } : { w: short, h: long };
  }

  public async captureLiveFrame(
    deviceId: string,
    options?: { readonly maxWidth?: number; readonly quality?: number }
  ): Promise<ScreenshotImage | null> {
    if (!this.sessions.has(deviceId)) return null;
    if (this.options.liveFrameProvider) {
      return await this.options.liveFrameProvider.captureFrame(deviceId, options);
    }
    return null;
  }

  public async sendTouch(command: TouchInputCommand): Promise<void> {
    const session = this.sessions.get(command.deviceId);
    if (session?.controlSocket && !session.controlSocket.destroyed) {
      session.controlSocket.write(
        encodeInjectTouchEvent({
          action: command.action,
          pointerId: BigInt(command.pointerId),
          xPx: command.xPx,
          yPx: command.yPx,
          screenWidthPx: command.screenWidthPx,
          screenHeightPx: command.screenHeightPx,
          pressure: command.pressure
        })
      );
      return;
    }
    if (session && this.options.fallbackInput) {
      await this.synthesizeFallbackGesture(session, command);
      return;
    }
    await this.options.fallbackInput?.sendTouch(command);
  }

  public async sendScroll(command: ScrollInputCommand): Promise<void> {
    const session = this.sessions.get(command.deviceId);
    if (session?.controlSocket && !session.controlSocket.destroyed) {
      session.controlSocket.write(encodeInjectScrollEvent(command));
      return;
    }
    if (session && this.options.fallbackInput) {
      this.coalesceFallbackScroll(session, command);
      return;
    }
    await this.options.fallbackInput?.sendScroll(command);
  }

  private toPhysical(
    session: ActiveSession,
    x: number,
    y: number,
    screenW: number,
    screenH: number
  ): { readonly x: number; readonly y: number; readonly w: number; readonly h: number } {
    const landscape = screenW > screenH;
    const physShort = Math.min(session.widthPx, session.heightPx);
    const physLong = Math.max(session.widthPx, session.heightPx);
    const w = landscape ? physLong : physShort;
    const h = landscape ? physShort : physLong;
    return {
      x: Math.round((x / Math.max(1, screenW)) * w),
      y: Math.round((y / Math.max(1, screenH)) * h),
      w,
      h
    };
  }

  private async synthesizeFallbackGesture(session: ActiveSession, cmd: TouchInputCommand): Promise<void> {
    const input = this.options.fallbackInput!;
    const p = this.toPhysical(session, cmd.xPx, cmd.yPx, cmd.screenWidthPx, cmd.screenHeightPx);
    const now = Date.now();
    if (cmd.action === 'down') {
      session.gesture = { downX: p.x, downY: p.y, lastX: p.x, lastY: p.y, downAt: now, moved: false };
      return;
    }
    const g = session.gesture;
    if (!g) return;
    if (cmd.action === 'move') {
      g.lastX = p.x;
      g.lastY = p.y;
      if (Math.hypot(p.x - g.downX, p.y - g.downY) > TAP_SLOP_PX) g.moved = true;
      return;
    }
    session.gesture = null;
    if (cmd.action === 'cancel') return;
    g.lastX = p.x;
    g.lastY = p.y;
    if (Math.hypot(p.x - g.downX, p.y - g.downY) > TAP_SLOP_PX) g.moved = true;
    const heldMs = now - g.downAt;
    if (g.moved) {
      await input.swipe({
        deviceId: cmd.deviceId,
        x1: g.downX,
        y1: g.downY,
        x2: g.lastX,
        y2: g.lastY,
        durationMs: Math.max(60, Math.min(1500, heldMs))
      });
    } else if (heldMs >= LONG_PRESS_MS) {
      await input.longPress(cmd.deviceId, g.downX, g.downY, Math.min(2500, heldMs));
    } else {
      await input.tap(cmd.deviceId, g.downX, g.downY);
    }
  }

  private coalesceFallbackScroll(session: ActiveSession, cmd: ScrollInputCommand): void {
    const p = this.toPhysical(session, cmd.xPx, cmd.yPx, cmd.screenWidthPx, cmd.screenHeightPx);
    const acc = session.scrollAcc ?? { v: 0, h: 0, x: p.x, y: p.y };
    acc.v += cmd.vScroll;
    acc.h += cmd.hScroll;
    acc.x = p.x;
    acc.y = p.y;
    session.scrollAcc = acc;
    if (session.scrollBusy) return;

    const run = async (): Promise<void> => {
      const pending = session.scrollAcc;
      session.scrollAcc = null;
      if (!pending || session.disposed || (Math.abs(pending.v) < 0.05 && Math.abs(pending.h) < 0.05)) {
        session.scrollBusy = false;
        return;
      }
      session.scrollBusy = true;
      const physH = Math.max(session.widthPx, session.heightPx);
      const physW = Math.min(session.widthPx, session.heightPx);
      const dy = Math.max(-0.6, Math.min(0.6, pending.v * 0.14)) * physH;
      const dx = Math.max(-0.6, Math.min(0.6, pending.h * 0.14)) * physW;
      const x2 = Math.max(1, Math.min(physW - 1, pending.x + dx));
      const y2 = Math.max(1, Math.min(physH - 1, pending.y + dy));
      try {
        await this.options.fallbackInput!.swipe({
          deviceId: session.deviceId,
          x1: pending.x,
          y1: pending.y,
          x2,
          y2,
          durationMs: 160
        });
      } catch {
        /* ignore transient shell failures */
      }
      await run();
    };
    void run();
  }

  public async sendKey(command: KeyInputCommand): Promise<void> {
    const session = this.sessions.get(command.deviceId);
    if (session?.controlSocket && !session.controlSocket.destroyed) {
      session.controlSocket.write(encodeInjectKeycode(command.action, command.keyCode, command.repeat, command.metaState));
      return;
    }
    await this.options.fallbackInput?.sendKey(command);
  }

  public async tap(deviceId: string, x: number, y: number): Promise<void> {
    const session = this.sessions.get(deviceId);
    if (session?.controlSocket && !session.controlSocket.destroyed) {
      const { w, h } = this.agentScreenSize(session);
      session.controlSocket.write(
        encodeInjectTouchEvent({ action: 'down', pointerId: -1n, xPx: x, yPx: y, screenWidthPx: w, screenHeightPx: h, pressure: 1 })
      );
      await new Promise(r => setTimeout(r, 30));
      session.controlSocket.write(
        encodeInjectTouchEvent({ action: 'up', pointerId: -1n, xPx: x, yPx: y, screenWidthPx: w, screenHeightPx: h, pressure: 0 })
      );
      return;
    }
    await this.options.fallbackInput?.tap(deviceId, x, y);
  }

  public async longPress(deviceId: string, x: number, y: number, durationMs: number): Promise<void> {
    const session = this.sessions.get(deviceId);
    if (session?.controlSocket && !session.controlSocket.destroyed) {
      const { w, h } = this.agentScreenSize(session);
      session.controlSocket.write(
        encodeInjectTouchEvent({ action: 'down', pointerId: -1n, xPx: x, yPx: y, screenWidthPx: w, screenHeightPx: h, pressure: 1 })
      );
      await new Promise(r => setTimeout(r, Math.max(300, durationMs)));
      session.controlSocket.write(
        encodeInjectTouchEvent({ action: 'up', pointerId: -1n, xPx: x, yPx: y, screenWidthPx: w, screenHeightPx: h, pressure: 0 })
      );
      return;
    }
    await this.options.fallbackInput?.longPress(deviceId, x, y, durationMs);
  }

  public async swipe(gesture: SwipeGesture): Promise<void> {
    const session = this.sessions.get(gesture.deviceId);
    if (session?.controlSocket && !session.controlSocket.destroyed) {
      const { w, h } = this.agentScreenSize(session);
      const steps = Math.max(6, Math.min(30, Math.round(gesture.durationMs / 16)));
      const stepDelay = Math.max(8, Math.round(gesture.durationMs / steps));
      session.controlSocket.write(
        encodeInjectTouchEvent({ action: 'down', pointerId: -1n, xPx: gesture.x1, yPx: gesture.y1, screenWidthPx: w, screenHeightPx: h, pressure: 1 })
      );
      for (let i = 1; i < steps; i++) {
        await new Promise(r => setTimeout(r, stepDelay));
        const t = i / steps;
        session.controlSocket.write(
          encodeInjectTouchEvent({
            action: 'move',
            pointerId: -1n,
            xPx: gesture.x1 + (gesture.x2 - gesture.x1) * t,
            yPx: gesture.y1 + (gesture.y2 - gesture.y1) * t,
            screenWidthPx: w,
            screenHeightPx: h,
            pressure: 1
          })
        );
      }
      await new Promise(r => setTimeout(r, stepDelay));
      session.controlSocket.write(
        encodeInjectTouchEvent({ action: 'up', pointerId: -1n, xPx: gesture.x2, yPx: gesture.y2, screenWidthPx: w, screenHeightPx: h, pressure: 0 })
      );
      return;
    }
    await this.options.fallbackInput?.swipe(gesture);
  }

  public async typeText(deviceId: string, text: string, submit = false): Promise<void> {
    const session = this.sessions.get(deviceId);
    if (session?.controlSocket && !session.controlSocket.destroyed) {
      const hasNonAscii = /[^\x20-\x7E]/.test(text);
      if (hasNonAscii) {
        session.clipboardSeq += 1n;
        session.controlSocket.write(encodeSetClipboard(text, session.clipboardSeq, true));
      } else {
        session.controlSocket.write(encodeInjectText(text));
      }
      if (submit) await this.pressAndroidKey(deviceId, 'ENTER');
      return;
    }
    await this.options.fallbackInput?.typeText(deviceId, text, submit);
  }

  public async pressAndroidKey(deviceId: string, key: AndroidKeyCode): Promise<void> {
    const session = this.sessions.get(deviceId);
    if (session?.controlSocket && !session.controlSocket.destroyed) {
      const code = SCRCPY_KEYCODES[key];
      session.controlSocket.write(encodeInjectKeycode('down', code));
      session.controlSocket.write(encodeInjectKeycode('up', code));
      return;
    }
    await this.options.fallbackInput?.pressAndroidKey(deviceId, key);
  }

  public async rotateDevice(deviceId: string): Promise<void> {
    const session = this.sessions.get(deviceId);
    if (session?.controlSocket && !session.controlSocket.destroyed) {
      session.controlSocket.write(encodeRotateDevice());
      return;
    }
    await this.options.fallbackInput?.rotateDevice(deviceId);
  }

  public async expandNotifications(deviceId: string): Promise<void> {
    const session = this.sessions.get(deviceId);
    if (session?.controlSocket && !session.controlSocket.destroyed) {
      session.controlSocket.write(encodeExpandNotifications());
      return;
    }
    await this.options.fallbackInput?.expandNotifications(deviceId);
  }

  public async getDesktopClipboard(): Promise<string> {
    return (await this.options.fallbackInput?.getDesktopClipboard()) ?? '';
  }

  public async setDesktopClipboard(text: string): Promise<void> {
    await this.options.fallbackInput?.setDesktopClipboard(text);
  }

  public async setDeviceClipboard(deviceId: string, text: string, pasteImmediately = false): Promise<void> {
    const session = this.sessions.get(deviceId);
    if (session?.controlSocket && !session.controlSocket.destroyed) {
      session.clipboardSeq += 1n;
      session.controlSocket.write(encodeSetClipboard(text, session.clipboardSeq, pasteImmediately));
      return;
    }
    await this.options.fallbackInput?.setDeviceClipboard(deviceId, text, pasteImmediately);
  }

  private async startScrcpySession(session: ActiveSession, scrcpyServerPath: string, connType: MirrorConnectionType): Promise<void> {
    const config = session.state.config;
    const scidHex = crypto.randomBytes(4).toString('hex');
    const remoteJar = '/data/local/tmp/devicemirror-server.jar';
    const serverBytes = await fsp.readFile(scrcpyServerPath);
    await this.tunnel.syncPush(config.deviceId, remoteJar, serverBytes);

    const wmOut = await this.tunnel.execText(config.deviceId, 'wm size').catch(() => '');
    const wm =
      /(?:Override|Physical) size:\s*(\d+)x(\d+)/.exec(wmOut.includes('Override') ? wmOut.split('Override')[1]! : wmOut) ??
      /(\d+)x(\d+)/.exec(wmOut);
    if (wm?.[1] && wm[2]) {
      session.physicalW = Number.parseInt(wm[1], 10);
      session.physicalH = Number.parseInt(wm[2], 10);
    }

    const localPort = await allocateEphemeralPort();
    const localSpec = `tcp:${localPort}`;
    session.forwardedLocalSpec = localSpec;
    await this.tunnel.forward(config.deviceId, localSpec, `localabstract:devicemirror_${scidHex}`, true);

    const serverArgs = buildScrcpyServerArgs(config, scidHex, DEVICE_MIRROR_SERVER_PROTOCOL);
    const cmd = `CLASSPATH=${remoteJar} app_process / com.devicemirror.server.MirrorServer ${serverArgs.join(' ')}`;
    const proc = await this.tunnel.openDeviceService(config.deviceId, `shell:${cmd}`);
    session.serverProcessConn = proc;

    let serverExited = false;
    let lastServerLine = '';
    proc.socket.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (line.trim()) lastServerLine = line.trim();
      }
    });
    proc.socket.on('close', () => {
      serverExited = true;
    });

    const { socket: videoSocket, reader: videoReader } = await connectAndReadDummyByte(localPort, () =>
      serverExited ? lastServerLine || 'device server exited' : null
    );
    session.videoSocket = videoSocket;

    let audioSocket: net.Socket | null = null;
    let audioReader: SocketReader | null = null;
    if (config.audioEnabled) {
      audioSocket = await connectTcpWithRetry(localPort);
      session.audioSocket = audioSocket;
      audioReader = new SocketReader(audioSocket);
    }
    const controlSocket = await connectTcpWithRetry(localPort);
    session.controlSocket = controlSocket;

    await videoReader.read(64);
    const videoHeader = parseScrcpyVideoHeader(await videoReader.read(12));
    session.widthPx = videoHeader.widthPx || session.widthPx;
    session.heightPx = videoHeader.heightPx || session.heightPx;
    session.videoDemuxer.reset(videoHeader.codec);

    if (audioSocket && audioReader) {
      try {
        const audioTag = (await audioReader.read(4, 8000)).readUInt32BE(0);
        const audioCodec = decodeCodecTag(audioTag);
        if (audioTag === 0 || audioCodec === 'raw') {
          audioReader.detach();
        } else {
          const audioParser = new ScrcpyPacketStreamParser();
          const handleAudio = (chunk: Buffer) => {
            if (session.disposed) return;
            for (const pkt of audioParser.push(chunk)) {
              session.opusDemuxer.inspectPacket(pkt.payload, pkt.isConfig);
              session.callbacks.onAudioPacket({
                kind: 'audio',
                codec: audioCodec === 'aac' ? 'aac' : 'opus',
                ptsUs: pkt.ptsUs,
                isConfig: pkt.isConfig,
                isKeyFrame: true,
                captureTimestampMs: Date.now(),
                data: pkt.payload
              });
            }
          };
          const rest = audioReader.detach();
          audioSocket.on('data', handleAudio);
          if (rest.length) handleAudio(rest);
        }
      } catch {
        audioReader.detach();
      }
    }

    const deviceControlParser = new ScrcpyDeviceControlParser();
    controlSocket.on('data', (chunk: Buffer) => {
      if (session.disposed) return;
      for (const ev of deviceControlParser.push(chunk)) {
        if (ev.kind === 'clipboard') session.callbacks.onClipboardFromDevice(ev.text);
      }
    });

    const videoParser = new ScrcpyPacketStreamParser();
    const handleVideo = (chunk: Buffer) => {
      if (session.disposed) return;
      const nowMs = Date.now();
      for (const pkt of videoParser.push(chunk)) {
        const inspected = session.videoDemuxer.inspect(pkt.payload, { isConfig: pkt.isConfig, isKeyFrame: pkt.isKeyFrame });
        const preparedData = session.videoDemuxer.prepareAnnexBChunkForDecoder(pkt.payload, inspected);
        if (inspected.isKeyFrame) session.keyframeCount += 1;
        session.frameCountWindow += 1;
        session.bytesWindow += preparedData.byteLength;
        session.adaptiveController.onPacketArrival(nowMs);
        if (!pkt.isConfig) session.latency?.onFrame(nowMs, Number(pkt.ptsUs) / 1000);

        session.callbacks.onVideoPacket({
          kind: 'video',
          codec: videoHeader.codec,
          ptsUs: pkt.ptsUs,
          isConfig: inspected.containsParameterSet && !inspected.isKeyFrame,
          isKeyFrame: inspected.isKeyFrame,
          captureTimestampMs: nowMs,
          data: preparedData
        });
      }
    };
    const pendingVideo = videoReader.detach();
    videoSocket.on('data', handleVideo);
    if (pendingVideo.length) handleVideo(pendingVideo);

    videoSocket.on('close', () => {
      if (!session.disposed) void this.stopSession(session.deviceId);
    });

    session.state = { ...session.state, status: 'active' };
    session.callbacks.onStateChange(session.state);
    session.latency = new LatencyBitrateController({
      initialMbps: connType === 'usb' || connType === 'emulator' ? config.bitrateMbps : Math.min(config.bitrateMbps, 6),
      maxMbps: config.bitrateMbps,
      minMbps: 1,
      onBitrateChange: mbps => {
        if (session.disposed || !session.controlSocket || session.controlSocket.destroyed) return;
        session.controlSocket.write(encodeSetBitrate(mbps));
      }
    });
    if (session.latency.getTargetMbps() !== config.bitrateMbps) {
      controlSocket.write(encodeSetBitrate(session.latency.getTargetMbps()));
    }

    this.startMetricsLoop(session, videoHeader.codec, connType);
  }

  private async startBuiltInScreenrecordFallback(session: ActiveSession, connType: MirrorConnectionType): Promise<void> {
    const config = session.state.config;
    const maxW = Math.min(config.maxSize > 0 ? config.maxSize : 1920, 1920);
    const bitrateBps = Math.min(20_000_000, Math.round(config.bitrateMbps * 1_000_000));

    const wmOut = await this.tunnel.execText(config.deviceId, 'wm size').catch(() => '');
    const m = /(\d+)x(\d+)/.exec(wmOut);
    const rawW = m?.[1] ? Number.parseInt(m[1], 10) : 1080;
    const rawH = m?.[2] ? Number.parseInt(m[2], 10) : 2400;
    const scale = Math.min(1, maxW / Math.max(rawW, rawH));
    const encW = Math.max(320, Math.floor((rawW * scale) / 16) * 16);
    const encH = Math.max(320, Math.floor((rawH * scale) / 16) * 16);
    session.widthPx = rawW;
    session.heightPx = rawH;
    session.physicalW = rawW;
    session.physicalH = rawH;
    session.videoDemuxer.reset('h264');

    const cmd =
      `exec:screenrecord --output-format=h264 --bit-rate=${bitrateBps} ` +
      `--size=${encW}x${encH} --time-limit=${SCREENRECORD_SEGMENT_SEC + 5} -`;

    const streamStartMs = Date.now();
    let lastPtsUs = -1n;
    let lastHealAtMs = 0;

    const framer = new AnnexBAccessUnitFramer(
      'h264',
      au => {
        if (session.disposed) return;
        const nowMs = Date.now();
        const inspected = session.videoDemuxer.inspect(au);
        const prepared = session.videoDemuxer.prepareAnnexBChunkForDecoder(au, inspected);
        if (inspected.isKeyFrame) session.keyframeCount += 1;
        session.frameCountWindow += 1;
        session.bytesWindow += prepared.byteLength;
        session.adaptiveController.onPacketArrival(nowMs);
        let ptsUs = BigInt(nowMs - streamStartMs) * 1000n;
        if (ptsUs <= lastPtsUs) ptsUs = lastPtsUs + 1n;
        lastPtsUs = ptsUs;

        session.callbacks.onVideoPacket({
          kind: 'video',
          codec: 'h264',
          ptsUs,
          isConfig: inspected.containsParameterSet && !inspected.isKeyFrame,
          isKeyFrame: inspected.isKeyFrame,
          captureTimestampMs: nowMs,
          data: prepared
        });
      },
      {
        onDesync: () => {
          session.droppedFrames += 1;
          const now = Date.now();
          if (now - lastHealAtMs < 1500 || session.disposed) return;
          lastHealAtMs = now;
          void spawnSegment().catch(() => undefined);
        }
      }
    );
    session.framer = framer;

    const spawnSegment = async (): Promise<void> => {
      const conn = await this.tunnel.openDeviceService(config.deviceId, cmd);
      if (session.disposed) {
        conn.close();
        return;
      }
      session.serverProcessConn?.close();
      session.serverProcessConn = conn;
      framer.reset();
      conn.socket.setNoDelay?.(true);
      conn.socket.on('data', (chunk: Buffer) => {
        if (!session.disposed && session.serverProcessConn === conn) framer.push(chunk);
      });
      if (session.restartTimer) clearTimeout(session.restartTimer);
      session.restartTimer = setTimeout(() => {
        if (!session.disposed) void spawnSegment().catch(() => undefined);
      }, SCREENRECORD_SEGMENT_SEC * 1000);
      conn.socket.on('close', () => {
        if (session.disposed || session.serverProcessConn !== conn) return;
        if (session.restartTimer) clearTimeout(session.restartTimer);
        session.restartTimer = setTimeout(() => {
          if (session.disposed) return;
          spawnSegment().catch(() => {
            if (!session.disposed) void this.stopSession(session.deviceId);
          });
        }, 150);
      });
    };

    await spawnSegment();
    session.healStream = () => {
      const now = Date.now();
      if (session.disposed || now - lastHealAtMs < 1500) return;
      lastHealAtMs = now;
      void spawnSegment().catch(() => undefined);
    };

    session.state = { ...session.state, status: 'active' };
    session.callbacks.onStateChange(session.state);
    this.startMetricsLoop(session, 'h264', connType);
  }

  private startMetricsLoop(session: ActiveSession, codec: 'h264' | 'h265' | 'av1', connectionType: MirrorConnectionType): void {
    session.metricsTimer = setInterval(() => {
      if (session.disposed) return;
      const nowMs = Date.now();
      const elapsedSec = Math.max(0.25, (nowMs - session.lastMetricsTimeMs) / 1000);
      const fps = Math.round(session.frameCountWindow / elapsedSec);
      const bitrateMbps = Number(((session.bytesWindow * 8) / elapsedSec / 1_000_000).toFixed(2));
      const netStats = session.adaptiveController.getSnapshot();
      const lat = session.latency?.tick(nowMs);

      const metrics: StreamMetrics = {
        deviceId: session.deviceId,
        sessionId: session.sessionId,
        codec,
        widthPx: session.widthPx,
        heightPx: session.heightPx,
        fps,
        decodeLatencyMs: connectionType === 'usb' || connectionType === 'emulator' ? 4 : 9,
        e2eLatencyEstimateMs: lat ? lat.queueMs : Math.round(netStats.jitterMs + netStats.rttMs),
        bitrateMbps: bitrateMbps || (lat?.targetMbps ?? netStats.bitrateMbps),
        jitterMs: netStats.jitterMs,
        rttMs: netStats.rttMs,
        droppedFrames: session.droppedFrames,
        keyframeCount: session.keyframeCount,
        connectionType,
        timestampMs: nowMs
      };
      session.frameCountWindow = 0;
      session.bytesWindow = 0;
      session.lastMetricsTimeMs = nowMs;
      session.callbacks.onMetrics(metrics);
    }, 500);
  }
}

