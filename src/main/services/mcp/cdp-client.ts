import crypto from 'crypto';
import http from 'http';
import net from 'net';
import { ProtocolError } from '../../../shared/mirror-types';

export interface CdpJsonTarget {
  readonly id: string;
  readonly type?: string;
  readonly title?: string;
  readonly url?: string;
  readonly description?: string;
  readonly webSocketDebuggerUrl?: string;
  readonly devtoolsFrontendUrl?: string;
}

export interface CdpClientConnection {
  send<T = any>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  onEvent(listener: (method: string, params: any) => void): () => void;
  onClose(listener: (reason: string) => void): () => void;
  isOpen(): boolean;
  close(): void;
}

interface PendingRequest {
  readonly method: string;
  readonly resolve: (value: any) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Encodes one masked RFC 6455 WebSocket frame (supports 7-bit, 16-bit, and 64-bit lengths).
 */
export function encodeWsFrame(opcode: number, payload: Buffer, mask: Buffer = crypto.randomBytes(4)): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x80 | (opcode & 0x0f), 0x80 | len]);
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i]! ^ mask[i % 4]!;
  }
  return Buffer.concat([header, mask, masked]);
}

/**
 * Builds the `ws://127.0.0.1:<localPort>/devtools/...` WebSocket URL for a target,
 * rewriting localhost/missing ports returned by Android WebView `/json`.
 */
export function normalizeLocalWsUrl(rawWsUrl: string | undefined, localPort: number, targetId: string): string {
  if (!rawWsUrl) {
    return `ws://127.0.0.1:${localPort}/devtools/page/${encodeURIComponent(targetId)}`;
  }
  try {
    const parsed = new URL(rawWsUrl);
    parsed.protocol = 'ws:';
    parsed.hostname = '127.0.0.1';
    parsed.port = String(localPort);
    return parsed.toString();
  } catch {
    const suffix = rawWsUrl.startsWith('/') ? rawWsUrl : `/${rawWsUrl}`;
    return `ws://127.0.0.1:${localPort}${suffix}`;
  }
}

/**
 * Performs an HTTP GET against a loopback CDP endpoint (e.g., `/json`).
 */
export function httpGetJson<T = unknown>(url: string, timeoutMs = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, res => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          reject(new ProtocolError(`HTTP ${res.statusCode ?? 0} from ${url}: ${body.slice(0, 200)}`));
          return;
        }
        try {
          resolve(JSON.parse(body) as T);
        } catch (err) {
          reject(new ProtocolError(`Invalid JSON from ${url}`, undefined, err));
        }
      });
    });
    req.on('timeout', () => req.destroy(new ProtocolError(`Timed out requesting ${url}`)));
    req.on('error', err => reject(new ProtocolError(`HTTP request error for ${url}: ${err.message}`, undefined, err)));
  });
}

/**
 * Pure Node RFC 6455 WebSocket + Chrome DevTools Protocol JSON-RPC 2.0 client.
 * Handles fragmented WebSocket frames, 16/64-bit payload lengths, ping/pong,
 * and independent per-request timeouts without external WebSocket dependencies.
 */
export class CdpWebSocketClient implements CdpClientConnection {
  private nextId = 1;
  private closed = false;
  private rxBuffer: Buffer = Buffer.alloc(0);
  private fragOpcode: number | null = null;
  private fragChunks: Buffer[] = [];
  private readonly pending = new Map<number, PendingRequest>();
  private readonly eventListeners = new Set<(method: string, params: any) => void>();
  private readonly closeListeners = new Set<(reason: string) => void>();

  private constructor(private readonly socket: net.Socket) {
    socket.setNoDelay(true);
    socket.on('data', chunk => this.onData(chunk));
    socket.on('error', err => this.handleDisconnect(`WebSocket error: ${err.message}`));
    socket.on('close', () => this.handleDisconnect('WebSocket closed'));
    socket.on('end', () => this.handleDisconnect('WebSocket ended'));
  }

  public static connect(wsUrl: string, connectTimeoutMs = 5000): Promise<CdpWebSocketClient> {
    return new Promise((resolve, reject) => {
      let parsed: URL;
      try {
        parsed = new URL(wsUrl);
      } catch (err) {
        reject(new ProtocolError(`Invalid CDP WebSocket URL "${wsUrl}"`, undefined, err));
        return;
      }

      const host = parsed.hostname === 'localhost' ? '127.0.0.1' : parsed.hostname;
      const port = parsed.port ? Number.parseInt(parsed.port, 10) : 80;
      const wsPath = `${parsed.pathname}${parsed.search}` || '/';
      const wsKey = crypto.randomBytes(16).toString('base64');

      let settled = false;
      const req = http.request({
        host,
        port,
        path: wsPath,
        timeout: connectTimeoutMs,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': wsKey
        }
      });

      req.on('upgrade', (_res, socket, head) => {
        if (settled) {
          socket.destroy();
          return;
        }
        settled = true;
        const client = new CdpWebSocketClient(socket);
        if (head && head.length > 0) {
          client.onData(head);
        }
        resolve(client);
      });

      req.on('response', res => {
        res.resume();
        if (!settled) {
          settled = true;
          reject(new ProtocolError(`CDP WebSocket upgrade failed with HTTP ${res.statusCode} for ${wsUrl}`));
        }
      });

      req.on('timeout', () => {
        req.destroy(new ProtocolError(`Timed out connecting to CDP WebSocket ${wsUrl}`));
      });

      req.on('error', err => {
        if (!settled) {
          settled = true;
          reject(new ProtocolError(`CDP WebSocket connection error: ${err.message}`, { wsUrl }, err));
        }
      });

      req.end();
    });
  }

  public isOpen(): boolean {
    return !this.closed && !this.socket.destroyed;
  }

  public onEvent(listener: (method: string, params: any) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  public onClose(listener: (reason: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  public send<T = any>(method: string, params?: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
    if (!this.isOpen()) {
      return Promise.reject(new ProtocolError(`Cannot send CDP command "${method}": socket is closed.`));
    }

    const id = this.nextId++;
    const payload = JSON.stringify(params !== undefined ? { id, method, params } : { id, method });
    const frame = encodeWsFrame(0x1, Buffer.from(payload, 'utf8'));

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ProtocolError(`CDP command "${method}" timed out after ${timeoutMs}ms.`, { method, timeoutMs }));
      }, timeoutMs);

      this.pending.set(id, { method, resolve, reject, timer });

      this.socket.write(frame, err => {
        if (err) {
          const entry = this.pending.get(id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(id);
            reject(new ProtocolError(`Failed to write CDP command "${method}": ${err.message}`, { method }, err));
          }
        }
      });
    });
  }

  public close(): void {
    if (this.closed) return;
    try {
      if (!this.socket.destroyed) {
        this.socket.write(encodeWsFrame(0x8, Buffer.alloc(0)), () => {
          this.socket.destroy();
        });
      }
    } catch {
      this.socket.destroy();
    }
    this.handleDisconnect('Closed by client');
  }

  private handleDisconnect(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new ProtocolError(`CDP connection closed during "${entry.method}": ${reason}`));
      this.pending.delete(id);
    }
    for (const listener of this.closeListeners) {
      try {
        listener(reason);
      } catch {
        /* ignore listener errors */
      }
    }
  }

  private onData(chunk: Buffer): void {
    this.rxBuffer = this.rxBuffer.length === 0 ? chunk : Buffer.concat([this.rxBuffer, chunk]);
    while (this.rxBuffer.length >= 2) {
      const b0 = this.rxBuffer[0]!;
      const b1 = this.rxBuffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;

      if (length === 126) {
        if (this.rxBuffer.length < 4) return;
        length = this.rxBuffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.rxBuffer.length < 10) return;
        const bigLen = this.rxBuffer.readBigUInt64BE(2);
        if (bigLen > BigInt(Number.MAX_SAFE_INTEGER)) {
          this.handleDisconnect('WebSocket frame too large');
          return;
        }
        length = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this.rxBuffer.length < offset + maskLen + length) return;

      let payload = this.rxBuffer.subarray(offset + maskLen, offset + maskLen + length);
      if (masked) {
        const maskKey = this.rxBuffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(length);
        for (let i = 0; i < length; i++) {
          unmasked[i] = payload[i]! ^ maskKey[i % 4]!;
        }
        payload = unmasked;
      }
      this.rxBuffer = this.rxBuffer.subarray(offset + maskLen + length);
      this.handleFrame(fin, opcode, payload);
    }
  }

  private handleFrame(fin: boolean, opcode: number, payload: Buffer): void {
    // Control frames (ping/pong/close) may arrive mid-fragmented message
    if (opcode === 0x8) {
      this.handleDisconnect('Peer sent close frame');
      return;
    }
    if (opcode === 0x9) {
      if (!this.closed && !this.socket.destroyed) {
        this.socket.write(encodeWsFrame(0xA, payload));
      }
      return;
    }
    if (opcode === 0xA) {
      return;
    }

    if (opcode === 0x0) {
      if (this.fragOpcode === null) return;
      this.fragChunks.push(payload);
      if (!fin) return;
      const full = Buffer.concat(this.fragChunks);
      const completeOpcode = this.fragOpcode;
      this.fragOpcode = null;
      this.fragChunks = [];
      if (completeOpcode === 0x1) this.handleTextMessage(full.toString('utf8'));
      return;
    }

    if (!fin) {
      this.fragOpcode = opcode;
      this.fragChunks = [payload];
      return;
    }

    if (opcode === 0x1) {
      this.handleTextMessage(payload.toString('utf8'));
    }
  }

  private handleTextMessage(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (typeof msg?.id === 'number') {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(msg.id);
      if (msg.error) {
        const errMsg = msg.error.message || JSON.stringify(msg.error);
        pending.reject(new ProtocolError(`CDP "${pending.method}" error: ${errMsg}`, { method: pending.method, cdpError: msg.error }));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (typeof msg?.method === 'string') {
      for (const listener of this.eventListeners) {
        try {
          listener(msg.method, msg.params);
        } catch {
          /* ignore listener errors */
        }
      }
    }
  }
}

