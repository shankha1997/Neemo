import net from 'net';
import { DEFAULT_REVERSE_TETHER_PORT, REVERSE_TETHER_LIMITS } from '../../shared/constants';
import type {
  MobileDevice,
  ReverseTetherDeviceSession,
  ReverseTetherPersistedSession,
  ReverseTetherStartResult,
  ReverseTetherStatus,
  ReverseTetherStopResult
} from '../../shared/types';
import { classifyConnection } from './adb-tools';
import { DeviceManager } from './device-manager';
import { AdbSocketClient } from './mirror/adb-socket-client';
import { ReverseTetherProxy } from './reverse-tether-proxy';
import { StorageService } from './storage-service';

export interface ReverseTetherAdbDriver {
  listDevices(): Promise<readonly MobileDevice[]>;
  getHttpProxy(serial: string): Promise<string | null>;
  setHttpProxy(serial: string, value: string): Promise<void>;
  addReverse(serial: string, remotePort: number, localPort: number): Promise<void>;
  removeReverse(serial: string, remotePort: number): Promise<void>;
}

export interface ReverseTetherInitOptions {
  readonly adbDriver?: ReverseTetherAdbDriver;
  /** Override whether the background ADB socket tracker runs (defaults to true only with default driver). */
  readonly enableTracker?: boolean;
}

export type ReverseTetherStatusListener = (status: ReverseTetherStatus) => void;

export function parseAndroidProxySetting(stdout: string): string | null {
  const trimmed = (stdout || '').trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return null;
  return trimmed;
}

export function formatShellProxyArg(value: string): string {
  const trimmed = (value || '').trim();
  if (/^[a-zA-Z0-9.:_\-\[\]]+$/.test(trimmed)) return trimmed;
  return `'${trimmed.replace(/'/g, `'\\''`)}'`;
}

export function parseAdbTrackDevices(payload: string): MobileDevice[] {
  const devices: MobileDevice[] = [];
  for (const raw of (payload || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(\S+)\s+(no permissions(?: \([^)]*\))?|\S+)$/.exec(line);
    if (!m) continue;
    const [, serial, stateRaw] = m;
    const connection = classifyConnection(serial);
    devices.push({
      serial,
      state: stateRaw.startsWith('no permissions') ? 'no permissions' : stateRaw,
      connection,
      name: serial
    });
  }
  return devices;
}

function createDefaultAdbDriver(): ReverseTetherAdbDriver {
  const ensureOk = (res: { stdout: string; stderr: string; code: number }, fallbackMsg: string) => {
    const errOut = (res.stderr || '').trim();
    const out = (res.stdout || '').trim();
    if (res.code !== 0) {
      throw new Error(errOut || out || fallbackMsg);
    }
    if (/^(error:|exception|failure)/im.test(errOut)) {
      throw new Error(errOut);
    }
  };

  return {
    listDevices: async () => (await DeviceManager.getSnapshot()).devices,
    getHttpProxy: async serial => {
      const res = await DeviceManager.runAdb(['-s', serial, 'shell', 'settings', 'get', 'global', 'http_proxy'], 6000);
      ensureOk(res, `Failed to read global http_proxy on ${serial}`);
      return parseAndroidProxySetting(res.stdout);
    },
    setHttpProxy: async (serial, value) => {
      const res = await DeviceManager.runAdb(
        ['-s', serial, 'shell', 'settings', 'put', 'global', 'http_proxy', formatShellProxyArg(value)],
        6000
      );
      ensureOk(res, `Failed to set global http_proxy to "${value}" on ${serial}`);
    },
    addReverse: async (serial, remotePort, localPort) => {
      const res = await DeviceManager.runAdb(['-s', serial, 'reverse', `tcp:${remotePort}`, `tcp:${localPort}`], 8000);
      ensureOk(res, `Failed to establish adb reverse tcp:${remotePort} -> tcp:${localPort} on ${serial}`);
    },
    removeReverse: async (serial, remotePort) => {
      const res = await DeviceManager.runAdb(['-s', serial, 'reverse', '--remove', `tcp:${remotePort}`], 6000);
      ensureOk(res, `Failed to remove adb reverse tcp:${remotePort} on ${serial}`);
    }
  };
}

/**
 * Coordinates USB reverse tethering across Android devices:
 * - Single shared loopback-only HTTP + HTTPS CONNECT proxy (`ReverseTetherProxy`, default 8888)
 * - Per-device `adb reverse tcp:<port> tcp:<port>` + `settings put global http_proxy`
 * - Immediate disk persistence in `StorageService` prior to mutating phone settings
 * - Automatic cleanup on stop, app shutdown, proxy crash, and device disconnect/reconnect
 */
export class ReverseTetherService {
  private static proxy = new ReverseTetherProxy();
  private static adbDriver: ReverseTetherAdbDriver = createDefaultAdbDriver();
  private static trackerEnabled = true;

  private static activeSessions = new Map<string, ReverseTetherDeviceSession>();
  private static startingDevices = new Set<string>();
  private static deviceQueues = new Map<string, Promise<unknown>>();
  private static statusListeners = new Set<ReverseTetherStatusListener>();

  private static crashUnsub: (() => void) | null = null;
  private static snapshotUnsub: (() => void) | null = null;
  private static statsTimer: ReturnType<typeof setInterval> | null = null;
  private static lastEmittedKey = '';
  private static lastError: string | undefined;

  private static trackSocket: net.Socket | null = null;
  private static trackReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private static shuttingDown = false;
  private static initialized = false;

  public static async initialize(options?: ReverseTetherInitOptions): Promise<void> {
    this.shuttingDown = false;
    if (options?.adbDriver) {
      this.adbDriver = options.adbDriver;
      this.trackerEnabled = options.enableTracker ?? false;
    } else if (!this.initialized) {
      this.adbDriver = createDefaultAdbDriver();
      this.trackerEnabled = options?.enableTracker ?? true;
    } else if (options?.enableTracker !== undefined) {
      this.trackerEnabled = options.enableTracker;
    }

    if (!this.crashUnsub) {
      this.crashUnsub = this.proxy.onCrash(err => {
        void this.handleProxyCrash(err);
      });
    }
    if (!this.snapshotUnsub) {
      this.snapshotUnsub = DeviceManager.onDevicesSnapshot(devices => {
        void this.reconcileDevices(devices);
      });
    }

    this.initialized = true;
    await this.recoverStaleSessions();
    this.syncWatcher();
    this.syncTicker();
    this.emitStatus();
  }

  public static onStatusChanged(cb: ReverseTetherStatusListener): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  public static getProxyPort(): number | null {
    return this.proxy.getPort();
  }

  public static isProxyRunning(): boolean {
    return this.proxy.isRunning();
  }

  public static getSnapshotSync(): ReverseTetherStatus {
    return this.buildStatusSnapshot();
  }

  public static async getStatus(deviceId?: string): Promise<ReverseTetherStatus> {
    const base = this.buildStatusSnapshot();
    const devicesToQuery = new Set<string>();
    for (const s of base.activeDevices) devicesToQuery.add(s.deviceId);
    if (deviceId) devicesToQuery.add(deviceId);

    const liveProxyByDevice = new Map<string, string | null>();
    if (devicesToQuery.size > 0) {
      const devices = await this.adbDriver.listDevices().catch(() => [] as readonly MobileDevice[]);
      const readySet = new Set(devices.filter(d => d.state === 'device').map(d => d.serial));
      await Promise.all(
        [...devicesToQuery].map(async id => {
          if (!readySet.has(id)) {
            liveProxyByDevice.set(id, null);
            return;
          }
          const val = await this.adbDriver.getHttpProxy(id).catch(() => null);
          liveProxyByDevice.set(id, val);
        })
      );
    }

    const activeDevices = base.activeDevices.map(d => ({
      ...d,
      ...(liveProxyByDevice.has(d.deviceId) ? { currentDeviceProxy: liveProxyByDevice.get(d.deviceId) ?? null } : {})
    }));

    if (!deviceId) {
      return {
        ...base,
        activeDevices
      };
    }

    const active = activeDevices.find(d => d.deviceId === deviceId);
    const pending = base.pendingRecovery.find(p => p.deviceId === deviceId);
    return {
      ...base,
      activeDevices,
      deviceId,
      active: Boolean(active),
      currentProxy: liveProxyByDevice.get(deviceId) ?? null,
      previousProxy: active?.previousProxy ?? pending?.previousProxy ?? null
    };
  }

  public static async start(deviceId: string, port?: number): Promise<ReverseTetherStartResult> {
    const serial = (deviceId || '').trim();
    if (!serial) {
      throw new Error('Provide a non-empty deviceId.');
    }
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      throw new Error(`Invalid port "${port}". Port must be an integer between 1 and 65535.`);
    }

    await this.ensureInitialized();

    return await this.withDeviceLock(serial, async () => {
      const devices = await this.adbDriver.listDevices();
      const device = devices.find(d => d.serial === serial);
      if (!device) {
        throw new Error(`Device "${serial}" is not connected.`);
      }
      if (device.state === 'unauthorized') {
        throw new Error('Allow USB debugging on the phone first.');
      }
      if (device.state !== 'device') {
        throw new Error(`Device "${serial}" is ${device.state} (must be connected and ready).`);
      }
      if (device.connection !== 'usb') {
        const label = device.connection === 'wifi' ? 'Wi-Fi' : 'emulator';
        throw new Error(
          `USB reverse tethering only works with USB-connected devices. Device "${serial}" is connected via ${label}, and adb reverse over ${label} is refused.`
        );
      }

      const existingActive = this.activeSessions.get(serial);
      if (existingActive) {
        if (port === undefined || port === existingActive.port) {
          return {
            deviceId: serial,
            port: existingActive.port,
            previousProxy: existingActive.previousProxy
          };
        }
        if (this.activeSessions.size > 1) {
          throw new Error(
            `Cannot switch reverse tether port to ${port} while other USB devices are sharing port ${existingActive.port}. Stop them first or omit port.`
          );
        }
        await this.stopLocked(serial);
      }

      let boundPort = this.proxy.getPort();
      let startedProxyHere = false;
      this.startingDevices.add(serial);
      try {
        if (this.proxy.isRunning() && boundPort !== null) {
          if (port !== undefined && port !== boundPort) {
            throw new Error(
              `Reverse tethering proxy is already running on port ${boundPort}. Stop active sessions first or omit port to share port ${boundPort}.`
            );
          }
        } else {
          const bound = await this.proxy.start(port);
          boundPort = bound.port;
          startedProxyHere = true;
        }

        let reverseAdded = false;
        let persistedHere = false;
        const staleSaved = StorageService.getReverseTetherSessions().find(s => s.deviceId === serial);

        try {
          const observedProxy = await this.adbDriver.getHttpProxy(serial);
          const previousProxy =
            staleSaved && observedProxy === `127.0.0.1:${staleSaved.port}` ? staleSaved.previousProxy : observedProxy;

          const startedAt = Date.now();
          const persisted: ReverseTetherPersistedSession = {
            deviceId: serial,
            port: boundPort,
            previousProxy,
            startedAt
          };
          // Persist BEFORE changing settings on the phone so a sudden crash always knows what to restore.
          StorageService.upsertReverseTetherSession(persisted);
          persistedHere = true;

          await this.adbDriver.addReverse(serial, boundPort, boundPort);
          reverseAdded = true;

          await this.adbDriver.setHttpProxy(serial, `127.0.0.1:${boundPort}`);

          this.activeSessions.set(serial, {
            ...persisted,
            deviceName: device.name
          });
          this.lastError = undefined;
          this.syncTicker();
          this.syncWatcher();
          this.emitStatus();

          return {
            deviceId: serial,
            port: boundPort,
            previousProxy
          };
        } catch (err) {
          if (reverseAdded) {
            await this.adbDriver.removeReverse(serial, boundPort).catch(() => undefined);
          }
          if (persistedHere) {
            if (staleSaved) {
              StorageService.upsertReverseTetherSession(staleSaved);
            } else {
              StorageService.removeReverseTetherSession(serial);
            }
          }
          if (startedProxyHere && this.activeSessions.size === 0) {
            await this.proxy.stop().catch(() => undefined);
          }
          throw err;
        }
      } finally {
        this.startingDevices.delete(serial);
      }
    });
  }

  public static async stop(deviceId: string): Promise<ReverseTetherStopResult> {
    const serial = (deviceId || '').trim();
    if (!serial) {
      throw new Error('Provide a non-empty deviceId.');
    }
    await this.ensureInitialized();
    return await this.withDeviceLock(serial, () => this.stopLocked(serial));
  }

  private static async stopLocked(serial: string): Promise<ReverseTetherStopResult> {
    const active = this.activeSessions.get(serial);
    const saved = StorageService.getReverseTetherSessions().find(s => s.deviceId === serial);
    const session = active ?? saved;

    if (!session) {
      return {
        success: true,
        deviceId: serial,
        stopped: false,
        restoredProxy: null,
        proxyStopped: false,
        message: `Reverse tethering is not active for "${serial}".`
      };
    }

    this.activeSessions.delete(serial);
    const restoreValue = session.previousProxy && session.previousProxy !== 'null' ? session.previousProxy : ':0';

    const devices = await this.adbDriver.listDevices().catch(() => [] as readonly MobileDevice[]);
    const isReady = devices.some(d => d.serial === serial && d.state === 'device');

    let restored = false;
    if (isReady) {
      try {
        await this.adbDriver.setHttpProxy(serial, restoreValue);
        await this.adbDriver.removeReverse(serial, session.port).catch(() => undefined);
        StorageService.removeReverseTetherSession(serial);
        restored = true;
      } catch {
        // Device disconnected mid-cleanup: keep persisted session so reconnect restores it.
        StorageService.upsertReverseTetherSession({
          deviceId: serial,
          port: session.port,
          previousProxy: session.previousProxy,
          startedAt: session.startedAt
        });
      }
    } else {
      StorageService.upsertReverseTetherSession({
        deviceId: serial,
        port: session.port,
        previousProxy: session.previousProxy,
        startedAt: session.startedAt
      });
    }

    const proxyStopped = await this.stopProxyIfIdle();
    this.syncTicker();
    this.syncWatcher();
    this.emitStatus();

    return {
      success: true,
      deviceId: serial,
      stopped: true,
      restoredProxy: restored ? restoreValue : null,
      proxyStopped,
      ...(restored
        ? {}
        : {
            pendingCleanup: true,
            message: `Device "${serial}" is disconnected; its proxy will be restored to ${restoreValue} automatically on reconnect.`
          })
    };
  }

  public static async reconcileDevices(devices: readonly MobileDevice[]): Promise<void> {
    const saved = StorageService.getReverseTetherSessions();
    if (this.activeSessions.size === 0 && saved.length === 0) return;

    const bySerial = new Map(devices.map(d => [d.serial, d]));
    let changed = false;
    let removedActive = false;

    for (const [serial] of [...this.activeSessions.entries()]) {
      const dev = bySerial.get(serial);
      if (!dev || dev.state !== 'device' || dev.connection !== 'usb') {
        this.activeSessions.delete(serial);
        changed = true;
        removedActive = true;
      }
    }

    if (removedActive && this.activeSessions.size === 0 && this.startingDevices.size === 0 && this.proxy.isRunning()) {
      await this.proxy.stop().catch(() => undefined);
      changed = true;
    }

    const staleToRecover = StorageService.getReverseTetherSessions().filter(s => {
      if (this.activeSessions.has(s.deviceId) || this.startingDevices.has(s.deviceId)) return false;
      const dev = bySerial.get(s.deviceId);
      return Boolean(dev && dev.state === 'device');
    });

    for (const stale of staleToRecover) {
      const recovered = await this.withDeviceLock(stale.deviceId, () => this.recoverSavedSessionLocked(stale));
      if (recovered) changed = true;
    }

    this.syncTicker();
    this.syncWatcher();
    if (changed) {
      this.emitStatus();
    }
  }

  public static async recoverStaleSessions(): Promise<void> {
    const saved = StorageService.getReverseTetherSessions();
    const unbacked = saved.filter(s => !this.activeSessions.has(s.deviceId));
    if (unbacked.length === 0) return;

    const devices = await this.adbDriver.listDevices().catch(() => [] as readonly MobileDevice[]);
    await this.reconcileDevices(devices);
  }

  private static async recoverSavedSessionLocked(session: ReverseTetherPersistedSession): Promise<boolean> {
    if (this.activeSessions.has(session.deviceId)) return false;
    const stillSaved = StorageService.getReverseTetherSessions().find(s => s.deviceId === session.deviceId);
    if (!stillSaved) return false;

    const restoreValue = stillSaved.previousProxy && stillSaved.previousProxy !== 'null' ? stillSaved.previousProxy : ':0';
    const expectedTetherProxy = `127.0.0.1:${stillSaved.port}`;

    try {
      const currentProxy = await this.adbDriver.getHttpProxy(stillSaved.deviceId);
      if (!currentProxy || currentProxy === expectedTetherProxy) {
        await this.adbDriver.setHttpProxy(stillSaved.deviceId, restoreValue);
      }
      await this.adbDriver.removeReverse(stillSaved.deviceId, stillSaved.port).catch(() => undefined);
      StorageService.removeReverseTetherSession(stillSaved.deviceId);
      return true;
    } catch {
      return false;
    }
  }

  public static async handleProxyCrash(err?: Error): Promise<void> {
    if (this.shuttingDown) return;
    const activeIds = [...this.activeSessions.keys()];
    this.lastError = err?.message ? `USB tethering proxy crashed: ${err.message}` : 'USB tethering proxy stopped unexpectedly.';
    this.activeSessions.clear();
    this.syncTicker();

    if (activeIds.length > 0) {
      const devices = await this.adbDriver.listDevices().catch(() => [] as readonly MobileDevice[]);
      const readySet = new Set(devices.filter(d => d.state === 'device').map(d => d.serial));
      const saved = StorageService.getReverseTetherSessions();

      await Promise.all(
        activeIds.map(async serial => {
          const sess = saved.find(s => s.deviceId === serial);
          if (!sess || !readySet.has(serial)) return;
          await this.withDeviceLock(serial, () => this.recoverSavedSessionLocked(sess));
        })
      );
    }

    this.syncWatcher();
    this.emitStatus();
  }

  public static async stopAll(): Promise<void> {
    this.shuttingDown = true;
    this.stopWatcher();
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }

    const activeIds = [...this.activeSessions.keys()];
    for (const serial of activeIds) {
      await this.withDeviceLock(serial, () => this.stopLocked(serial)).catch(() => undefined);
    }

    await this.proxy.stop().catch(() => undefined);
    this.emitStatus();
  }

  /** Test helper: simulates an unexpected proxy crash while Neemo stays running. */
  public static simulateProxyCrashForTest(err?: Error): void {
    this.proxy.simulateCrashForTest(err);
  }

  /**
   * Test helper: clears in-memory state WITHOUT running cleanup or deleting persisted sessions,
   * simulating a sudden process kill so restart recovery can be tested.
   */
  public static async resetForTest(opts?: { preservePersisted?: boolean }): Promise<void> {
    this.shuttingDown = true;
    this.stopWatcher();
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    this.activeSessions.clear();
    this.deviceQueues.clear();
    this.lastError = undefined;
    this.lastEmittedKey = '';
    this.initialized = false;
    await this.proxy.stop().catch(() => undefined);
    if (!opts?.preservePersisted) {
      for (const s of StorageService.getReverseTetherSessions()) {
        StorageService.removeReverseTetherSession(s.deviceId);
      }
    }
    this.shuttingDown = false;
  }

  private static async ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      await this.initialize();
    }
  }

  private static async stopProxyIfIdle(): Promise<boolean> {
    if (this.activeSessions.size > 0 || !this.proxy.isRunning()) return false;
    await this.proxy.stop().catch(() => undefined);
    return true;
  }

  private static shouldWatch(): boolean {
    return !this.shuttingDown && (this.activeSessions.size > 0 || StorageService.getReverseTetherSessions().length > 0);
  }

  private static syncTicker(): void {
    if (this.activeSessions.size > 0) {
      if (!this.statsTimer) {
        this.statsTimer = setInterval(() => {
          this.emitStatusIfChanged();
        }, 1000);
        this.statsTimer.unref?.();
      }
    } else if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  private static syncWatcher(): void {
    if (!this.trackerEnabled || !this.shouldWatch()) {
      this.stopWatcher();
      return;
    }
    if (!this.trackSocket && !this.trackReconnectTimer) {
      this.startAdbTrackDevices();
    }
  }

  private static stopWatcher(): void {
    if (this.trackReconnectTimer) {
      clearTimeout(this.trackReconnectTimer);
      this.trackReconnectTimer = null;
    }
    if (this.trackSocket) {
      try {
        this.trackSocket.destroy();
      } catch {
        /* ignore */
      }
      this.trackSocket = null;
    }
  }

  private static startAdbTrackDevices(): void {
    if (!this.trackerEnabled || !this.shouldWatch() || this.trackSocket) return;
    const tools = DeviceManager.getTools();
    if (!tools.available) return;

    const envPort = Number.parseInt(process.env.ANDROID_ADB_SERVER_PORT || '', 10);
    const adbPort = Number.isFinite(envPort) && envPort > 0 ? envPort : 5037;
    const sock = net.createConnection({ host: '127.0.0.1', port: adbPort });
    sock.unref();
    this.trackSocket = sock;

    let handshakeDone = false;
    let buf: Buffer = Buffer.alloc(0);

    const scheduleFallbackPoll = () => {
      if (this.trackSocket === sock) this.trackSocket = null;
      if (!this.shouldWatch() || this.trackReconnectTimer) return;
      this.trackReconnectTimer = setTimeout(async () => {
        this.trackReconnectTimer = null;
        if (!this.shouldWatch()) return;
        const devices = await this.adbDriver.listDevices().catch(() => null);
        if (devices) await this.reconcileDevices(devices);
        if (this.shouldWatch()) this.startAdbTrackDevices();
      }, 2000);
      this.trackReconnectTimer.unref?.();
    };

    sock.once('connect', () => {
      try {
        sock.write(AdbSocketClient.encodeCommand('host:track-devices'));
      } catch {
        sock.destroy();
      }
    });

    sock.on('data', (chunk: Buffer) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      if (!handshakeDone) {
        if (buf.length < 4) return;
        const status = buf.subarray(0, 4).toString('ascii');
        buf = buf.subarray(4);
        if (status !== 'OKAY') {
          sock.destroy();
          return;
        }
        handshakeDone = true;
      }

      while (buf.length >= 4) {
        const lenHex = buf.subarray(0, 4).toString('ascii');
        const len = Number.parseInt(lenHex, 16);
        if (!Number.isFinite(len) || len < 0) {
          sock.destroy();
          return;
        }
        if (buf.length < 4 + len) return;
        const payload = buf.subarray(4, 4 + len).toString('utf8');
        buf = buf.subarray(4 + len);
        const devices = parseAdbTrackDevices(payload);
        void this.reconcileDevices(devices);
      }
    });

    sock.on('error', () => {
      sock.destroy();
    });
    sock.on('close', scheduleFallbackPoll);
  }

  private static withDeviceLock<T>(serial: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.deviceQueues.get(serial) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const marker = run.then(
      () => undefined,
      () => undefined
    );
    this.deviceQueues.set(serial, marker);
    void marker.finally(() => {
      if (this.deviceQueues.get(serial) === marker) {
        this.deviceQueues.delete(serial);
      }
    });
    return run;
  }

  private static buildStatusSnapshot(): ReverseTetherStatus {
    const stats = this.proxy.getStats();
    const activeDevices = [...this.activeSessions.values()].map(s => ({ ...s }));
    const activeSet = new Set(activeDevices.map(d => d.deviceId));
    const pendingRecovery = StorageService.getReverseTetherSessions().filter(s => !activeSet.has(s.deviceId));
    const port = this.proxy.getPort() ?? activeDevices[0]?.port ?? DEFAULT_REVERSE_TETHER_PORT;

    return {
      running: this.proxy.isRunning(),
      host: '127.0.0.1',
      port: this.proxy.isRunning() || activeDevices.length > 0 ? port : null,
      activeConnections: stats.activeConnections,
      totalConnections: stats.totalConnections,
      bytesUp: stats.bytesUp,
      bytesDown: stats.bytesDown,
      totalBytes: stats.totalBytes,
      activeDevices,
      pendingRecovery,
      ...(this.lastError ? { lastError: this.lastError } : {}),
      limits: REVERSE_TETHER_LIMITS
    };
  }

  private static emitStatusIfChanged(): void {
    const snap = this.buildStatusSnapshot();
    const key = `${snap.running}:${snap.port}:${snap.activeConnections}:${snap.totalConnections}:${snap.totalBytes}:${snap.activeDevices.map(d => d.deviceId).join(',')}:${snap.pendingRecovery.map(p => p.deviceId).join(',')}:${snap.lastError || ''}`;
    if (key === this.lastEmittedKey) return;
    this.lastEmittedKey = key;
    for (const cb of this.statusListeners) {
      try {
        cb(snap);
      } catch {
        /* ignore */
      }
    }
  }

  private static emitStatus(): void {
    const snap = this.buildStatusSnapshot();
    this.lastEmittedKey = `${snap.running}:${snap.port}:${snap.activeConnections}:${snap.totalConnections}:${snap.totalBytes}:${snap.activeDevices.map(d => d.deviceId).join(',')}:${snap.pendingRecovery.map(p => p.deviceId).join(',')}:${snap.lastError || ''}`;
    for (const cb of this.statusListeners) {
      try {
        cb(snap);
      } catch {
        /* ignore */
      }
    }
  }
}
