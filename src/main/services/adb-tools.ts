/**
 * Pure helpers for the Android device features: parsing adb output and
 * choosing the command that runs a mobile project on a device.
 * No Electron imports, so it is unit-tested directly (test/adb-tools.test.ts).
 */
import { DeviceConnection, DiscoveredDevice, MobileDevice } from '../../shared/types';

/** `192.168.1.23:5555`, `[fe80::1]:5555`, or an mDNS name such as `adb-R58M…._adb-tls-connect._tcp`. */
export function classifyConnection(serial: string): DeviceConnection {
  if (/^emulator-\d+$/.test(serial)) return 'emulator';
  if (/\._adb-tls-connect\._tcp\.?$/.test(serial) || /\._adb\._tcp\.?$/.test(serial)) return 'wifi';
  if (/^(\d{1,3}\.){3}\d{1,3}:\d+$/.test(serial) || /^\[[0-9a-f:]+\]:\d+$/i.test(serial)) return 'wifi';
  return 'usb';
}

/** Turn `SM_S918B` / `Pixel_7_Pro` into `SM S918B` / `Pixel 7 Pro`. */
function prettyModel(model: string | undefined): string | undefined {
  return model ? model.replace(/_/g, ' ').trim() : undefined;
}

/** Parse `adb devices -l`. */
export function parseAdbDevices(output: string): MobileDevice[] {
  const devices: MobileDevice[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*') || line.startsWith('adb ')) continue;
    // "<serial> <state> [key:value …]" — "no permissions (…)" is the one state with spaces.
    const m = /^(\S+)\s+(no permissions(?: \([^)]*\))?|\S+)(.*)$/.exec(line);
    if (!m) continue;
    const [, serial, stateRaw, rest] = m;
    const props: Record<string, string> = {};
    for (const tok of rest.trim().split(/\s+/)) {
      const i = tok.indexOf(':');
      if (i > 0) props[tok.slice(0, i)] = tok.slice(i + 1);
    }
    const connection = classifyConnection(serial);
    const model = prettyModel(props.model);
    devices.push({
      serial,
      state: stateRaw.startsWith('no permissions') ? 'no permissions' : stateRaw,
      connection,
      name: model || serial,
      model,
      address: connection === 'wifi' && serial.includes(':') && !serial.includes('._tcp') ? serial : undefined
    });
  }
  return devices;
}

/** Device properties read with one `adb shell` call (see GETPROP_SCRIPT). */
export interface DeviceProps {
  manufacturer?: string;
  model?: string;
  androidVersion?: string;
  sdk?: number;
  avd?: string;
  /** Retail name some makers set, e.g. "Redmi 13C 5G" for model 23124RN87I. */
  marketName?: string;
}

/** Printed one value per line, in this order. Empty lines are kept (the property is unset). */
export const GETPROP_KEYS = [
  'ro.product.manufacturer',
  'ro.product.model',
  'ro.build.version.release',
  'ro.build.version.sdk',
  'ro.boot.qemu.avd_name',
  'ro.kernel.qemu.avd_name',
  'ro.product.marketname',
  'ro.config.marketing_name'
] as const;
export const GETPROP_SCRIPT = GETPROP_KEYS.map(k => `getprop ${k}`).join(';');

export function parseGetprop(output: string): DeviceProps {
  const v = output.split(/\r?\n/).map(s => s.trim());
  const sdk = Number(v[3]);
  return {
    manufacturer: v[0] || undefined,
    model: v[1] || undefined,
    androidVersion: v[2] || undefined,
    sdk: Number.isFinite(sdk) && sdk > 0 ? sdk : undefined,
    avd: v[4] || v[5] || undefined,
    marketName: v[6] || v[7] || undefined
  };
}

/** Friendly device name: "Samsung SM-S918B", "Google Pixel 7", the AVD name for an emulator. */
export function deviceDisplayName(device: Pick<MobileDevice, 'serial' | 'model' | 'connection'>, props: DeviceProps): string {
  if (props.avd) return props.avd.replace(/_/g, ' ');
  if (props.marketName) return props.marketName;
  const model = props.model || device.model;
  if (!model) return device.serial;
  const maker = props.manufacturer ? props.manufacturer.charAt(0).toUpperCase() + props.manufacturer.slice(1) : '';
  return maker && !model.toLowerCase().startsWith(maker.toLowerCase()) ? `${maker} ${model}` : model;
}

/**
 * Parse `adb mdns services`:
 *   adb-R58M12345AB-x1y2z3	_adb-tls-connect._tcp	192.168.1.23:37291
 *   studio-Ab12Cd	_adb-tls-pairing._tcp	192.168.1.23:41567
 */
export function parseMdnsServices(output: string): DiscoveredDevice[] {
  const found: DiscoveredDevice[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const parts = raw.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const [name, type, address] = parts;
    if (!/:\d+$/.test(address)) continue;
    if (type.startsWith('_adb-tls-pairing')) found.push({ name, kind: 'pairing', address });
    else if (type.startsWith('_adb-tls-connect') || type.startsWith('_adb._tcp')) found.push({ name, kind: 'connect', address });
  }
  return found;
}

export function hostOf(address: string): string {
  const m = /^\[([^\]]+)\]:\d+$/.exec(address);
  if (m) return m[1];
  const i = address.lastIndexOf(':');
  return i > 0 ? address.slice(0, i) : address;
}

/** `host:port` with a sane host and port, or null. A bare host gets `defaultPort`. */
export function normalizeAddress(input: string, defaultPort?: number): string | null {
  const s = (input || '').trim();
  const m = /^\[([0-9a-f:]+)\](?::(\d{1,5}))?$/i.exec(s) || /^([a-z0-9][a-z0-9.\-_]*)(?::(\d{1,5}))?$/i.exec(s);
  if (!m) return null;
  const host = m[1];
  const port = m[2] ? Number(m[2]) : defaultPort;
  if (!port || port < 1 || port > 65535) return null;
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
}

/** `adb pair` output → success / error text. */
export function parsePairResult(output: string): { success: boolean; message: string } {
  const text = output.trim();
  if (/Successfully paired/i.test(text)) return { success: true, message: text.split(/\r?\n/).find(l => /Successfully paired/i.test(l)) || text };
  const line = text.split(/\r?\n/).filter(Boolean).pop() || 'Pairing failed';
  let message = line.replace(/^(error|Failed):\s*/i, '');
  if (/wrong password|protocol fault|unable to start pairing/i.test(text)) {
    message = 'Pairing failed — check the 6-digit code and the pairing port (the code changes every time the dialog opens).';
  }
  return { success: false, message };
}

/** `adb connect` output → success / error text. adb exits 0 even when connecting failed. */
export function parseConnectResult(output: string): { success: boolean; message: string } {
  const text = output.trim();
  if (/^(connected to|already connected to)/im.test(text)) {
    return { success: true, message: text.split(/\r?\n/).find(l => /connected to/i.test(l)) || text };
  }
  let message = text.split(/\r?\n/).filter(Boolean).pop() || 'Could not connect';
  if (/failed to authenticate/i.test(text)) message = 'The device refused the connection — pair it first, or accept the prompt on the phone.';
  else if (/refused|actively refused/i.test(text)) message = 'Connection refused — check the IP address and port shown under Wireless debugging.';
  else if (/timed out|failed to respond|10060/i.test(text)) message = 'The device did not answer — make sure the phone and this PC are on the same Wi-Fi.';
  return { success: false, message: message.replace(/^(error|failed):\s*/i, '') };
}

/** The phone's Wi-Fi IPv4 address from `ip route` (or `ip -f inet addr show wlan0`). */
export function parseWlanIp(output: string): string | null {
  const lines = output.split(/\r?\n/);
  const pick = (re: RegExp, wifiOnly: boolean) => {
    for (const l of lines) {
      if (wifiOnly && !/\b(wlan\d*|swlan\d*|wifi\w*)\b/i.test(l)) continue;
      const m = re.exec(l);
      if (m && !m[1].startsWith('127.')) return m[1];
    }
    return null;
  };
  const src = /\bsrc\s+((?:\d{1,3}\.){3}\d{1,3})/;
  const inet = /\binet\s+((?:\d{1,3}\.){3}\d{1,3})/;
  return pick(src, true) || pick(inet, true) || pick(src, false);
}

/** The QR code Android's "Pair device with QR code" scanner expects. */
export function buildPairingQr(name: string, password: string): string {
  return `WIFI:T:ADB;S:${name};P:${password};;`;
}

/** A command that runs the app on a device. `shell` is run through the shell as-is. */
export interface DeviceRunCommand {
  /** Shell command line (run with shell: true in the project folder). */
  shell: string;
  /** The project's dev server (Metro) must be running for the app to load its JS. */
  needsDevServer: boolean;
  /** How the command was chosen, for the log. */
  source: 'custom' | 'script' | 'react-native' | 'expo' | 'capacitor' | 'ionic';
}

export interface RunCommandInput {
  framework: string;
  /** package.json contents (scripts + dependencies). */
  pkg: { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null;
  /** Major version of @react-native-community/cli installed in the project, when known. */
  rnCliMajor?: number | null;
  packageManager?: string;
  customCommand?: string;
  serial: string;
  port: number;
}

/** Quote one argument for cmd.exe (serials may contain dots, colons and brackets — never quotes). */
function q(arg: string): string {
  return /^[\w.:\-[\]@/]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '')}"`;
}

/**
 * Choose how to build + install + launch a mobile project on one device.
 *  - a custom command from the project's settings (`{device}`, `{port}` placeholders),
 *  - React Native CLI: the project's own `android` script when it is `react-native run-android …`
 *    (keeps flags like --active-arch-only), else `npx react-native run-android`,
 *  - Expo: `npx expo run:android --device`,
 *  - Ionic / Capacitor: `npx (ionic) cap run android --target`.
 * Returns null when the project has no way to run on Android.
 */
export function resolveDeviceRunCommand(input: RunCommandInput): DeviceRunCommand | null {
  const { serial, port } = input;
  const custom = (input.customCommand || '').trim();
  if (custom) {
    return {
      shell: custom.replace(/\{device\}/g, q(serial)).replace(/\{port\}/g, String(port)),
      needsDevServer: input.framework === 'react-native',
      source: 'custom'
    };
  }
  const deps = { ...(input.pkg?.dependencies || {}), ...(input.pkg?.devDependencies || {}) };
  const scripts = input.pkg?.scripts || {};

  if (input.framework === 'react-native') {
    if (deps.expo && !deps['@react-native-community/cli']) {
      return { shell: `npx expo run:android --device ${q(serial)} --no-bundler --port ${port}`, needsDevServer: true, source: 'expo' };
    }
    // CLI 12+ renamed --deviceId to --device (the old name still works but warns).
    const deviceFlag = input.rnCliMajor != null && input.rnCliMajor < 12 ? '--deviceId' : '--device';
    const tail = `${deviceFlag} ${q(serial)} --no-packager --port ${port}`;
    const androidScript = scripts.android?.trim();
    if (androidScript && /^(npx\s+)?react-native\s+run-android\b/.test(androidScript) && !/--(device|deviceId|list-devices|interactive)\b/.test(androidScript)) {
      const run =
        input.packageManager === 'yarn' ? 'yarn android' : input.packageManager === 'pnpm' || input.packageManager === 'bun' ? `${input.packageManager} run android` : 'npm run android --';
      return { shell: `${run} ${tail}`, needsDevServer: true, source: 'script' };
    }
    return { shell: `npx react-native run-android ${tail}`, needsDevServer: true, source: 'react-native' };
  }

  if (deps['@capacitor/android']) {
    if (deps['@ionic/cli']) {
      return { shell: `npx ionic capacitor run android --target ${q(serial)}`, needsDevServer: false, source: 'ionic' };
    }
    return { shell: `npx cap run android --target ${q(serial)}`, needsDevServer: false, source: 'capacitor' };
  }
  return null;
}
