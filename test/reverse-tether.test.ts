import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import tls from 'tls';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { MobileDevice } from '../src/shared/types';
import {
  ReverseTetherProxy,
  isLoopbackAddress,
  parseConnectTarget
} from '../src/main/services/reverse-tether-proxy';
import {
  ReverseTetherService,
  formatShellProxyArg,
  parseAdbTrackDevices,
  parseAndroidProxySetting,
  type ReverseTetherAdbDriver
} from '../src/main/services/reverse-tether-service';
import { StorageService } from '../src/main/services/storage-service';

// ------------------------------------------------------------------ pure-Node self-signed P-256 cert helper for TLS test server

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let v = len;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInt(value: number): Buffer {
  if (value === 0) return derTag(0x02, Buffer.from([0]));
  const bytes: number[] = [];
  let v = value;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v >>= 8;
  }
  if (bytes[0]! & 0x80) bytes.unshift(0);
  return derTag(0x02, Buffer.from(bytes));
}

function derBitString(buf: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0]), buf]));
}

function derOid(bytes: number[]): Buffer {
  return derTag(0x06, Buffer.from(bytes));
}

function createSelfSignedCert(): { key: string; cert: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;

  // ecdsa-with-SHA256 = 1.2.840.10045.4.3.2
  const sigAlg = derSeq(derOid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]));
  // CN=127.0.0.1 (2.5.4.3)
  const name = derSeq(derSet(derSeq(derOid([0x55, 0x04, 0x03]), derTag(0x0c, Buffer.from('127.0.0.1', 'utf8')))));
  const validity = derSeq(
    derTag(0x17, Buffer.from('240101000000Z', 'ascii')),
    derTag(0x17, Buffer.from('490101000000Z', 'ascii'))
  );

  const tbs = derSeq(
    derTag(0xa0, derInt(2)), // v3
    derInt(1),
    sigAlg,
    name,
    validity,
    name,
    spki
  );

  const sig = crypto.sign('sha256', tbs, privateKey);
  const certDer = derSeq(tbs, sigAlg, derBitString(sig));
  const b64 = certDer.toString('base64').replace(/(.{64})/g, '$1\n');
  return {
    key: privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`
  };
}

// ------------------------------------------------------------------ fake ADB driver

function createMockAdbDriver(initialDevices: MobileDevice[]) {
  let devices: MobileDevice[] = initialDevices.map(d => ({ ...d }));
  const proxies = new Map<string, string | null>();
  const reverses = new Map<string, Set<number>>();
  const calls: string[] = [];

  const driver: ReverseTetherAdbDriver = {
    listDevices: async () => devices.map(d => ({ ...d })),
    getHttpProxy: async serial => {
      calls.push(`getHttpProxy:${serial}`);
      if (!devices.some(d => d.serial === serial && d.state === 'device')) {
        throw new Error(`device '${serial}' not found`);
      }
      return proxies.get(serial) ?? null;
    },
    setHttpProxy: async (serial, value) => {
      calls.push(`setHttpProxy:${serial}:${value}`);
      if (!devices.some(d => d.serial === serial && d.state === 'device')) {
        throw new Error(`device '${serial}' not found`);
      }
      proxies.set(serial, value);
    },
    addReverse: async (serial, remotePort, localPort) => {
      calls.push(`addReverse:${serial}:${remotePort}:${localPort}`);
      if (!devices.some(d => d.serial === serial && d.state === 'device')) {
        throw new Error(`device '${serial}' not found`);
      }
      const set = reverses.get(serial) ?? new Set<number>();
      set.add(remotePort);
      reverses.set(serial, set);
    },
    removeReverse: async (serial, remotePort) => {
      calls.push(`removeReverse:${serial}:${remotePort}`);
      reverses.get(serial)?.delete(remotePort);
    }
  };

  return {
    driver,
    calls,
    proxies,
    reverses,
    setDevices: (next: MobileDevice[]) => {
      devices = next.map(d => ({ ...d }));
    },
    getDevices: () => devices
  };
}

describe('ReverseTetherProxy (HTTP + HTTPS CONNECT, 127.0.0.1-only)', () => {
  const serversToClose: Array<{ close: (cb?: () => void) => void }> = [];
  const proxiesToStop: ReverseTetherProxy[] = [];

  afterEach(async () => {
    for (const p of proxiesToStop.splice(0)) {
      await p.stop();
    }
    for (const s of serversToClose.splice(0)) {
      await new Promise<void>(resolve => s.close(() => resolve()));
    }
  });

  it('parses CONNECT targets, loopback addresses, and ADB proxy/track helpers', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('192.168.1.10')).toBe(false);
    expect(isLoopbackAddress('0.0.0.0')).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);

    expect(parseConnectTarget('example.com:443')).toEqual({ host: 'example.com', port: 443 });
    expect(parseConnectTarget('example.com')).toEqual({ host: 'example.com', port: 443 });
    expect(parseConnectTarget('[2001:db8::1]:8443')).toEqual({ host: '2001:db8::1', port: 8443 });
    expect(parseConnectTarget('bad host:443')).toBeNull();
    expect(parseConnectTarget('example.com:99999')).toBeNull();

    expect(parseAndroidProxySetting('null\r\n')).toBeNull();
    expect(parseAndroidProxySetting('')).toBeNull();
    expect(parseAndroidProxySetting('127.0.0.1:8888\n')).toBe('127.0.0.1:8888');
    expect(parseAndroidProxySetting(':0\n')).toBe(':0');
    expect(formatShellProxyArg(':0')).toBe(':0');
    expect(formatShellProxyArg('127.0.0.1:8888')).toBe('127.0.0.1:8888');

    expect(
      parseAdbTrackDevices('6TXKWGCMF66XHUN7\tdevice\n192.168.1.5:5555\tdevice\nemulator-5554\toffline\n').map(d => [
        d.serial,
        d.state,
        d.connection
      ])
    ).toEqual([
      ['6TXKWGCMF66XHUN7', 'device', 'usb'],
      ['192.168.1.5:5555', 'device', 'wifi'],
      ['emulator-5554', 'offline', 'emulator']
    ]);
  });

  it('tunnels plain-HTTP WebSocket upgrades (e.g. the app → ws://localhost:8081 Metro link)', async () => {
    const target = http.createServer();
    const targetSockets: net.Socket[] = [];
    target.on('upgrade', (req, socket: net.Socket) => {
      targetSockets.push(socket);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Path: ${req.url}\r\n\r\n`);
      socket.on('data', d => socket.write(`echo:${d}`));
    });
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
    serversToClose.push(target);
    const port = (target.address() as net.AddressInfo).port;

    const proxy = new ReverseTetherProxy();
    proxiesToStop.push(proxy);
    const addr = await proxy.start(0);

    const sock = net.connect(addr.port, '127.0.0.1');
    let received = '';
    const got = (needle: string) =>
      new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timeout waiting for ${needle}: ${received}`)), 3000);
        const check = () => received.includes(needle) && (clearTimeout(t), resolve());
        sock.on('data', d => ((received += d.toString()), check()));
        check();
      });
    sock.write(
      `GET http://127.0.0.1:${port}/message?role=android HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nProxy-Connection: keep-alive\r\n\r\n`
    );
    await got('101 Switching Protocols');
    expect(received).toContain('X-Path: /message?role=android');
    sock.write('ping');
    await got('echo:ping');
    sock.destroy();
    targetSockets.forEach(s => s.destroy());
  });

  it('forwards HTTP (including 204) and HTTPS CONNECT tunnels while refusing non-loopback connections', async () => {
    // 1. Real upstream HTTP server
    const httpTarget = http.createServer((req, res) => {
      if (req.url === '/generate_204') {
        res.writeHead(204);
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(`echo:${req.method}:${req.url}:${Buffer.concat(chunks).toString('utf8')}`);
      });
    });
    await new Promise<void>(resolve => httpTarget.listen(0, '127.0.0.1', resolve));
    serversToClose.push(httpTarget);
    const httpPort = (httpTarget.address() as net.AddressInfo).port;

    // 2. Real upstream HTTPS server
    const { key, cert } = createSelfSignedCert();
    const httpsTarget = https.createServer({ key, cert }, (req, res) => {
      if (req.url === '/generate_204') {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
    await new Promise<void>(resolve => httpsTarget.listen(0, '127.0.0.1', resolve));
    serversToClose.push(httpsTarget);
    const httpsPort = (httpsTarget.address() as net.AddressInfo).port;

    // 3. Start ReverseTetherProxy on 127.0.0.1 (ephemeral free port for test isolation)
    const proxy = new ReverseTetherProxy();
    proxiesToStop.push(proxy);
    const addr = await proxy.start(0);
    expect(addr.host).toBe('127.0.0.1');
    expect(addr.port).toBeGreaterThan(0);

    // 4. Confirm HTTP /generate_204 returns 204 through proxy
    const http204 = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: addr.port,
          method: 'GET',
          path: `http://127.0.0.1:${httpPort}/generate_204`
        },
        res => {
          let body = '';
          res.on('data', d => (body += d));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(http204).toEqual({ status: 204, body: '' });

    // Confirm HTTP POST payload & response forwarding
    const httpEcho = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: addr.port,
          method: 'POST',
          path: `http://127.0.0.1:${httpPort}/submit?a=1`,
          headers: { 'Content-Type': 'text/plain', 'Content-Length': '5' }
        },
        res => {
          let body = '';
          res.on('data', d => (body += d));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        }
      );
      req.on('error', reject);
      req.end('hello');
    });
    expect(httpEcho).toEqual({ status: 200, body: 'echo:POST:/submit?a=1:hello' });

    // Confirm bad URL returns 400 and dead upstream returns 502
    const badReqStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: addr.port, method: 'GET', path: '/relative-only' }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.on('error', reject);
      req.end();
    });
    expect(badReqStatus).toBe(400);

    const closedPort = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.listen(0, '127.0.0.1', () => {
        const p = (srv.address() as net.AddressInfo).port;
        srv.close(err => (err ? reject(err) : resolve(p)));
      });
    });
    const badGwStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: addr.port, method: 'GET', path: `http://127.0.0.1:${closedPort}/` },
        res => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(badGwStatus).toBe(502);

    // 5. Confirm HTTPS CONNECT tunnel succeeds and returns 204 + 200 JSON
    const httpsRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const connectReq = http.request({
        host: '127.0.0.1',
        port: addr.port,
        method: 'CONNECT',
        path: `127.0.0.1:${httpsPort}`
      });
      connectReq.on('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          reject(new Error(`Unexpected CONNECT status: ${res.statusCode}`));
          return;
        }
        const tlsSock = tls.connect({ socket, rejectUnauthorized: false }, () => {
          const innerReq = https.request(
            {
              createConnection: () => tlsSock,
              hostname: '127.0.0.1',
              port: httpsPort,
              path: '/generate_204',
              method: 'GET'
            },
            innerRes => {
              let body = '';
              innerRes.on('data', d => (body += d));
              innerRes.on('end', () => resolve({ status: innerRes.statusCode ?? 0, body }));
            }
          );
          innerReq.on('error', reject);
          innerReq.end();
        });
        tlsSock.on('error', reject);
      });
      connectReq.on('error', reject);
      connectReq.end();
    });
    expect(httpsRes).toEqual({ status: 204, body: '' });

    // Confirm stats recorded connections and bytes
    const stats = proxy.getStats();
    expect(stats.totalConnections).toBeGreaterThanOrEqual(4);
    expect(stats.bytesUp).toBeGreaterThan(0);
    expect(stats.bytesDown).toBeGreaterThan(0);

    // Confirm auto-port fallback defaults to 8888 when free or skips cleanly when 8888 is busy
    const blocker = net.createServer();
    let blockerListening = false;
    await new Promise<void>(resolve => {
      blocker.once('error', () => resolve());
      blocker.listen(8888, '127.0.0.1', () => {
        blockerListening = true;
        resolve();
      });
    });
    const autoProxy = new ReverseTetherProxy();
    proxiesToStop.push(autoProxy);
    const autoAddr = await autoProxy.start();
    expect(autoAddr.host).toBe('127.0.0.1');
    if (blockerListening) {
      expect(autoAddr.port).toBeGreaterThan(8888);
      await new Promise<void>(resolve => blocker.close(() => resolve()));
    } else {
      expect(autoAddr.port).toBeGreaterThanOrEqual(8888);
    }

    // 6. Confirm non-loopback refusal:
    // (a) Socket guard rejects any non-loopback remoteAddress immediately
    let destroyed = false;
    const fakeRemoteSocket = {
      remoteAddress: '192.168.1.55',
      destroy: () => {
        destroyed = true;
      },
      once: () => fakeRemoteSocket
    } as unknown as net.Socket;
    expect(proxy.handleIncomingConnection(fakeRemoteSocket)).toBe(false);
    expect(destroyed).toBe(true);

    // (b) Network interface check: connecting via any non-loopback local IPv4 address fails with ECONNREFUSED
    const nonLoopbackIps: string[] = [];
    for (const ifaces of Object.values(os.networkInterfaces())) {
      for (const info of ifaces || []) {
        if (info.family === 'IPv4' && !info.internal && info.address !== '127.0.0.1') {
          nonLoopbackIps.push(info.address);
        }
      }
    }
    for (const ip of nonLoopbackIps.slice(0, 2)) {
      const errCode = await new Promise<string>(resolve => {
        const s = net.connect({ host: ip, port: addr.port });
        s.setTimeout(350);
        s.once('connect', () => {
          s.destroy();
          resolve('CONNECTED_UNEXPECTEDLY');
        });
        s.once('error', (err: any) => resolve(err.code || err.message));
        s.once('timeout', () => {
          s.destroy();
          resolve('TIMEOUT');
        });
      });
      expect(errCode).not.toBe('CONNECTED_UNEXPECTEDLY');
    }
  });
});

describe('ReverseTetherService (safety, multi-device, disconnect/reconnect & crash recovery)', () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neemo-reverse-tether-test-'));
    StorageService.initialize(tempDir);
  });

  afterEach(async () => {
    await ReverseTetherService.resetForTest();
  });

  afterAll(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('refuses wifi/emulator devices, saves & restores custom/null http_proxy, and shares one proxy across USB devices', async () => {
    const usbA: MobileDevice = { serial: 'USB-A', state: 'device', connection: 'usb', name: 'Redmi 13C 5G' };
    const usbB: MobileDevice = { serial: 'USB-B', state: 'device', connection: 'usb', name: 'Pixel 8' };
    const wifiDev: MobileDevice = { serial: '192.168.1.23:5555', state: 'device', connection: 'wifi', name: 'Pixel WiFi' };
    const emuDev: MobileDevice = { serial: 'emulator-5554', state: 'device', connection: 'emulator', name: 'Pixel 10a' };

    const mock = createMockAdbDriver([usbA, usbB, wifiDev, emuDev]);
    mock.proxies.set('USB-A', null);
    mock.proxies.set('USB-B', '10.20.30.40:3128');

    await ReverseTetherService.initialize({ adbDriver: mock.driver, enableTracker: false });

    await expect(ReverseTetherService.start(wifiDev.serial)).rejects.toThrow(/USB-connected/i);
    await expect(ReverseTetherService.start(emuDev.serial)).rejects.toThrow(/USB-connected/i);

    // Start USB-A on an explicit free ephemeral port (avoid 8888 conflict on developer machines)
    const startA = await ReverseTetherService.start('USB-A', 18888);
    expect(startA).toEqual({ deviceId: 'USB-A', port: 18888, previousProxy: null });
    expect(mock.proxies.get('USB-A')).toBe('127.0.0.1:18888');
    expect(mock.reverses.get('USB-A')?.has(18888)).toBe(true);
    expect(ReverseTetherService.isProxyRunning()).toBe(true);

    // Start USB-B (omitting port -> reuses same running proxy!)
    const startB = await ReverseTetherService.start('USB-B');
    expect(startB).toEqual({ deviceId: 'USB-B', port: 18888, previousProxy: '10.20.30.40:3128' });
    expect(mock.proxies.get('USB-B')).toBe('127.0.0.1:18888');
    expect(mock.reverses.get('USB-B')?.has(18888)).toBe(true);

    const status = await ReverseTetherService.getStatus('USB-B');
    expect(status.running).toBe(true);
    expect(status.port).toBe(18888);
    expect(status.activeDevices).toHaveLength(2);
    expect(status.active).toBe(true);
    expect(status.currentProxy).toBe('127.0.0.1:18888');
    expect(status.previousProxy).toBe('10.20.30.40:3128');

    // Stop USB-A -> restores :0, proxy keeps running for USB-B
    const stopA = await ReverseTetherService.stop('USB-A');
    expect(stopA).toMatchObject({ success: true, deviceId: 'USB-A', stopped: true, restoredProxy: ':0', proxyStopped: false });
    expect(mock.proxies.get('USB-A')).toBe(':0');
    expect(mock.reverses.get('USB-A')?.has(18888)).toBe(false);
    expect(ReverseTetherService.isProxyRunning()).toBe(true);

    // Stop USB-B -> restores custom proxy and shuts down proxy
    const stopB = await ReverseTetherService.stop('USB-B');
    expect(stopB).toMatchObject({
      success: true,
      deviceId: 'USB-B',
      stopped: true,
      restoredProxy: '10.20.30.40:3128',
      proxyStopped: true
    });
    expect(mock.proxies.get('USB-B')).toBe('10.20.30.40:3128');
    expect(ReverseTetherService.isProxyRunning()).toBe(false);
    expect(StorageService.getReverseTetherSessions()).toEqual([]);
  });

  it('restores previous http_proxy the moment a device unplugged mid-session reconnects', async () => {
    const usbA: MobileDevice = { serial: 'USB-RECONNECT', state: 'device', connection: 'usb', name: 'Redmi 13C 5G' };
    const mock = createMockAdbDriver([usbA]);
    mock.proxies.set('USB-RECONNECT', '192.168.50.2:8080');

    await ReverseTetherService.initialize({ adbDriver: mock.driver, enableTracker: false });
    await ReverseTetherService.start('USB-RECONNECT', 18889);
    expect(mock.proxies.get('USB-RECONNECT')).toBe('127.0.0.1:18889');

    // Unplug mid-session
    mock.setDevices([]);
    await ReverseTetherService.reconcileDevices([]);
    expect(ReverseTetherService.isProxyRunning()).toBe(false);
    expect(StorageService.getReverseTetherSessions()).toHaveLength(1);
    expect(mock.proxies.get('USB-RECONNECT')).toBe('127.0.0.1:18889');

    // Replug -> previous proxy is restored immediately
    mock.setDevices([usbA]);
    await ReverseTetherService.reconcileDevices([usbA]);
    expect(mock.proxies.get('USB-RECONNECT')).toBe('192.168.50.2:8080');
    expect(mock.reverses.get('USB-RECONNECT')?.has(18889)).toBe(false);
    expect(StorageService.getReverseTetherSessions()).toEqual([]);
  });

  it('cleans up immediately when proxy crashes while running', async () => {
    const usbA: MobileDevice = { serial: 'USB-CRASH-LIVE', state: 'device', connection: 'usb', name: 'Redmi 13C 5G' };
    const mock = createMockAdbDriver([usbA]);
    mock.proxies.set('USB-CRASH-LIVE', null);

    await ReverseTetherService.initialize({ adbDriver: mock.driver, enableTracker: false });
    await ReverseTetherService.start('USB-CRASH-LIVE', 18890);
    expect(mock.proxies.get('USB-CRASH-LIVE')).toBe('127.0.0.1:18890');

    ReverseTetherService.simulateProxyCrashForTest(new Error('boom'));
    await new Promise(r => setTimeout(r, 80));

    expect(ReverseTetherService.isProxyRunning()).toBe(false);
    expect(mock.proxies.get('USB-CRASH-LIVE')).toBe(':0');
    expect(StorageService.getReverseTetherSessions()).toEqual([]);
    expect(ReverseTetherService.getSnapshotSync().lastError).toContain('boom');
  });

  it('recovers after proxy kill + Neemo restart: restores device http_proxy back to previous value', async () => {
    const usbA: MobileDevice = { serial: 'USB-RESTART', state: 'device', connection: 'usb', name: 'Redmi 13C 5G' };
    const mock = createMockAdbDriver([usbA]);
    mock.proxies.set('USB-RESTART', '172.16.0.10:8888');

    // 1. Start tethering
    await ReverseTetherService.initialize({ adbDriver: mock.driver, enableTracker: false });
    await ReverseTetherService.start('USB-RESTART', 18891);
    expect(mock.proxies.get('USB-RESTART')).toBe('127.0.0.1:18891');
    expect(StorageService.getReverseTetherSessions()).toHaveLength(1);

    // 2. Kill the proxy / simulate hard process crash (in-memory state gone, disk state preserved)
    await ReverseTetherService.resetForTest({ preservePersisted: true });
    expect(ReverseTetherService.isProxyRunning()).toBe(false);
    expect(mock.proxies.get('USB-RESTART')).toBe('127.0.0.1:18891');

    // 3. Restart Neemo (re-initialize StorageService from disk + ReverseTetherService)
    StorageService.initialize(tempDir);
    await ReverseTetherService.initialize({ adbDriver: mock.driver, enableTracker: false });

    // 4. Confirm device http_proxy is restored back to previous value and reverse removed
    expect(mock.proxies.get('USB-RESTART')).toBe('172.16.0.10:8888');
    expect(mock.reverses.get('USB-RESTART')?.has(18891)).toBe(false);
    expect(StorageService.getReverseTetherSessions()).toEqual([]);
  });

  it('cleans up cleanly on normal Neemo shutdown (stopAll)', async () => {
    const usbA: MobileDevice = { serial: 'USB-SHUTDOWN', state: 'device', connection: 'usb', name: 'Redmi 13C 5G' };
    const mock = createMockAdbDriver([usbA]);
    mock.proxies.set('USB-SHUTDOWN', null);

    await ReverseTetherService.initialize({ adbDriver: mock.driver, enableTracker: false });
    await ReverseTetherService.start('USB-SHUTDOWN', 18892);
    expect(mock.proxies.get('USB-SHUTDOWN')).toBe('127.0.0.1:18892');

    await ReverseTetherService.stopAll();
    expect(ReverseTetherService.isProxyRunning()).toBe(false);
    expect(mock.proxies.get('USB-SHUTDOWN')).toBe(':0');
    expect(StorageService.getReverseTetherSessions()).toEqual([]);
  });
});
