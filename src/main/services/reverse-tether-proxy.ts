import http from 'http';
import net from 'net';
import { DEFAULT_REVERSE_TETHER_PORT } from '../../shared/constants';

export interface ReverseTetherProxyStats {
  activeConnections: number;
  totalConnections: number;
  bytesUp: number;
  bytesDown: number;
  totalBytes: number;
}

export interface ReverseTetherProxyAddress {
  host: '127.0.0.1';
  port: number;
}

const HOP_BY_HOP_HEADERS = new Set([
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'keep-alive',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
]);

/** Only IPv4/IPv6 loopback addresses are permitted to use the proxy. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/** Parse a `CONNECT` authority target (`host:port`, `[ipv6]:port`, or bare `host` defaulting to 443). */
export function parseConnectTarget(target: string): { host: string; port: number } | null {
  const trimmed = (target || '').trim();
  if (!trimmed) return null;

  let host = '';
  let portStr = '';
  if (trimmed.startsWith('[')) {
    const endBracket = trimmed.indexOf(']');
    if (endBracket <= 1) return null;
    host = trimmed.slice(1, endBracket);
    const rest = trimmed.slice(endBracket + 1);
    if (rest.startsWith(':')) portStr = rest.slice(1);
    else if (rest.length > 0) return null;
  } else {
    const lastColon = trimmed.lastIndexOf(':');
    if (lastColon === -1) {
      host = trimmed;
    } else {
      host = trimmed.slice(0, lastColon);
      portStr = trimmed.slice(lastColon + 1);
    }
  }

  if (!host || /\s/.test(host)) return null;
  const port = portStr ? Number(portStr) : 443;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

/**
 * Localhost-only HTTP + HTTPS (`CONNECT`) proxy for USB reverse tethering.
 * Always binds strictly to `127.0.0.1` and rejects any non-loopback client socket.
 */
export class ReverseTetherProxy {
  private server: http.Server | null = null;
  private boundPort: number | null = null;
  private stopping = false;
  private crashed = false;
  private readonly openClientSockets = new Set<net.Socket>();
  private readonly openUpstreamSockets = new Set<net.Socket>();
  private readonly crashListeners = new Set<(err?: Error) => void>();

  private totalConnections = 0;
  private bytesUp = 0;
  private bytesDown = 0;

  public isRunning(): boolean {
    return this.server !== null && this.boundPort !== null;
  }

  public getPort(): number | null {
    return this.boundPort;
  }

  public getStats(): ReverseTetherProxyStats {
    return {
      activeConnections: this.openClientSockets.size,
      totalConnections: this.totalConnections,
      bytesUp: this.bytesUp,
      bytesDown: this.bytesDown,
      totalBytes: this.bytesUp + this.bytesDown
    };
  }

  public onCrash(cb: (err?: Error) => void): () => void {
    this.crashListeners.add(cb);
    return () => this.crashListeners.delete(cb);
  }

  /** Inspect an incoming socket and destroy it immediately if it is not from loopback. */
  public handleIncomingConnection(socket: net.Socket): boolean {
    if (!isLoopbackAddress(socket.remoteAddress)) {
      socket.destroy();
      return false;
    }
    this.openClientSockets.add(socket);
    socket.once('close', () => {
      this.openClientSockets.delete(socket);
    });
    return true;
  }

  public async start(preferredPort?: number): Promise<ReverseTetherProxyAddress> {
    if (this.server && this.boundPort !== null) {
      return { host: '127.0.0.1', port: this.boundPort };
    }

    if (preferredPort !== undefined) {
      if (!Number.isInteger(preferredPort) || preferredPort < 0 || preferredPort > 65535) {
        throw new Error(`Invalid proxy port "${preferredPort}". Must be an integer between 0 and 65535.`);
      }
      return await this.listenOnPort(preferredPort);
    }

    // Default to 8888, falling back through nearby ports and finally an ephemeral port.
    for (let candidate = DEFAULT_REVERSE_TETHER_PORT; candidate <= DEFAULT_REVERSE_TETHER_PORT + 40; candidate++) {
      try {
        return await this.listenOnPort(candidate);
      } catch (err: any) {
        if (err?.code === 'EADDRINUSE' || err?.code === 'EACCES') continue;
        throw err;
      }
    }
    return await this.listenOnPort(0);
  }

  private async listenOnPort(port: number): Promise<ReverseTetherProxyAddress> {
    const srv = http.createServer((req, res) => {
      this.handleHttpRequest(req, res);
    });

    srv.on('connection', socket => {
      this.handleIncomingConnection(socket);
    });

    srv.on('connect', (req, clientSocket, head) => {
      this.handleConnectRequest(req, clientSocket as net.Socket, head);
    });

    // Without this Node drops every WebSocket sent through the proxy — including the app's
    // ws://localhost:8081 link to Metro, since the device proxy also covers localhost.
    srv.on('upgrade', (req, clientSocket, head) => {
      this.handleUpgradeRequest(req, clientSocket as net.Socket, head);
    });

    await new Promise<void>((resolve, reject) => {
      const onBindError = (err: Error) => {
        srv.close(() => reject(err));
      };
      srv.once('error', onBindError);
      srv.listen(port, '127.0.0.1', () => {
        srv.off('error', onBindError);
        resolve();
      });
    });

    const addr = srv.address();
    const actualPort = addr && typeof addr === 'object' ? addr.port : port;
    if (!actualPort) {
      await new Promise<void>(resolve => srv.close(() => resolve()));
      throw new Error('Reverse tethering proxy bound without a valid port.');
    }

    this.stopping = false;
    this.crashed = false;
    this.totalConnections = 0;
    this.bytesUp = 0;
    this.bytesDown = 0;
    this.server = srv;
    this.boundPort = actualPort;

    srv.on('error', err => {
      this.handleUnexpectedExit(srv, err);
    });
    srv.on('close', () => {
      this.handleUnexpectedExit(srv);
    });

    return { host: '127.0.0.1', port: actualPort };
  }

  public async stop(): Promise<void> {
    const srv = this.server;
    this.stopping = true;
    this.server = null;
    this.boundPort = null;

    for (const sock of this.openClientSockets) {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
    }
    this.openClientSockets.clear();

    for (const sock of this.openUpstreamSockets) {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
    }
    this.openUpstreamSockets.clear();

    if (!srv) return;
    await new Promise<void>(resolve => {
      srv.close(() => resolve());
    });
  }

  /** Force-close the underlying server without going through `stop()`, for crash-handling tests. */
  public simulateCrashForTest(err = new Error('Simulated reverse tether proxy crash')): void {
    const srv = this.server;
    if (!srv) return;
    srv.emit('error', err);
    for (const sock of this.openClientSockets) sock.destroy();
    for (const sock of this.openUpstreamSockets) sock.destroy();
    try {
      srv.close();
    } catch {
      /* ignore */
    }
  }

  private handleUnexpectedExit(srv: http.Server, err?: Error): void {
    if (this.stopping || this.crashed || this.server !== srv) return;
    this.crashed = true;
    this.server = null;
    this.boundPort = null;

    for (const sock of this.openClientSockets) {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
    }
    this.openClientSockets.clear();

    for (const sock of this.openUpstreamSockets) {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
    }
    this.openUpstreamSockets.clear();

    try {
      srv.close();
    } catch {
      /* ignore */
    }

    for (const cb of this.crashListeners) {
      try {
        cb(err);
      } catch {
        /* listener errors are isolated */
      }
    }
  }

  private handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!isLoopbackAddress(req.socket?.remoteAddress)) {
      req.socket?.destroy();
      return;
    }

    let parsed: URL;
    try {
      if (!req.url || !/^https?:\/\//i.test(req.url)) {
        throw new Error('Absolute URL required');
      }
      parsed = new URL(req.url);
      if (parsed.protocol !== 'http:' || !parsed.hostname) {
        throw new Error('Unsupported proxy URL protocol');
      }
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad Request: expected an absolute http:// URL');
      return;
    }

    this.totalConnections += 1;

    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (HOP_BY_HOP_HEADERS.has(k.toLowerCase())) continue;
      headers[k] = v;
    }
    headers['host'] = parsed.host;

    const upstreamReq = http.request({
      hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
      port: parsed.port ? Number(parsed.port) : 80,
      path: `${parsed.pathname}${parsed.search}`,
      method: req.method || 'GET',
      headers
    });

    req.on('data', (chunk: Buffer) => {
      this.bytesUp += chunk.length;
    });

    upstreamReq.on('response', upstreamRes => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.on('data', (chunk: Buffer) => {
        this.bytesDown += chunk.length;
      });
      upstreamRes.pipe(res);
    });

    upstreamReq.on('error', err => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end(`Bad Gateway: ${err.message}`);
      } else if (!res.destroyed) {
        res.destroy();
      }
    });

    req.on('error', () => {
      if (!upstreamReq.destroyed) upstreamReq.destroy();
    });

    res.on('close', () => {
      if (!res.writableEnded && !upstreamReq.destroyed) {
        upstreamReq.destroy();
      }
    });

    req.pipe(upstreamReq);
  }

  /** Plain-HTTP `Upgrade` (WebSocket) request in absolute form: replay it upstream, then pipe raw bytes. */
  private handleUpgradeRequest(req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer): void {
    if (!isLoopbackAddress(clientSocket.remoteAddress)) {
      clientSocket.destroy();
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(req.url || '');
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'ws:') throw new Error('unsupported');
    } catch {
      try {
        clientSocket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      } catch {
        /* ignore */
      }
      clientSocket.destroy();
      return;
    }

    this.totalConnections += 1;
    const upstream = net.connect({
      host: parsed.hostname.replace(/^\[|\]$/g, ''),
      port: parsed.port ? Number(parsed.port) : 80,
      autoSelectFamily: true
    });
    this.openUpstreamSockets.add(upstream);
    const cleanup = () => {
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstream.destroyed) upstream.destroy();
    };
    upstream.once('close', () => {
      this.openUpstreamSockets.delete(upstream);
      cleanup();
    });
    clientSocket.once('close', cleanup);
    clientSocket.on('error', cleanup);
    upstream.on('error', cleanup);

    upstream.once('connect', () => {
      // Keep Upgrade/Connection (the handshake needs them); drop only the proxy's own headers.
      const lines = [`${req.method || 'GET'} ${parsed.pathname}${parsed.search} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const lower = name.toLowerCase();
        if (lower === 'host' || lower.startsWith('proxy-')) continue;
        lines.push(`${name}: ${req.rawHeaders[i + 1]}`);
      }
      lines.push(`Host: ${parsed.host}`);
      try {
        clientSocket.setNoDelay(true);
        upstream.setNoDelay(true);
        upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
        if (head && head.length > 0) {
          this.bytesUp += head.length;
          upstream.write(head);
        }
      } catch {
        cleanup();
        return;
      }
      clientSocket.on('data', (chunk: Buffer) => {
        this.bytesUp += chunk.length;
      });
      upstream.on('data', (chunk: Buffer) => {
        this.bytesDown += chunk.length;
      });
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    });
  }

  private handleConnectRequest(req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer): void {
    if (!isLoopbackAddress(clientSocket.remoteAddress)) {
      clientSocket.destroy();
      return;
    }

    const target = parseConnectTarget(req.url ?? '');
    if (!target) {
      try {
        clientSocket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      } catch {
        /* ignore */
      }
      clientSocket.destroy();
      return;
    }

    this.totalConnections += 1;
    let established = false;

    const upstream = net.connect({
      host: target.host,
      port: target.port,
      autoSelectFamily: true
    });
    this.openUpstreamSockets.add(upstream);

    const cleanup = () => {
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstream.destroyed) upstream.destroy();
    };

    upstream.once('close', () => {
      this.openUpstreamSockets.delete(upstream);
      if (!clientSocket.destroyed) clientSocket.destroy();
    });

    clientSocket.once('close', () => {
      if (!upstream.destroyed) upstream.destroy();
    });

    clientSocket.on('error', cleanup);

    upstream.on('error', () => {
      if (!established && !clientSocket.destroyed && clientSocket.writable) {
        try {
          clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        } catch {
          /* ignore */
        }
      }
      cleanup();
    });

    upstream.once('connect', () => {
      established = true;
      if (clientSocket.destroyed) {
        upstream.destroy();
        return;
      }
      try {
        clientSocket.setNoDelay(true);
        upstream.setNoDelay(true);
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length > 0) {
          this.bytesUp += head.length;
          upstream.write(head);
        }
      } catch {
        cleanup();
        return;
      }

      clientSocket.on('data', (chunk: Buffer) => {
        this.bytesUp += chunk.length;
      });
      upstream.on('data', (chunk: Buffer) => {
        this.bytesDown += chunk.length;
      });

      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    });
  }
}
