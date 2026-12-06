import { execFile, spawn, ChildProcess } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  DeviceActionResult,
  DeviceRunState,
  DeviceSnapshot,
  DeviceToolStatus,
  DiscoveredDevice,
  EmulatorInfo,
  MobileDevAction,
  MobileDevice,
  ProjectMetadata,
  QrPairingSession,
  QrPairingStatus
} from '../../shared/types';
import { listMetroTargets, metroBroadcast, metroHttpReload, openMetroDebugger, pickDebugTarget } from './metro-tools';
import { cleanAnsi } from '../../shared/ansi-cleaner';
import {
  DeviceProps,
  GETPROP_SCRIPT,
  buildPairingQr,
  deviceDisplayName,
  hostOf,
  normalizeAddress,
  parseAdbDevices,
  parseConnectResult,
  parseGetprop,
  parseMdnsServices,
  parsePairResult,
  parseWlanIp,
  resolveDeviceRunCommand
} from './adb-tools';
import { ConfigManager } from './config-manager';
import { PortManager } from './port-manager';
import { ProcessManager } from './process-manager';
import { StorageService } from './storage-service';

const exe = process.platform === 'win32' ? '.exe' : '';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const ERROR_LINE = /\b(error|exception|failed|fatal|could not|unable to)\b|FAILURE|✖|BUILD FAILED/i;

interface AdbResult {
  stdout: string;
  stderr: string;
  code: number;
}

interface RunningBuild {
  state: DeviceRunState;
  child: ChildProcess;
  lastError?: string;
}

/**
 * Android devices for mobile projects, through the Android SDK's adb:
 * listing devices (USB, Wi-Fi, emulators), wireless pairing (QR code or
 * pairing code, Android 11+), connecting by address, switching a USB device
 * to Wi-Fi (adb tcpip, any Android version), launching emulators, and
 * building + installing + launching a project on a chosen device.
 */
export class DeviceManager {
  private static tools: DeviceToolStatus | null = null;
  private static toolsCheckedAt = 0;
  private static props = new Map<string, DeviceProps>();
  private static snapshotInFlight: Promise<DeviceSnapshot> | null = null;
  private static lastDevices: MobileDevice[] = [];

  private static qr: { id: string; name: string; password: string; cancelled: boolean } | null = null;
  private static pairingListeners = new Set<(s: QrPairingStatus) => void>();
  private static snapshotListeners = new Set<(devices: MobileDevice[]) => void>();

  private static builds = new Map<string, RunningBuild>();
  private static finished = new Map<string, DeviceRunState>();
  private static runListeners = new Set<(s: DeviceRunState) => void>();

  // ------------------------------------------------------------------ tools

  /** Find adb (and the emulator) in the Android SDK. Re-checked every 30 s while missing. */
  public static getTools(): DeviceToolStatus {
    if (this.tools?.available || (this.tools && Date.now() - this.toolsCheckedAt < 30_000)) return this.tools!;
    this.toolsCheckedAt = Date.now();
    const sdkCandidates = [
      process.env.ANDROID_HOME,
      process.env.ANDROID_SDK_ROOT,
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
      process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'AppData', 'Local', 'Android', 'Sdk')
    ].filter((p): p is string => !!p);

    let adbPath = process.env.NEEMO_ADB_EXE && fs.existsSync(process.env.NEEMO_ADB_EXE) ? process.env.NEEMO_ADB_EXE : undefined;
    let sdkPath = sdkCandidates.find(p => fs.existsSync(path.join(p, 'platform-tools', `adb${exe}`)));
    if (!adbPath && sdkPath) adbPath = path.join(sdkPath, 'platform-tools', `adb${exe}`);
    if (!adbPath) {
      // Platform-tools installed on their own and put on PATH.
      for (const dir of (process.env.PATH || process.env.Path || '').split(path.delimiter)) {
        const candidate = dir && path.join(dir, `adb${exe}`);
        if (candidate && fs.existsSync(candidate)) {
          adbPath = candidate;
          break;
        }
      }
    }
    if (!sdkPath && adbPath) {
      const parent = path.dirname(path.dirname(adbPath));
      if (path.basename(path.dirname(adbPath)).toLowerCase() === 'platform-tools') sdkPath = parent;
    }
    const emulatorPath = sdkPath && path.join(sdkPath, 'emulator', `emulator${exe}`);
    this.tools = adbPath
      ? { available: true, adbPath, sdkPath, emulatorPath: emulatorPath && fs.existsSync(emulatorPath) ? emulatorPath : undefined }
      : {
          available: false,
          error: 'Android SDK Platform-Tools (adb) not found. Install Android Studio or the Platform-Tools, or set ANDROID_HOME.'
        };
    return this.tools;
  }

  public static runAdb(args: string[], timeout = 10_000): Promise<AdbResult> {
    const tools = this.getTools();
    if (!tools.adbPath) return Promise.resolve({ stdout: '', stderr: tools.error || 'adb not found', code: -1 });
    return new Promise(resolve => {
      execFile(tools.adbPath!, args, { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : -1) : 0;
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || (err && !stdout ? err.message : '')), code });
      });
    });
  }

  private static adb(args: string[], timeout = 10_000): Promise<AdbResult> {
    return this.runAdb(args, timeout);
  }

  // --------------------------------------------------------------- listing

  /** Devices adb sees plus devices advertising wireless debugging. Concurrent callers share one run. */
  public static getSnapshot(): Promise<DeviceSnapshot> {
    if (!this.snapshotInFlight) {
      this.snapshotInFlight = this.readSnapshot().finally(() => {
        this.snapshotInFlight = null;
      });
    }
    return this.snapshotInFlight;
  }

  private static async readSnapshot(): Promise<DeviceSnapshot> {
    const tools = this.getTools();
    if (!tools.available) return { tools, devices: [], discovered: [] };
    const [list, mdns] = await Promise.all([this.adb(['devices', '-l'], 15_000), this.adb(['mdns', 'services'], 5000)]);
    const devices = parseAdbDevices(list.stdout);

    // Forget properties of devices that went away (a reconnect may be another phone on the same address).
    const present = new Set(devices.map(d => d.serial));
    for (const serial of this.props.keys()) if (!present.has(serial)) this.props.delete(serial);

    await Promise.all(
      devices.map(async d => {
        if (d.state !== 'device') return;
        let props = this.props.get(d.serial);
        if (!props) {
          const res = await this.adb(['-s', d.serial, 'shell', GETPROP_SCRIPT], 6000);
          if (res.code !== 0) return;
          props = parseGetprop(res.stdout);
          this.props.set(d.serial, props);
        }
        d.manufacturer = props.manufacturer;
        d.model = props.model || d.model;
        d.androidVersion = props.androidVersion;
        d.sdk = props.sdk;
        d.avd = props.avd;
        d.name = deviceDisplayName(d, props);
      })
    );

    // A device already connected is not "discovered" any more.
    const connectedHosts = new Set(devices.filter(d => d.address).map(d => d.address!));
    const discovered = parseMdnsServices(mdns.stdout).filter(
      s => !(s.kind === 'connect' && (connectedHosts.has(s.address) || devices.some(d => d.serial.startsWith(s.name))))
    );
    this.lastDevices = devices;
    for (const cb of this.snapshotListeners) {
      try {
        cb(devices.map(d => ({ ...d })));
      } catch {
        /* ignore listener errors */
      }
    }
    return { tools, devices, discovered };
  }

  public static onDevicesSnapshot(cb: (devices: MobileDevice[]) => void): () => void {
    this.snapshotListeners.add(cb);
    return () => this.snapshotListeners.delete(cb);
  }

  private static async listDevices(): Promise<MobileDevice[]> {
    return (await this.getSnapshot()).devices;
  }

  // --------------------------------------------------------- connect / pair

  public static async connect(addressInput: string): Promise<DeviceActionResult> {
    const address = normalizeAddress(addressInput, 5555);
    if (!address) return { success: false, error: 'Enter the IP address and port shown on the phone, e.g. 192.168.1.23:37291.' };
    const res = await this.adb(['connect', address], 20_000);
    const parsed = parseConnectResult(`${res.stdout}\n${res.stderr}`);
    if (!parsed.success) return { success: false, error: parsed.message };
    // "connected to" can still leave the device offline for a moment.
    for (let i = 0; i < 10; i++) {
      const dev = (await this.listDevices()).find(d => d.serial === address);
      if (dev?.state === 'device') return { success: true, serial: address, message: `Connected to ${dev.name}` };
      if (dev?.state === 'unauthorized') return { success: true, serial: address, message: 'Connected — allow USB debugging on the phone to finish.' };
      await sleep(500);
    }
    return { success: true, serial: address, message: parsed.message };
  }

  public static async disconnect(serial: string): Promise<DeviceActionResult> {
    if (!serial) return { success: false, error: 'No device given.' };
    const res = await this.adb(['disconnect', serial], 10_000);
    const out = `${res.stdout}\n${res.stderr}`.trim();
    if (/disconnected/i.test(out)) {
      this.props.delete(serial);
      return { success: true, message: 'Disconnected' };
    }
    return { success: false, error: out || 'Could not disconnect' };
  }

  /** Pair with the six-digit code from "Pair device with pairing code", then connect. */
  public static async pairWithCode(addressInput: string, code: string): Promise<DeviceActionResult> {
    const address = normalizeAddress(addressInput);
    if (!address) return { success: false, error: 'Enter the pairing IP address and port shown in the pairing dialog, e.g. 192.168.1.23:41567.' };
    const pin = (code || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(pin)) return { success: false, error: 'The pairing code has 6 digits.' };
    const res = await this.adb(['pair', address, pin], 25_000);
    const parsed = parsePairResult(`${res.stdout}\n${res.stderr}`);
    if (!parsed.success) return { success: false, error: parsed.message };
    const serial = await this.connectAfterPairing(address, guidOf(res.stdout), 10_000);
    if (serial) return { success: true, serial, message: 'Paired and connected' };
    return {
      success: true,
      needsConnectAddress: true,
      message: 'Paired. Now enter the IP address & port shown at the top of the Wireless debugging screen to connect.'
    };
  }

  /**
   * After `adb pair`, the phone advertises its connect service (mDNS name = the pairing guid).
   * adb often connects by itself; otherwise connect to the advertised address.
   */
  private static async connectAfterPairing(pairAddress: string, guid: string | null, timeoutMs: number, isCancelled = () => false): Promise<string | null> {
    const host = hostOf(pairAddress);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !isCancelled()) {
      const snap = await this.getSnapshot();
      const auto = snap.devices.find(d => d.state === 'device' && ((guid && d.serial.startsWith(guid)) || (d.address && hostOf(d.address) === host)));
      if (auto) return auto.serial;
      const svc = snap.discovered.find(s => s.kind === 'connect' && ((guid && s.name === guid) || hostOf(s.address) === host));
      if (svc) {
        const res = await this.connect(svc.address);
        if (res.success && res.serial) return res.serial;
      }
      await sleep(1000);
    }
    return null;
  }

  public static onPairingStatus(cb: (s: QrPairingStatus) => void): () => void {
    this.pairingListeners.add(cb);
    return () => this.pairingListeners.delete(cb);
  }

  private static emitPairing(status: QrPairingStatus): void {
    for (const l of this.pairingListeners) {
      try {
        l(status);
      } catch {
        /* listener errors are not ours */
      }
    }
  }

  /**
   * "Pair device with QR code": the phone scans `WIFI:T:ADB;S:<name>;P:<password>;;`, then
   * advertises an `_adb-tls-pairing._tcp` service named <name>. Neemo watches for it, pairs with
   * the password and connects. Progress is pushed through onPairingStatus.
   */
  public static startQrPairing(): QrPairingSession {
    if (this.qr) this.qr.cancelled = true;
    const id = crypto.randomBytes(6).toString('hex');
    const name = `neemo-${crypto.randomBytes(4).toString('hex')}`;
    const password = randomPassword(12);
    const session = { id, name, password, cancelled: false };
    this.qr = session;
    void this.runQrPairing(session);
    return { id, qrText: buildPairingQr(name, password) };
  }

  public static cancelQrPairing(id?: string): void {
    if (this.qr && (!id || this.qr.id === id)) {
      this.qr.cancelled = true;
      this.emitPairing({ id: this.qr.id, state: 'cancelled' });
      this.qr = null;
    }
  }

  private static async runQrPairing(session: { id: string; name: string; password: string; cancelled: boolean }): Promise<void> {
    const emit = (s: Omit<QrPairingStatus, 'id'>) => {
      if (!session.cancelled) this.emitPairing({ id: session.id, ...s });
    };
    emit({ state: 'waiting', message: 'Scan the code with the phone' });
    const deadline = Date.now() + 3 * 60_000;
    let service: DiscoveredDevice | undefined;
    while (!session.cancelled && Date.now() < deadline) {
      const res = await this.adb(['mdns', 'services'], 5000);
      service = parseMdnsServices(res.stdout).find(s => s.kind === 'pairing' && s.name === session.name);
      if (service) break;
      await sleep(1200);
    }
    if (session.cancelled) return;
    if (!service) {
      emit({ state: 'expired', message: 'The phone was not found. Make sure it is on the same Wi-Fi as this PC, then try again — or use a pairing code.' });
      return this.endQr(session);
    }
    emit({ state: 'pairing', message: `Pairing with ${hostOf(service.address)}…` });
    const res = await this.adb(['pair', service.address, session.password], 25_000);
    const parsed = parsePairResult(`${res.stdout}\n${res.stderr}`);
    if (session.cancelled) return;
    if (!parsed.success) {
      emit({ state: 'failed', message: parsed.message });
      return this.endQr(session);
    }
    emit({ state: 'connecting', message: 'Paired — connecting…' });
    const serial = await this.connectAfterPairing(service.address, guidOf(res.stdout), 20_000, () => session.cancelled);
    if (session.cancelled) return;
    if (serial) emit({ state: 'connected', serial, message: 'Connected' });
    else emit({ state: 'failed', message: 'Paired, but the phone did not connect. Use "Connect by IP address" with the address on the Wireless debugging screen.' });
    this.endQr(session);
  }

  private static endQr(session: { id: string }): void {
    if (this.qr?.id === session.id) this.qr = null;
  }

  /** Switch a USB-connected device to Wi-Fi debugging (works on every Android version). */
  public static async enableWifi(serial: string): Promise<DeviceActionResult> {
    const dev = (await this.listDevices()).find(d => d.serial === serial);
    if (!dev) return { success: false, error: 'The device is no longer connected.' };
    if (dev.state !== 'device') return { success: false, error: 'Allow USB debugging on the phone first.' };
    let ip = parseWlanIp((await this.adb(['-s', serial, 'shell', 'ip route'], 8000)).stdout);
    if (!ip) ip = parseWlanIp((await this.adb(['-s', serial, 'shell', 'ip -f inet addr show wlan0'], 8000)).stdout);
    if (!ip) return { success: false, error: "Couldn't find the phone's Wi-Fi address — turn on Wi-Fi on the phone (same network as this PC)." };
    const tcp = await this.adb(['-s', serial, 'tcpip', '5555'], 15_000);
    if (tcp.code !== 0 && !/restarting/i.test(tcp.stdout)) return { success: false, error: (tcp.stderr || tcp.stdout).trim() || 'adb tcpip failed' };
    await sleep(1500);
    let last: DeviceActionResult = { success: false, error: 'Could not connect' };
    for (let i = 0; i < 5; i++) {
      last = await this.connect(`${ip}:5555`);
      if (last.success) return { ...last, message: `Connected over Wi-Fi (${ip}:5555) — you can unplug the cable.` };
      await sleep(1000);
    }
    return last;
  }

  // ------------------------------------------------------------- emulators

  public static async listEmulators(): Promise<EmulatorInfo[]> {
    const tools = this.getTools();
    if (!tools.emulatorPath) return [];
    const out = await new Promise<string>(resolve => {
      execFile(tools.emulatorPath!, ['-list-avds'], { windowsHide: true, timeout: 15_000 }, (_e, stdout) => resolve(String(stdout || '')));
    });
    const names = out
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(s => /^[\w.\-]+$/.test(s));
    const running = this.lastDevices.filter(d => d.connection === 'emulator' && d.avd);
    return names.map(name => ({ name, runningSerial: running.find(d => d.avd === name)?.serial }));
  }

  /**
   * Start an AVD. The emulator exits at once when started detached with its output ignored,
   * so its output is piped (and drained); an exit in the first seconds is reported with its last lines.
   * The emulator keeps running after Neemo quits.
   */
  public static launchEmulator(name: string): Promise<DeviceActionResult> {
    const tools = this.getTools();
    if (!tools.emulatorPath) return Promise.resolve({ success: false, error: 'The Android Emulator is not installed in the SDK.' });
    if (!/^[\w.\-]+$/.test(name || '')) return Promise.resolve({ success: false, error: 'Invalid emulator name.' });
    return new Promise(resolve => {
      let tail = '';
      let settled = false;
      const done = (r: DeviceActionResult) => {
        if (!settled) {
          settled = true;
          resolve(r);
        }
      };
      try {
        const child = spawn(tools.emulatorPath!, ['-avd', name], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        const keep = (d: Buffer) => {
          tail = (tail + d.toString('utf-8')).slice(-2000);
        };
        child.stdout?.on('data', keep);
        child.stderr?.on('data', keep);
        child.on('error', err => done({ success: false, error: err.message }));
        child.on('exit', code => {
          const lines = tail.split(/\r?\n/).filter(l => /error|fatal|panic|not found|cannot/i.test(l));
          done({ success: false, error: (lines.pop() || `The emulator exited (code ${code})`).trim() });
        });
        setTimeout(() => done({ success: true, message: `Starting ${name.replace(/_/g, ' ')}…` }), 4000);
      } catch (err: any) {
        done({ success: false, error: err?.message || 'Could not start the emulator' });
      }
    });
  }

  // ---------------------------------------------------------- run on device

  public static onRunChange(cb: (s: DeviceRunState) => void): () => void {
    this.runListeners.add(cb);
    return () => this.runListeners.delete(cb);
  }

  private static emitRun(state: DeviceRunState): void {
    for (const l of this.runListeners) {
      try {
        l({ ...state });
      } catch {
        /* ignore */
      }
    }
  }

  public static getRuns(projectId?: string): DeviceRunState[] {
    const all = [...[...this.builds.values()].map(b => b.state), ...this.finished.values()];
    return projectId ? all.filter(s => s.projectId === projectId) : all;
  }

  /** Build, install and launch a mobile project on one device. Output goes to the project's Terminal. */
  public static async runOnDevice(projectId: string, serial: string): Promise<DeviceActionResult> {
    if (this.builds.has(projectId)) return { success: false, error: 'This project is already being installed on a device.' };
    const stored = StorageService.getProjects().find(p => p.id === projectId);
    if (!stored) return { success: false, error: 'Project not found.' };
    const project = ConfigManager.applyOverrides([stored])[0];
    const tools = this.getTools();
    if (!tools.available) return { success: false, error: tools.error };

    const device = (await this.listDevices()).find(d => d.serial === serial);
    if (!device) return { success: false, error: 'The device is no longer connected.' };
    if (device.state === 'unauthorized') return { success: false, error: 'Allow USB debugging on the phone first (check the prompt on its screen).' };
    if (device.state !== 'device') return { success: false, error: `The device is ${device.state}.` };

    const pkg = readJson(path.join(project.path, 'package.json'));
    const cliPkg = readJson(path.join(project.path, 'node_modules', '@react-native-community', 'cli', 'package.json'));
    const cliMajor = cliPkg?.version ? Number(String(cliPkg.version).split('.')[0]) : null;
    const port = project.allocatedPort || project.preferredPort || project.configuredPort || 8081;
    const cmd = resolveDeviceRunCommand({
      framework: project.framework,
      pkg,
      rnCliMajor: Number.isFinite(cliMajor) ? cliMajor : null,
      packageManager: project.packageManager,
      customCommand: project.deviceRunCommand,
      serial,
      port
    });
    if (!cmd) {
      return { success: false, error: 'Neemo does not know how to run this project on Android. Set a "Run on device" command in the project settings.' };
    }

    const log = (text: string, isError = false) => this.log(project, text, 'system', isError);
    if (cmd.needsDevServer && !ProcessManager.isProjectRunning(project.id) && !(await PortManager.isPortListening(port, 400))) {
      log(`[Neemo] Metro is not running on port ${port} — the app will install but can't load its JavaScript until you start the project.`, true);
    }
    log(`[Neemo] Building and installing on ${device.name} (${serial})…`);
    log(`[Neemo] Executing: ${cmd.shell} (cwd: ${project.path})`);

    const env = buildEnv(project, tools);
    let child: ChildProcess;
    try {
      child = spawn(cmd.shell, [], { cwd: project.path, env, shell: true, windowsHide: true });
    } catch (err: any) {
      log(`[Neemo] Could not start the build: ${err?.message}`, true);
      return { success: false, error: err?.message || 'Could not start the build' };
    }

    const state: DeviceRunState = {
      projectId,
      serial,
      deviceName: device.name,
      state: 'running',
      command: cmd.shell,
      startedAt: Date.now()
    };
    const build: RunningBuild = { state, child };
    this.builds.set(projectId, build);
    this.finished.delete(projectId);
    this.emitRun(state);

    const onData = (stream: 'stdout' | 'stderr') => (data: Buffer) => {
      const text = cleanAnsi(data.toString('utf-8'));
      if (!text.trim()) return;
      const isError = ERROR_LINE.test(text) && !/\b0 errors?\b/i.test(text);
      if (isError) build.lastError = text.split(/\r?\n/).find(l => ERROR_LINE.test(l))?.trim() || build.lastError;
      this.log(project, text, stream, stream === 'stderr' && isError);
    };
    child.stdout?.on('data', onData('stdout'));
    child.stderr?.on('data', onData('stderr'));

    let ended = false;
    const finish = (code: number | null, errMessage?: string) => {
      if (ended) return;
      ended = true;
      this.builds.delete(projectId);
      const cancelled = state.state === 'cancelled';
      const ok = !cancelled && code === 0;
      const next: DeviceRunState = {
        ...state,
        state: cancelled ? 'cancelled' : ok ? 'succeeded' : 'failed',
        endedAt: Date.now(),
        error: ok || cancelled ? undefined : errMessage || build.lastError || `The build exited with code ${code}`
      };
      this.finished.set(projectId, next);
      this.emitRun(next);
      log(
        cancelled
          ? '[Neemo] Install on device cancelled.'
          : ok
            ? `[Neemo] App installed and launched on ${device.name}.`
            : `[Neemo] Running on ${device.name} failed${next.error ? `: ${next.error}` : ''}.`,
        !ok && !cancelled
      );
    };
    child.on('close', code => finish(code));
    child.on('error', err => finish(-1, err.message));
    return { success: true, message: `Building and installing on ${device.name}…` };
  }

  // ------------------------------------------------------- developer actions

  /**
   * Reload / dev menu / React Native DevTools go through the project's Metro, exactly like
   * its r / d / j keys (they reach every app connected to it). "inspect-webview" opens
   * Chrome's (or Edge's) remote inspector for WebView apps such as Ionic / Capacitor.
   */
  public static async devAction(projectId: string, action: MobileDevAction): Promise<DeviceActionResult> {
    const stored = StorageService.getProjects().find(p => p.id === projectId);
    if (!stored) return { success: false, error: 'Project not found.' };
    const project = ConfigManager.applyOverrides([stored])[0];
    if (action === 'inspect-webview') return this.openWebViewInspector(project);
    if (action !== 'reload' && action !== 'dev-menu' && action !== 'devtools') return { success: false, error: 'Unknown action.' };

    const port = project.allocatedPort || project.preferredPort || project.configuredPort || 8081;
    if (!(await PortManager.isPortListening(port, 500))) {
      return { success: false, error: `Metro isn't running on port ${port} — start the project first.` };
    }
    const log = (text: string) => this.log(project, `[Neemo] ${text}`, 'system', false);
    // null = this Metro has no inspector (older React Native): skip the "is an app connected" check.
    const targets = await listMetroTargets(port).catch(() => null);
    if (targets && targets.length === 0) {
      return { success: false, error: 'No app is connected to Metro. Run the app on a device first.' };
    }

    try {
      if (action === 'reload') {
        await metroBroadcast(port, 'reload').catch(async () => {
          if (!(await metroHttpReload(port))) throw new Error('Metro did not accept the reload');
        });
        log('Reloading the app.');
        return { success: true, message: 'Reloading the app' };
      }
      if (action === 'dev-menu') {
        await metroBroadcast(port, 'devMenu');
        log('Opened the dev menu on the device.');
        return { success: true, message: 'Dev menu opened on the device' };
      }
      if (!targets) return { success: false, error: 'This React Native version has no React Native DevTools (it needs 0.76 or newer).' };
      const lastSerial = this.getRuns(projectId)[0]?.serial;
      const hint = (lastSerial && this.props.get(lastSerial)?.model) || undefined;
      const target = pickDebugTarget(targets, hint)!;
      await openMetroDebugger(port, target.id);
      log(`Opening React Native DevTools for ${target.title}.`);
      return { success: true, message: `Opening React Native DevTools — ${target.title}` };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Metro did not answer' };
    }
  }

  /** Chrome's (else Edge's) chrome://inspect page lists the WebViews of connected devices. */
  private static openWebViewInspector(project: ProjectMetadata): DeviceActionResult {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter((p): p is string => !!p);
    const find = (...parts: string[]) => roots.map(r => path.join(r, ...parts)).find(p => fs.existsSync(p));
    const chrome = find('Google', 'Chrome', 'Application', 'chrome.exe');
    const edge = find('Microsoft', 'Edge', 'Application', 'msedge.exe');
    const exePath = chrome || edge;
    if (!exePath) return { success: false, error: 'Install Google Chrome or Microsoft Edge to inspect the app on the device.' };
    const url = chrome ? 'chrome://inspect/#devices' : 'edge://inspect/#devices';
    try {
      const child = spawn(exePath, [url], { detached: true, stdio: 'ignore' });
      child.on('error', () => undefined);
      child.unref();
      this.log(project, `[Neemo] Opened ${url} — pick the app's WebView under the device to inspect it.`, 'system', false);
      return { success: true, message: `Opened ${chrome ? 'Chrome' : 'Edge'}'s device inspector` };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Could not open the browser' };
    }
  }

  public static async cancelRun(projectId: string): Promise<boolean> {
    const build = this.builds.get(projectId);
    if (!build) return false;
    build.state.state = 'cancelled';
    if (build.child.pid) await PortManager.killProcessTree(build.child.pid);
    return true;
  }

  public static async stopAll(): Promise<void> {
    if (this.qr) this.qr.cancelled = true;
    await Promise.all([...this.builds.keys()].map(id => this.cancelRun(id)));
  }

  private static log(project: ProjectMetadata, text: string, stream: 'stdout' | 'stderr' | 'system', isError: boolean): void {
    ProcessManager.appendLog({
      id: `${project.id}-${Date.now()}-dev-${Math.random()}`,
      projectId: project.id,
      projectName: project.name,
      timestamp: Date.now(),
      stream,
      text,
      isError
    });
  }
}

function guidOf(pairOutput: string): string | null {
  const m = /\[guid=([^\]\s]+)\]/.exec(pairOutput);
  return m ? m[1] : null;
}

function randomPassword(length: number): string {
  const alphabet = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function readJson(file: string): any {
  try {
    const text = fs.readFileSync(file, 'utf-8');
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return null;
  }
}

/** The project's env, with the SDK on PATH and ANDROID_HOME set so the build finds adb and the SDK. */
function buildEnv(project: ProjectMetadata, tools: DeviceToolStatus): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = { ...process.env, ...(project.env || {}) };
  // Windows env keys are case-insensitive but a copied object is not: keep one PATH key.
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
  const extra = [tools.adbPath && path.dirname(tools.adbPath)].filter(Boolean) as string[];
  env[pathKey] = [...extra, env[pathKey] || ''].join(path.delimiter);
  if (tools.sdkPath) {
    if (!env.ANDROID_HOME) env.ANDROID_HOME = tools.sdkPath;
    if (!env.ANDROID_SDK_ROOT) env.ANDROID_SDK_ROOT = tools.sdkPath;
  }
  env.FORCE_COLOR = '0';
  // The React Native CLI runs `gradlew.bat` from the android folder by name; with this set
  // (some shells and tools set it) cmd.exe no longer looks in the current folder and the build fails.
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'nodefaultcurrentdirectoryinexepath') delete env[k];
  return env;
}
