/**
 * Talking to a React Native dev server (Metro) the way its own terminal keys do:
 *  r = broadcast "reload", d = broadcast "devMenu" (both over Metro's /message socket),
 *  j = POST /json/list then POST /open-debugger?target=… (opens React Native DevTools).
 * No Electron imports; the pure parts are unit-tested (test/metro-tools.test.ts).
 */
import crypto from 'crypto';
import http from 'http';

export interface MetroTarget {
  id: string;
  title: string;
  description?: string;
  appId?: string;
  deviceName?: string;
}

/** One masked WebSocket text frame (clients must mask what they send). */
export function encodeWsTextFrame(text: string, mask: Buffer = crypto.randomBytes(4)): Buffer {
  const payload = Buffer.from(text, 'utf-8');
  const len = payload.length;
  const header = len < 126 ? Buffer.from([0x81, 0x80 | len]) : Buffer.from([0x81, 0x80 | 126, (len >> 8) & 0xff, len & 0xff]);
  if (len > 0xffff) throw new Error('Message too long');
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

/** Close frame (masked, no payload). */
const CLOSE_FRAME = Buffer.from([0x88, 0x80, 0, 0, 0, 0]);

/**
 * Pick the debug target to open: the one on the device the app was last run on
 * (matched by model in its title / device name), else the newest one.
 */
export function pickDebugTarget(targets: MetroTarget[], deviceHint?: string): MetroTarget | null {
  if (!targets.length) return null;
  const hint = (deviceHint || '').trim().toLowerCase();
  if (hint) {
    const match = targets.filter(t => `${t.title} ${t.deviceName || ''}`.toLowerCase().includes(hint));
    if (match.length) return match[match.length - 1];
  }
  return targets[targets.length - 1];
}

/** Send a broadcast (e.g. "reload", "devMenu") to every app connected to Metro. */
export function metroBroadcast(port: number, method: string, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: 'localhost',
      port,
      path: '/message',
      timeout: timeoutMs,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64')
      }
    });
    req.on('upgrade', (_res, socket) => {
      socket.on('error', () => undefined);
      socket.write(encodeWsTextFrame(JSON.stringify({ version: 2, method })), () => {
        socket.write(CLOSE_FRAME, () => {
          socket.end();
          resolve();
        });
      });
    });
    req.on('response', res => {
      res.resume();
      reject(new Error(`Metro answered ${res.statusCode} instead of opening its message socket`));
    });
    req.on('timeout', () => req.destroy(new Error('Metro did not answer')));
    req.on('error', reject);
    req.end();
  });
}

function request(port: number, method: 'GET' | 'POST', path: string, timeoutMs = 5000): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: 'localhost', port, path, method, timeout: timeoutMs }, res => {
      let body = '';
      res.setEncoding('utf-8');
      res.on('data', c => (body += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body }));
    });
    req.on('timeout', () => req.destroy(new Error('Metro did not answer')));
    req.on('error', reject);
    req.end();
  });
}

/** Apps Metro can debug, or null when this Metro has no inspector (older React Native). */
export async function listMetroTargets(port: number): Promise<MetroTarget[] | null> {
  const res = await request(port, 'POST', '/json/list');
  if (res.status !== 200) return null;
  try {
    const list = JSON.parse(res.body);
    return Array.isArray(list) ? list.filter(t => t && typeof t.id === 'string') : null;
  } catch {
    return null;
  }
}

export async function openMetroDebugger(port: number, targetId: string): Promise<void> {
  const res = await request(port, 'POST', `/open-debugger?target=${encodeURIComponent(targetId)}`, 15_000);
  if (res.status < 200 || res.status >= 300) throw new Error(res.body.trim() || `Metro answered ${res.status}`);
}

export async function metroHttpReload(port: number): Promise<boolean> {
  const res = await request(port, 'GET', '/reload');
  return res.status === 200;
}
