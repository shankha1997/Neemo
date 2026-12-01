import net from 'net';
import { ProtocolError } from '../../../shared/mirror-types';

export interface AdbClientOptions {
  readonly host?: string;
  readonly port?: number;
  readonly connectTimeoutMs?: number;
}

export interface AdbSocketConnection {
  readonly socket: net.Socket;
  readExactly(length: number): Promise<Buffer>;
  readAll(): Promise<Buffer>;
  write(data: Buffer | Uint8Array | string): Promise<void>;
  close(): void;
}

const SYNC_ID_STAT = 'STAT';
const SYNC_ID_SEND = 'SEND';
const SYNC_ID_DATA = 'DATA';
const SYNC_ID_DONE = 'DONE';
const SYNC_ID_RECV = 'RECV';
const SYNC_ID_OKAY = 'OKAY';
const SYNC_ID_FAIL = 'FAIL';
const SYNC_ID_QUIT = 'QUIT';

/**
 * Self-built ADB Smart-Socket wire-protocol client over `net` (default 127.0.0.1:5037).
 * Implements length-prefixed ADB host/transport commands, binary shell/exec streams,
 * and the binary ADB SYNC protocol (`STAT`/`SEND`/`DATA`/`DONE`/`RECV`).
 */
export class AdbSocketClient {
  public readonly host: string;
  public readonly port: number;
  private readonly connectTimeoutMs: number;

  constructor(options: AdbClientOptions = {}) {
    this.host = options.host ?? '127.0.0.1';
    const envPort = Number.parseInt(process.env.ANDROID_ADB_SERVER_PORT || '', 10);
    this.port = options.port ?? (Number.isFinite(envPort) && envPort > 0 ? envPort : 5037);
    this.connectTimeoutMs = options.connectTimeoutMs ?? 5000;
  }

  public static encodeCommand(command: string): Buffer {
    const payload = Buffer.from(command, 'utf8');
    const header = payload.length.toString(16).padStart(4, '0');
    return Buffer.concat([Buffer.from(header, 'ascii'), payload]);
  }

  public async connect(): Promise<AdbSocketConnection> {
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.createConnection({ host: this.host, port: this.port });
      const timer = setTimeout(() => {
        s.destroy(new Error(`Timed out connecting to ADB server at ${this.host}:${this.port}`));
      }, this.connectTimeoutMs);

      s.once('connect', () => {
        clearTimeout(timer);
        s.setNoDelay(true);
        resolve(s);
      });
      s.once('error', err => {
        clearTimeout(timer);
        reject(new ProtocolError(`ADB connection error: ${err.message}`, { host: this.host, port: this.port }, err));
      });
    });

    return this.wrapSocket(socket);
  }

  public async sendHostCommand(command: string): Promise<string> {
    const conn = await this.connect();
    try {
      await conn.write(AdbSocketClient.encodeCommand(command));
      await this.expectStatus(conn, command);
      const lenBuf = await conn.readExactly(4);
      const len = Number.parseInt(lenBuf.toString('ascii'), 16);
      if (!Number.isFinite(len) || len < 0) {
        throw new ProtocolError(`Invalid ADB response length prefix: ${lenBuf.toString('ascii')}`);
      }
      if (len === 0) return '';
      const body = await conn.readExactly(len);
      return body.toString('utf8');
    } finally {
      conn.close();
    }
  }

  public async openDeviceService(serial: string, service: string): Promise<AdbSocketConnection> {
    const conn = await this.connect();
    try {
      const transportCmd = `host:transport:${serial}`;
      await conn.write(AdbSocketClient.encodeCommand(transportCmd));
      await this.expectStatus(conn, transportCmd);

      await conn.write(AdbSocketClient.encodeCommand(service));
      await this.expectStatus(conn, service);
      return conn;
    } catch (err) {
      conn.close();
      throw err;
    }
  }

  public async execText(serial: string, command: string): Promise<string> {
    const conn = await this.openDeviceService(serial, `shell:${command}`);
    try {
      const output = await conn.readAll();
      return output.toString('utf8');
    } finally {
      conn.close();
    }
  }

  public async execBinary(serial: string, command: string): Promise<Buffer> {
    const conn = await this.openDeviceService(serial, `exec:${command}`);
    try {
      return await conn.readAll();
    } finally {
      conn.close();
    }
  }

  public async forward(serial: string, localSpec: string, remoteSpec: string, noRebind = false): Promise<void> {
    const prefix = noRebind ? 'forward:norebind:' : 'forward:';
    const cmd = `host-serial:${serial}:${prefix}${localSpec};${remoteSpec}`;
    const conn = await this.connect();
    try {
      await conn.write(AdbSocketClient.encodeCommand(cmd));
      await this.expectStatus(conn, cmd);
      await this.tryConsumeOptionalOkayOrPort(conn);
    } finally {
      conn.close();
    }
  }

  public async removeForward(serial: string, localSpec: string): Promise<void> {
    const cmd = `host-serial:${serial}:killforward:${localSpec}`;
    const conn = await this.connect();
    try {
      await conn.write(AdbSocketClient.encodeCommand(cmd));
      await this.expectStatus(conn, cmd);
    } finally {
      conn.close();
    }
  }

  public async getServerVersion(): Promise<number> {
    const hex = await this.sendHostCommand('host:version');
    return Number.parseInt(hex, 16);
  }

  public async listDevicesRaw(): Promise<string> {
    return await this.sendHostCommand('host:devices-l');
  }

  public async syncPush(
    serial: string,
    remotePath: string,
    data: Uint8Array,
    mode = 0o644,
    mtimeSec = Math.floor(Date.now() / 1000),
    onProgress?: (bytesTransferred: number, totalBytes: number) => void
  ): Promise<void> {
    const conn = await this.openDeviceService(serial, 'sync:');
    try {
      const pathWithMode = `${remotePath},${mode}`;
      const pathBuf = Buffer.from(pathWithMode, 'utf8');
      const sendHeader = Buffer.allocUnsafe(8);
      sendHeader.write(SYNC_ID_SEND, 0, 4, 'ascii');
      sendHeader.writeUInt32LE(pathBuf.length, 4);
      await conn.write(Buffer.concat([sendHeader, pathBuf]));

      const chunkSize = 64 * 1024;
      let offset = 0;
      while (offset < data.byteLength) {
        const end = Math.min(data.byteLength, offset + chunkSize);
        const slice = data.subarray(offset, end);
        const chunkHeader = Buffer.allocUnsafe(8);
        chunkHeader.write(SYNC_ID_DATA, 0, 4, 'ascii');
        chunkHeader.writeUInt32LE(slice.byteLength, 4);
        await conn.write(Buffer.concat([chunkHeader, slice]));
        offset = end;
        onProgress?.(offset, data.byteLength);
      }

      const doneBuf = Buffer.allocUnsafe(8);
      doneBuf.write(SYNC_ID_DONE, 0, 4, 'ascii');
      doneBuf.writeUInt32LE(mtimeSec >>> 0, 4);
      await conn.write(doneBuf);

      const status = await conn.readExactly(8);
      const id = status.toString('ascii', 0, 4);
      const msgLen = status.readUInt32LE(4);
      if (id === SYNC_ID_FAIL) {
        const errText = msgLen > 0 ? (await conn.readExactly(msgLen)).toString('utf8') : 'ADB sync push failed';
        throw new ProtocolError(errText, { remotePath });
      }
      if (id !== SYNC_ID_OKAY) {
        throw new ProtocolError(`Unexpected ADB sync response "${id}" during SEND`);
      }

      const quitBuf = Buffer.allocUnsafe(8);
      quitBuf.write(SYNC_ID_QUIT, 0, 4, 'ascii');
      quitBuf.writeUInt32LE(0, 4);
      await conn.write(quitBuf);
    } finally {
      conn.close();
    }
  }

  public async syncPull(
    serial: string,
    remotePath: string,
    onProgress?: (bytesTransferred: number, totalBytes: number) => void
  ): Promise<Buffer> {
    const conn = await this.openDeviceService(serial, 'sync:');
    try {
      const pathBuf = Buffer.from(remotePath, 'utf8');
      const statHeader = Buffer.allocUnsafe(8);
      statHeader.write(SYNC_ID_STAT, 0, 4, 'ascii');
      statHeader.writeUInt32LE(pathBuf.length, 4);
      await conn.write(Buffer.concat([statHeader, pathBuf]));

      const statResp = await conn.readExactly(16);
      const statId = statResp.toString('ascii', 0, 4);
      const expectedSize = statId === SYNC_ID_STAT ? statResp.readUInt32LE(8) : 0;

      const recvHeader = Buffer.allocUnsafe(8);
      recvHeader.write(SYNC_ID_RECV, 0, 4, 'ascii');
      recvHeader.writeUInt32LE(pathBuf.length, 4);
      await conn.write(Buffer.concat([recvHeader, pathBuf]));

      const chunks: Buffer[] = [];
      let totalReceived = 0;
      while (true) {
        const chunkHead = await conn.readExactly(8);
        const chunkId = chunkHead.toString('ascii', 0, 4);
        const chunkLen = chunkHead.readUInt32LE(4);

        if (chunkId === SYNC_ID_DATA) {
          const chunk = chunkLen > 0 ? await conn.readExactly(chunkLen) : Buffer.alloc(0);
          chunks.push(chunk);
          totalReceived += chunk.length;
          onProgress?.(totalReceived, Math.max(expectedSize, totalReceived));
        } else if (chunkId === SYNC_ID_DONE) {
          break;
        } else if (chunkId === SYNC_ID_FAIL) {
          const msg = chunkLen > 0 ? (await conn.readExactly(chunkLen)).toString('utf8') : 'ADB sync pull failed';
          throw new ProtocolError(msg, { remotePath });
        } else {
          throw new ProtocolError(`Unexpected ADB sync chunk "${chunkId}" during RECV`);
        }
      }

      const quitBuf = Buffer.allocUnsafe(8);
      quitBuf.write(SYNC_ID_QUIT, 0, 4, 'ascii');
      quitBuf.writeUInt32LE(0, 4);
      await conn.write(quitBuf);

      return Buffer.concat(chunks);
    } finally {
      conn.close();
    }
  }

  private async expectStatus(conn: AdbSocketConnection, command: string): Promise<void> {
    const status = (await conn.readExactly(4)).toString('ascii');
    if (status === SYNC_ID_OKAY) return;
    if (status === SYNC_ID_FAIL) {
      const lenBuf = await conn.readExactly(4);
      const len = Number.parseInt(lenBuf.toString('ascii'), 16);
      const msg = len > 0 ? (await conn.readExactly(len)).toString('utf8') : 'Unknown ADB failure';
      throw new ProtocolError(`ADB command "${command}" failed: ${msg}`, { command });
    }
    throw new ProtocolError(`Unexpected ADB status "${status}" for "${command}"`, { command, status });
  }

  private async tryConsumeOptionalOkayOrPort(conn: AdbSocketConnection): Promise<void> {
    const socket = conn.socket;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.off('data', onData);
          resolve();
        }
      }, 25);

      const onData = (chunk: Buffer) => {
        if (settled) return;
        const text = chunk.toString('ascii');
        if (text.startsWith(SYNC_ID_FAIL)) {
          settled = true;
          clearTimeout(timer);
          socket.off('data', onData);
          reject(new ProtocolError(`ADB secondary command failure: ${text.slice(8)}`));
          return;
        }
        settled = true;
        clearTimeout(timer);
        socket.off('data', onData);
        resolve();
      };

      socket.once('data', onData);
    });
  }

  private wrapSocket(socket: net.Socket): AdbSocketConnection {
    let buffer: Buffer = Buffer.alloc(0);
    let ended = false;
    let streamError: Error | null = null;
    const waiters: Array<() => void> = [];

    const notify = () => {
      while (waiters.length > 0) {
        const w = waiters.shift();
        w?.();
      }
    };

    socket.on('data', (chunk: Buffer) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      notify();
    });
    socket.on('end', () => {
      ended = true;
      notify();
    });
    socket.on('close', () => {
      ended = true;
      notify();
    });
    socket.on('error', err => {
      streamError = err;
      ended = true;
      notify();
    });

    const waitForSignal = () => new Promise<void>(resolve => waiters.push(resolve));

    return {
      socket,
      readExactly: async (length: number): Promise<Buffer> => {
        while (buffer.length < length) {
          if (streamError) throw streamError;
          if (ended) {
            throw new ProtocolError(`ADB socket closed prematurely (expected ${length} bytes, got ${buffer.length})`);
          }
          await waitForSignal();
        }
        const out = buffer.subarray(0, length);
        buffer = buffer.subarray(length);
        return out;
      },
      readAll: async (): Promise<Buffer> => {
        while (!ended) {
          if (streamError) throw streamError;
          await waitForSignal();
        }
        if (streamError) throw streamError;
        const out = buffer;
        buffer = Buffer.alloc(0);
        return out;
      },
      write: async (data: Buffer | Uint8Array | string): Promise<void> => {
        await new Promise<void>((resolve, reject) => {
          socket.write(data, err => {
            if (err) reject(err);
            else resolve();
          });
        });
      },
      close: () => {
        if (!socket.destroyed) socket.destroy();
      }
    };
  }
}

