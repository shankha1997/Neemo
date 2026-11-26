import { describe, it, expect } from 'vitest';
import {
  buildPairingQr,
  classifyConnection,
  deviceDisplayName,
  normalizeAddress,
  parseAdbDevices,
  parseConnectResult,
  parseGetprop,
  parseMdnsServices,
  parsePairResult,
  parseWlanIp,
  resolveDeviceRunCommand
} from '../src/main/services/adb-tools';

describe('parseAdbDevices', () => {
  it('reads USB, Wi-Fi, mDNS, emulator and unauthorized devices', () => {
    const out = [
      '* daemon not running; starting now at tcp:5037',
      '* daemon started successfully',
      'List of devices attached',
      'R58M12345AB            device usb:1-1 product:dm3qxxx model:SM_S918B device:dm3q transport_id:1',
      '192.168.1.23:37291     device product:panther model:Pixel_7 device:panther transport_id:3',
      'adb-28131FDH2003HV-iDJxye._adb-tls-connect._tcp device product:husky model:Pixel_8_Pro device:husky transport_id:4',
      'emulator-5554          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:2',
      'ZY22ABCDEF             unauthorized usb:1-2 transport_id:5',
      '192.168.1.40:5555      offline transport_id:6',
      ''
    ].join('\r\n');
    const devices = parseAdbDevices(out);
    expect(devices.map(d => [d.serial, d.state, d.connection])).toEqual([
      ['R58M12345AB', 'device', 'usb'],
      ['192.168.1.23:37291', 'device', 'wifi'],
      ['adb-28131FDH2003HV-iDJxye._adb-tls-connect._tcp', 'device', 'wifi'],
      ['emulator-5554', 'device', 'emulator'],
      ['ZY22ABCDEF', 'unauthorized', 'usb'],
      ['192.168.1.40:5555', 'offline', 'wifi']
    ]);
    expect(devices[0].model).toBe('SM S918B');
    expect(devices[1].address).toBe('192.168.1.23:37291');
    expect(devices[2].address).toBeUndefined();
    expect(devices[4].name).toBe('ZY22ABCDEF');
  });

  it('handles an empty list and "no permissions"', () => {
    expect(parseAdbDevices('List of devices attached\n\n')).toEqual([]);
    const [d] = parseAdbDevices('List of devices attached\n0123456789ABCDEF  no permissions (user in plugdev group) usb:1-1\n');
    expect(d.state).toBe('no permissions');
  });
});

describe('classifyConnection', () => {
  it('classifies serials', () => {
    expect(classifyConnection('emulator-5556')).toBe('emulator');
    expect(classifyConnection('10.0.0.5:5555')).toBe('wifi');
    expect(classifyConnection('[fe80::1]:5555')).toBe('wifi');
    expect(classifyConnection('adb-X._adb-tls-connect._tcp')).toBe('wifi');
    expect(classifyConnection('R58M12345AB')).toBe('usb');
  });
});

describe('getprop', () => {
  it('parses one value per line, keeping empty ones in place', () => {
    const phone = parseGetprop('samsung\r\nSM-S918B\r\n14\r\n34\r\n\r\n\r\n');
    expect(phone).toEqual({ manufacturer: 'samsung', model: 'SM-S918B', androidVersion: '14', sdk: 34, avd: undefined, marketName: undefined });
    expect(deviceDisplayName({ serial: 'R58', connection: 'usb' }, phone)).toBe('Samsung SM-S918B');

    const pixel = parseGetprop('Google\nPixel 7\n15\n35\n\n\n');
    expect(deviceDisplayName({ serial: 'x', connection: 'wifi' }, pixel)).toBe('Google Pixel 7');
    expect(deviceDisplayName({ serial: 'x', connection: 'usb' }, { manufacturer: 'Xiaomi', model: 'Xiaomi 13' })).toBe('Xiaomi 13');

    const redmi = parseGetprop(['Xiaomi', '23124RN87I', '15', '35', '', '', 'Redmi 13C 5G', ''].join('\n'));
    expect(deviceDisplayName({ serial: '6TX', connection: 'usb' }, redmi)).toBe('Redmi 13C 5G');

    const emu = parseGetprop('Google\nsdk_gphone64_x86_64\n16\n36\nPixel_10a\n\n');
    expect(emu.avd).toBe('Pixel_10a');
    expect(deviceDisplayName({ serial: 'emulator-5554', connection: 'emulator' }, emu)).toBe('Pixel 10a');
  });
});

describe('parseMdnsServices', () => {
  it('finds pairing and connect services', () => {
    const out = [
      'List of discovered mdns services',
      'adb-R58M12345AB-x1y2z3\t_adb-tls-connect._tcp\t192.168.1.23:37291',
      'neemo-ab12cd34\t_adb-tls-pairing._tcp\t192.168.1.23:41567',
      'garbage line'
    ].join('\n');
    expect(parseMdnsServices(out)).toEqual([
      { name: 'adb-R58M12345AB-x1y2z3', kind: 'connect', address: '192.168.1.23:37291' },
      { name: 'neemo-ab12cd34', kind: 'pairing', address: '192.168.1.23:41567' }
    ]);
  });
});

describe('addresses', () => {
  it('normalizes host:port input', () => {
    expect(normalizeAddress(' 192.168.1.23:37291 ')).toBe('192.168.1.23:37291');
    expect(normalizeAddress('192.168.1.23', 5555)).toBe('192.168.1.23:5555');
    expect(normalizeAddress('192.168.1.23')).toBeNull();
    expect(normalizeAddress('[fe80::1]:5555')).toBe('[fe80::1]:5555');
    expect(normalizeAddress('phone.local:40000')).toBe('phone.local:40000');
    expect(normalizeAddress('1.2.3.4:70000')).toBeNull();
    expect(normalizeAddress('1.2.3.4:5555 & calc')).toBeNull();
    expect(normalizeAddress('')).toBeNull();
  });
});

describe('adb pair / connect output', () => {
  it('reads pairing results', () => {
    expect(parsePairResult('Successfully paired to 192.168.1.23:41567 [guid=adb-R58M12345AB-x1y2z3]').success).toBe(true);
    const bad = parsePairResult('Failed: Wrong password or connection was dropped.');
    expect(bad.success).toBe(false);
    expect(bad.message).toMatch(/6-digit code/);
  });

  it('reads connect results (adb exits 0 on failure too)', () => {
    expect(parseConnectResult('connected to 192.168.1.23:37291').success).toBe(true);
    expect(parseConnectResult('already connected to 192.168.1.23:37291').success).toBe(true);
    const refused = parseConnectResult("failed to connect to '192.168.1.23:5555': No connection could be made because the target machine actively refused it. (10061)");
    expect(refused.success).toBe(false);
    expect(refused.message).toMatch(/refused/i);
    expect(parseConnectResult('failed to authenticate to 192.168.1.23:37291').message).toMatch(/pair it first/);
    expect(parseConnectResult('cannot connect to 10.0.0.9:5555: A connection attempt failed (10060)').message).toMatch(/same Wi-Fi/);
  });
});

describe('parseWlanIp', () => {
  it('finds the Wi-Fi address from ip route', () => {
    expect(parseWlanIp('192.168.1.0/24 dev wlan0 proto kernel scope link src 192.168.1.23 \n')).toBe('192.168.1.23');
    expect(parseWlanIp('10.0.0.0/8 dev rmnet0 src 10.12.0.4\n192.168.0.0/24 dev wlan0 proto kernel scope link src 192.168.0.77')).toBe('192.168.0.77');
    expect(parseWlanIp('3: wlan0: <BROADCAST> mtu 1500\n    inet 172.16.4.9/22 brd 172.16.7.255 scope global wlan0')).toBe('172.16.4.9');
    expect(parseWlanIp('')).toBeNull();
  });
});

describe('buildPairingQr', () => {
  it('uses the format Android scans', () => {
    expect(buildPairingQr('neemo-ab12', 'secret')).toBe('WIFI:T:ADB;S:neemo-ab12;P:secret;;');
  });
});

describe('resolveDeviceRunCommand', () => {
  const base = { serial: 'R58M12345AB', port: 8081, packageManager: 'npm' };

  it('uses the project android script when it is react-native run-android', () => {
    const cmd = resolveDeviceRunCommand({
      ...base,
      framework: 'react-native',
      rnCliMajor: 20,
      pkg: { scripts: { android: 'react-native run-android --active-arch-only' }, dependencies: { 'react-native': '0.85.3' } }
    });
    expect(cmd).toEqual({ shell: 'npm run android -- --device R58M12345AB --no-packager --port 8081', needsDevServer: true, source: 'script' });
  });

  it('falls back to npx react-native when the android script is custom', () => {
    const cmd = resolveDeviceRunCommand({
      ...base,
      framework: 'react-native',
      rnCliMajor: 15,
      serial: '192.168.1.23:37291',
      pkg: { scripts: { android: 'node scripts/android-dev.js' }, dependencies: { 'react-native': '0.77.3' } }
    });
    expect(cmd?.shell).toBe('npx react-native run-android --device 192.168.1.23:37291 --no-packager --port 8081');
    expect(cmd?.source).toBe('react-native');
  });

  it('uses --deviceId for CLI versions before 12', () => {
    const cmd = resolveDeviceRunCommand({ ...base, framework: 'react-native', rnCliMajor: 9, pkg: { dependencies: { 'react-native': '0.70.0' } } });
    expect(cmd?.shell).toContain('--deviceId R58M12345AB');
  });

  it('supports Expo, Capacitor and custom commands', () => {
    expect(resolveDeviceRunCommand({ ...base, framework: 'react-native', pkg: { dependencies: { expo: '~52.0.0', 'react-native': '0.76.0' } } })?.shell).toBe(
      'npx expo run:android --device R58M12345AB --no-bundler --port 8081'
    );
    expect(resolveDeviceRunCommand({ ...base, framework: 'ionic', pkg: { dependencies: { '@capacitor/android': '^6.0.0' } } })).toEqual({
      shell: 'npx cap run android --target R58M12345AB',
      needsDevServer: false,
      source: 'capacitor'
    });
    expect(resolveDeviceRunCommand({ ...base, framework: 'ionic', pkg: { dependencies: { '@capacitor/android': '6', '@ionic/cli': '7' } } })?.source).toBe('ionic');
    expect(
      resolveDeviceRunCommand({ ...base, framework: 'react-native', pkg: null, customCommand: 'yarn android:dev --device {device} --port {port}' })?.shell
    ).toBe('yarn android:dev --device R58M12345AB --port 8081');
  });

  it('returns null when the project cannot run on Android', () => {
    expect(resolveDeviceRunCommand({ ...base, framework: 'ionic', pkg: { dependencies: { '@ionic/angular': '8' } } })).toBeNull();
  });
});
