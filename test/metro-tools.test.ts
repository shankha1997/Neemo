import { describe, it, expect, afterEach } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';
import { encodeWsTextFrame, listMetroTargets, metroBroadcast, openMetroDebugger, pickDebugTarget } from '../src/main/services/metro-tools';

/** Decode one masked client text frame (what a server receives). */
function decodeFrame(buf: Buffer): { opcode: number; text: string } {
  const opcode = buf[0] & 0x0f;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    len = buf.readUInt16BE(2);
    offset = 4;
  }
  const mask = buf.subarray(offset, offset + 4);
  const data = Buffer.from(buf.subarray(offset + 4, offset + 4 + len));
  for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
  return { opcode, text: data.toString('utf-8') };
}

describe('encodeWsTextFrame', () => {
  it('masks short and medium payloads', () => {
    const short = encodeWsTextFrame('{"version":2,"method":"reload"}', Buffer.from([1, 2, 3, 4]));
    expect(short[0]).toBe(0x81);
    expect(short[1] & 0x80).toBe(0x80);
    expect(decodeFrame(short)).toEqual({ opcode: 1, text: '{"version":2,"method":"reload"}' });

    const long = 'x'.repeat(300);
    expect(decodeFrame(encodeWsTextFrame(long))).toEqual({ opcode: 1, text: long });
  });
});

describe('pickDebugTarget', () => {
  const targets = [
    { id: 'a-1', title: 'com.app (Pixel 7)', deviceName: 'Pixel 7 - 14 - API 34' },
    { id: 'b-1', title: 'com.app (Xiaomi 23124RN87I)', deviceName: '23124RN87I - 15 - API 35' },
    { id: 'c-1', title: 'com.app (sdk_gphone64)', deviceName: 'sdk_gphone64 - 16 - API 36' }
  ];
  it('prefers the device the app was last run on, else the newest', () => {
    expect(pickDebugTarget(targets, '23124RN87I')?.id).toBe('b-1');
    expect(pickDebugTarget(targets, 'Nothing like it')?.id).toBe('c-1');
    expect(pickDebugTarget(targets)?.id).toBe('c-1');
    expect(pickDebugTarget([])).toBeNull();
  });
});

describe('talking to Metro', () => {
  let server: http.Server | null = null;
  const sockets = new Set<import('net').Socket>();
  afterEach(() => {
    for (const s of sockets) s.destroy();
    sockets.clear();
    return new Promise<void>(r => (server ? server.close(() => r()) : r()));
  });

  function fakeMetro(onMessage: (text: string) => void, targets: unknown[] = []): Promise<number> {
    server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/json/list') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(targets));
      } else if (req.method === 'POST' && req.url?.startsWith('/open-debugger?target=')) {
        res.end();
      } else {
        res.statusCode = 404;
        res.end('not found');
      }
    });
    server.on('upgrade', (req, socket) => {
      if (req.url !== '/message') return socket.destroy();
      sockets.add(socket as import('net').Socket);
      socket.on('end', () => socket.end());
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: x\r\n\r\n');
      let buf = Buffer.alloc(0);
      socket.on('data', d => {
        buf = Buffer.concat([buf, d]);
        const frame = decodeFrame(buf);
        if (frame.opcode === 1) onMessage(frame.text);
      });
    });
    return new Promise(r => server!.listen(0, 'localhost', () => r((server!.address() as AddressInfo).port)));
  }

  it('broadcasts a method over the message socket', async () => {
    const got: string[] = [];
    const port = await fakeMetro(t => got.push(t));
    await metroBroadcast(port, 'devMenu');
    await new Promise(r => setTimeout(r, 50));
    expect(got.map(t => JSON.parse(t))).toEqual([{ version: 2, method: 'devMenu' }]);
  });

  it('lists targets and opens the debugger', async () => {
    const port = await fakeMetro(() => undefined, [{ id: 't-1', title: 'com.app (Pixel)' }, { bogus: true }]);
    expect(await listMetroTargets(port)).toEqual([{ id: 't-1', title: 'com.app (Pixel)' }]);
    await expect(openMetroDebugger(port, 't-1')).resolves.toBeUndefined();
  });

  it('fails clearly when nothing listens', async () => {
    const port = await fakeMetro(() => undefined);
    await new Promise<void>(r => server!.close(() => r()));
    server = null;
    await expect(metroBroadcast(port, 'reload', 1000)).rejects.toBeTruthy();
  });
});
