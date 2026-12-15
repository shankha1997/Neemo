import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import {
  DeviceNotFoundError,
  DeviceOfflineError,
  DeviceUnauthorizedError,
  ProtocolError,
  type AppManageAction,
  type LogcatEntry,
  type LogcatFilter,
  type MirrorConnectionType,
  type MirrorDeviceInfo,
  type MirrorDeviceStateSnapshot,
  type ScreenshotImage,
  type TransferResult,
  type UiNode,
  type UiSelector,
  type UiTreeQuery,
  type UiTreeSnapshot
} from '../../../shared/mirror-types';
import type { MobileDevice } from '../../../shared/types';
import { DeviceManager } from '../device-manager';
import { optimizeScreenshot } from '../mcp/screenshot-optimizer';
import { AdbSocketClient } from './adb-socket-client';
import {
  filterLogEntries,
  findUiNodeBySelector,
  parseBatteryInfo,
  parseDisplayMetrics,
  parseForegroundApp,
  parseInputMethodState,
  parseLogcatLine,
  parseUiAutomatorXml,
  type InputMethodState
} from './adb-parsers';

function quoteShellArg(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function parsePngDimensions(png: Buffer): { readonly widthPx: number; readonly heightPx: number } {
  if (png.length >= 24 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47) {
    return {
      widthPx: png.readUInt32BE(16),
      heightPx: png.readUInt32BE(20)
    };
  }
  return { widthPx: 0, heightPx: 0 };
}

function mapMobileDeviceToMirror(d: MobileDevice, activeMirrorIds: Set<string>, extra?: Partial<MirrorDeviceInfo>): MirrorDeviceInfo {
  const status: MirrorDeviceInfo['status'] =
    d.state === 'device'
      ? 'connected'
      : d.state === 'unauthorized'
        ? 'unauthorized'
        : d.state === 'offline'
          ? 'offline'
          : 'disconnected';
  const conn: MirrorConnectionType = d.connection === 'wifi' ? 'wifi' : d.connection === 'emulator' ? 'emulator' : 'usb';
  const tcp = /:(\d+)$/.exec(d.address || d.serial);
  return {
    id: d.serial,
    serial: d.serial,
    model: d.name || d.model || d.serial,
    manufacturer: d.manufacturer || 'Android',
    androidVersion: d.androidVersion || 'unknown',
    sdkLevel: d.sdk || 0,
    connectionType: conn,
    status,
    ...(d.address ? { ipAddress: d.address.replace(/:\d+$/, '') } : {}),
    ...(tcp?.[1] ? { adbPort: Number.parseInt(tcp[1], 10) } : {}),
    display: extra?.display ?? {
      widthPx: 1080,
      heightPx: 2400,
      densityDpi: 420,
      refreshRateHz: 60,
      supportedRefreshRatesHz: [60]
    },
    orientation: extra?.orientation ?? 0,
    ...(extra?.battery ? { battery: extra.battery } : {}),
    ...(extra?.foregroundPackage ? { foregroundPackage: extra.foregroundPackage } : {}),
    ...(extra?.foregroundActivity ? { foregroundActivity: extra.foregroundActivity } : {}),
    isMirroring: activeMirrorIds.has(d.serial)
  };
}

/**
 * Bridges Neemo's ADB discovery (`DeviceManager`) with direct ADB smart-socket
 * operations (`AdbSocketClient`) for Device Mirror and MCP agent tools.
 */
export class AdbMirrorAdapter {
  public readonly socketClient: AdbSocketClient;
  private readonly activeMirrorDevices = new Set<string>();
  private readonly detailsCache = new Map<string, { at: number; info: MirrorDeviceInfo }>();
  private readonly snapshotListeners = new Set<(readyDeviceIds: ReadonlySet<string>) => void>();

  constructor(socketClient?: AdbSocketClient) {
    this.socketClient = socketClient ?? new AdbSocketClient();
  }

  public onDeviceSnapshot(cb: (readyDeviceIds: ReadonlySet<string>) => void): () => void {
    this.snapshotListeners.add(cb);
    return () => this.snapshotListeners.delete(cb);
  }

  private notifyDeviceSnapshot(readyDeviceIds: ReadonlySet<string>): void {
    for (const cb of this.snapshotListeners) {
      try {
        cb(readyDeviceIds);
      } catch {
        /* ignore */
      }
    }
  }

  public markMirroringState(deviceId: string, isMirroring: boolean): void {
    if (isMirroring) this.activeMirrorDevices.add(deviceId);
    else this.activeMirrorDevices.delete(deviceId);
    const cached = this.detailsCache.get(deviceId);
    if (cached) {
      this.detailsCache.set(deviceId, { ...cached, info: { ...cached.info, isMirroring } });
    }
  }

  public async ensureServerRunning(): Promise<void> {
    try {
      await this.socketClient.getServerVersion();
    } catch {
      const tools = DeviceManager.getTools();
      if (!tools.available || !tools.adbPath) {
        throw new ProtocolError(tools.error || 'Android SDK Platform-Tools (adb) not found.');
      }
      await new Promise<void>((resolve, reject) => {
        execFile(tools.adbPath!, ['start-server'], { windowsHide: true, timeout: 15_000 }, err => {
          if (err) reject(new ProtocolError(`Failed to start ADB server: ${err.message}`, undefined, err));
          else resolve();
        });
      });
    }
  }

  public async listDevices(): Promise<readonly MirrorDeviceInfo[]> {
    const snap = await DeviceManager.getSnapshot();
    if (!snap.tools.available) {
      this.notifyDeviceSnapshot(new Set());
      return [];
    }
    const readyIds = new Set(snap.devices.filter(d => d.state === 'device').map(d => d.serial));
    this.notifyDeviceSnapshot(readyIds);
    await this.ensureServerRunning().catch(() => undefined);
    return await Promise.all(
      snap.devices.map(async d => {
        if (d.state !== 'device') return mapMobileDeviceToMirror(d, this.activeMirrorDevices);
        const cached = this.detailsCache.get(d.serial);
        if (cached && Date.now() - cached.at < 20_000) {
          return { ...cached.info, model: d.name || cached.info.model, isMirroring: this.activeMirrorDevices.has(d.serial) };
        }
        try {
          const state = await this.getDeviceState(d.serial);
          const info = mapMobileDeviceToMirror(d, this.activeMirrorDevices, {
            display: state.display,
            orientation: state.orientation,
            battery: state.battery,
            foregroundPackage: state.foregroundPackage,
            foregroundActivity: state.foregroundActivity
          });
          this.detailsCache.set(d.serial, { at: Date.now(), info });
          return info;
        } catch {
          return mapMobileDeviceToMirror(d, this.activeMirrorDevices);
        }
      })
    );
  }

  public async requireReadyDevice(deviceId: string): Promise<MirrorDeviceInfo> {
    const snap = await DeviceManager.getSnapshot();
    const dev = snap.devices.find(d => d.serial === deviceId);
    if (!dev) throw new DeviceNotFoundError(deviceId);
    if (dev.state === 'unauthorized') throw new DeviceUnauthorizedError(deviceId);
    if (dev.state !== 'device') throw new DeviceOfflineError(deviceId);
    await this.ensureServerRunning();
    const cached = this.detailsCache.get(deviceId);
    if (cached && Date.now() - cached.at < 10_000) {
      return { ...cached.info, model: dev.name || cached.info.model, isMirroring: this.activeMirrorDevices.has(deviceId) };
    }
    return mapMobileDeviceToMirror(dev, this.activeMirrorDevices);
  }

  public async getDeviceDetails(deviceId: string): Promise<MirrorDeviceInfo> {
    const base = await this.requireReadyDevice(deviceId);
    const state = await this.getDeviceState(deviceId);
    const info: MirrorDeviceInfo = {
      ...base,
      display: state.display,
      orientation: state.orientation,
      battery: state.battery,
      foregroundPackage: state.foregroundPackage,
      foregroundActivity: state.foregroundActivity
    };
    this.detailsCache.set(deviceId, { at: Date.now(), info });
    return info;
  }

  public async getDeviceState(deviceId: string): Promise<MirrorDeviceStateSnapshot> {
    await this.ensureServerRunning();
    const [windowOut, batteryOut, wmSizeOut, wmDensityOut, dumpsysDisplayOut] = await Promise.all([
      this.socketClient
        .execText(deviceId, 'dumpsys window | grep -E "mCurrentFocus|mFocusedApp" || dumpsys activity activities | grep ResumedActivity || true')
        .catch(() => ''),
      this.socketClient.execText(deviceId, 'dumpsys battery').catch(() => ''),
      this.socketClient.execText(deviceId, 'wm size').catch(() => ''),
      this.socketClient.execText(deviceId, 'wm density').catch(() => ''),
      this.socketClient.execText(deviceId, 'dumpsys display | head -n 120').catch(() => '')
    ]);

    const fg = parseForegroundApp(windowOut);
    const battery = parseBatteryInfo(batteryOut);
    const { display, orientation } = parseDisplayMetrics(wmSizeOut, wmDensityOut, dumpsysDisplayOut);

    return {
      deviceId,
      foregroundPackage: fg.foregroundPackage,
      foregroundActivity: fg.foregroundActivity,
      orientation,
      battery,
      activeWindowBounds: [0, 0, display.widthPx, display.heightPx],
      display
    };
  }

  public async captureAdbScreenshot(
    deviceId: string,
    options?: { readonly maxWidth?: number; readonly quality?: number }
  ): Promise<ScreenshotImage> {
    await this.ensureServerRunning();
    const png = await this.socketClient.execBinary(deviceId, 'screencap -p');
    const dims = parsePngDimensions(png);
    if (options?.maxWidth !== undefined || options?.quality !== undefined) {
      const optimized = await optimizeScreenshot({
        buffer: png,
        mimeType: 'image/png',
        widthPx: dims.widthPx,
        heightPx: dims.heightPx,
        maxWidth: options.maxWidth,
        quality: options.quality,
        filePrefix: `device-${deviceId}`
      });
      return {
        mimeType: optimized.mimeType as ScreenshotImage['mimeType'],
        dataBase64: optimized.dataBase64,
        widthPx: optimized.widthPx ?? dims.widthPx,
        heightPx: optimized.heightPx ?? dims.heightPx,
        ...(optimized.originalWidthPx ? { originalWidthPx: optimized.originalWidthPx } : {}),
        ...(optimized.originalHeightPx ? { originalHeightPx: optimized.originalHeightPx } : {}),
        ...(optimized.filePath ? { filePath: optimized.filePath } : {}),
        source: 'adb_screencap'
      };
    }
    return {
      mimeType: 'image/png',
      dataBase64: png.toString('base64'),
      widthPx: dims.widthPx,
      heightPx: dims.heightPx,
      source: 'adb_screencap'
    };
  }

  public async dumpUiTree(query: UiTreeQuery): Promise<UiTreeSnapshot> {
    await this.ensureServerRunning();
    let xml = await this.socketClient.execText(query.deviceId, 'uiautomator dump /dev/tty 2>/dev/null').catch(() => '');
    if (!xml.includes('<hierarchy')) {
      xml = await this.socketClient.execText(
        query.deviceId,
        'uiautomator dump /data/local/tmp/neemo_ui.xml >/dev/null 2>&1 && cat /data/local/tmp/neemo_ui.xml && rm -f /data/local/tmp/neemo_ui.xml'
      );
    }
    if (!xml.includes('<hierarchy')) {
      throw new ProtocolError('Failed to dump Android UI hierarchy via uiautomator.');
    }
    return parseUiAutomatorXml(query.deviceId, xml, {
      ...(query.includeNonInteractive !== undefined ? { includeNonInteractive: query.includeNonInteractive } : {}),
      ...(query.maxDepth !== undefined ? { maxDepth: query.maxDepth } : {})
    });
  }

  public async resolveElement(deviceId: string, selector: UiSelector): Promise<UiNode | null> {
    const snapshot = await this.dumpUiTree({ deviceId });
    return findUiNodeBySelector(snapshot, selector);
  }

  public async runShell(deviceId: string, command: string): Promise<string> {
    await this.requireReadyDevice(deviceId);
    return await this.socketClient.execText(deviceId, command);
  }

  public async getInputMethodState(deviceId: string): Promise<InputMethodState> {
    await this.ensureServerRunning();
    const out = await this.socketClient.execText(deviceId, 'dumpsys input_method').catch(() => '');
    return parseInputMethodState(out);
  }

  public async openUrl(deviceId: string, url: string): Promise<void> {
    await this.requireReadyDevice(deviceId);
    const out = await this.socketClient.execText(deviceId, `am start -a android.intent.action.VIEW -d ${quoteShellArg(url)}`);
    if (out.toLowerCase().includes('error:')) {
      throw new ProtocolError(`Failed to open URL "${url}": ${out.trim()}`);
    }
  }

  public async manageApp(deviceId: string, action: AppManageAction, target?: string): Promise<string | readonly string[]> {
    await this.requireReadyDevice(deviceId);
    switch (action) {
      case 'list_packages': {
        const out = await this.socketClient.execText(deviceId, 'pm list packages -3');
        return out
          .split(/\r?\n/)
          .map(l => l.trim().replace(/^package:/, ''))
          .filter(Boolean)
          .sort();
      }
      case 'launch': {
        const pkg = target ?? '';
        const out = await this.socketClient.execText(
          deviceId,
          `monkey -p ${quoteShellArg(pkg)} -c android.intent.category.LAUNCHER 1`
        );
        return out.trim();
      }
      case 'force_stop': {
        const pkg = target ?? '';
        await this.socketClient.execText(deviceId, `am force-stop ${quoteShellArg(pkg)}`);
        return `Force-stopped ${pkg}`;
      }
      case 'clear_data': {
        const pkg = target ?? '';
        const out = await this.socketClient.execText(deviceId, `pm clear ${quoteShellArg(pkg)}`);
        return out.trim();
      }
      case 'install_apk': {
        const apkPath = target ?? '';
        const progress = await this.installApk(deviceId, apkPath);
        return progress.message ?? `Installed ${apkPath}`;
      }
    }
  }

  public async pushFile(deviceId: string, localPath: string, remotePath: string): Promise<TransferResult> {
    await this.requireReadyDevice(deviceId);
    const transferId = crypto.randomUUID();
    const data = await fs.readFile(localPath);
    await this.socketClient.syncPush(deviceId, remotePath, data, 0o644, Math.floor(Date.now() / 1000));
    return {
      transferId,
      deviceId,
      kind: 'push',
      localPath,
      remotePath,
      bytesTransferred: data.byteLength,
      totalBytes: data.byteLength,
      percent: 100,
      status: 'completed',
      message: `Pushed to ${remotePath}`
    };
  }

  public async pullFile(deviceId: string, remotePath: string, localPath: string): Promise<TransferResult> {
    await this.requireReadyDevice(deviceId);
    const transferId = crypto.randomUUID();
    const buf = await this.socketClient.syncPull(deviceId, remotePath);
    await fs.mkdir(path.dirname(localPath), { recursive: true });
    await fs.writeFile(localPath, buf);
    return {
      transferId,
      deviceId,
      kind: 'pull',
      localPath,
      remotePath,
      bytesTransferred: buf.byteLength,
      totalBytes: buf.byteLength,
      percent: 100,
      status: 'completed',
      message: `Saved to ${localPath}`
    };
  }

  public async installApk(deviceId: string, apkPath: string): Promise<TransferResult> {
    await this.requireReadyDevice(deviceId);
    const transferId = crypto.randomUUID();
    const fileName = path.basename(apkPath).replace(/[^a-zA-Z0-9._-]/g, '_');
    const remoteApk = `/data/local/tmp/neemo_${Date.now()}_${fileName}`;
    const data = await fs.readFile(apkPath);
    try {
      await this.socketClient.syncPush(deviceId, remoteApk, data, 0o644, Math.floor(Date.now() / 1000));
      const installOut = await this.socketClient.execText(
        deviceId,
        `pm install -r -d ${quoteShellArg(remoteApk)} && rm -f ${quoteShellArg(remoteApk)}`
      );
      if (!installOut.toLowerCase().includes('success')) {
        throw new ProtocolError(`APK installation failed: ${installOut.trim()}`);
      }
      return {
        transferId,
        deviceId,
        kind: 'apk_install',
        localPath: apkPath,
        remotePath: remoteApk,
        bytesTransferred: data.byteLength,
        totalBytes: data.byteLength,
        percent: 100,
        status: 'completed',
        message: `Installed ${fileName}`
      };
    } catch (err) {
      await this.socketClient.execText(deviceId, `rm -f ${quoteShellArg(remoteApk)}`).catch(() => undefined);
      throw err;
    }
  }

  public streamLogcat(deviceId: string, onEntry: (entry: LogcatEntry) => void): () => void {
    let closed = false;
    let activeConn: Awaited<ReturnType<AdbSocketClient['openDeviceService']>> | null = null;
    let remainder = '';

    const start = async () => {
      try {
        await this.ensureServerRunning();
        activeConn = await this.socketClient.openDeviceService(deviceId, 'shell:logcat -v threadtime -T 80');
        activeConn.socket.on('data', (chunk: Buffer) => {
          if (closed) return;
          remainder += chunk.toString('utf8');
          const lines = remainder.split('\n');
          remainder = lines.pop() ?? '';
          for (const line of lines) {
            const parsed = parseLogcatLine(line);
            if (parsed) onEntry(parsed);
          }
        });
      } catch {
        /* stream closed */
      }
    };
    void start();

    return () => {
      closed = true;
      activeConn?.close();
    };
  }

  public async readLogs(deviceId: string, filter: LogcatFilter = {}): Promise<readonly LogcatEntry[]> {
    await this.requireReadyDevice(deviceId);
    const rawCount = Math.min(2000, Math.max(100, (filter.limit ?? 200) * 3));
    const raw = await this.socketClient.execText(deviceId, `logcat -d -v threadtime -t ${rawCount}`);
    const entries: LogcatEntry[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const parsed = parseLogcatLine(line);
      if (parsed) entries.push(parsed);
    }
    return filterLogEntries(entries, filter);
  }
}

