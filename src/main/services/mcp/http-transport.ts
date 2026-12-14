import http from 'http';
import { MCP_VERSION_2026, type JsonRpcResponse, type McpProtocolHandler } from './mcp-protocol-handler';

export interface McpHttpServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly bearerToken?: string;
  readonly endpointPath?: string;
}

function isAllowedOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  try {
    const url = new URL(originHeader);
    if (url.protocol === 'app:' || url.protocol === 'vscode-webview:' || url.protocol === 'file:') {
      return true;
    }
    const host = url.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

function inferClientNameFromUserAgent(ua: string | undefined): string | undefined {
  if (!ua) return undefined;
  const lower = ua.toLowerCase();
  if (lower.includes('claude')) return 'Claude Code';
  if (lower.includes('cursor')) return 'Cursor';
  if (lower.includes('antigravity') || lower.includes('gemini')) return 'Google Antigravity';
  if (lower.includes('vscode') || lower.includes('copilot')) return 'VS Code';
  return undefined;
}

/**
 * Pure `http` Streamable HTTP + SSE MCP server strictly bound to `127.0.0.1`.
 * Enforces `Origin` DNS-rebinding protection and optional Bearer token authentication.
 */
export class McpStreamableHttpServer {
  private server: http.Server | null = null;
  private readonly sseClients = new Set<http.ServerResponse>();
  private actualPort: number;
  private readonly endpointPath: string;
  private bearerToken: string | undefined;

  constructor(
    private readonly handler: McpProtocolHandler,
    options: McpHttpServerOptions = {}
  ) {
    this.actualPort = options.port ?? 3848;
    this.endpointPath = options.endpointPath ?? '/mcp';
    this.bearerToken = options.bearerToken?.trim() || undefined;
  }

  public setBearerToken(token: string | undefined): void {
    this.bearerToken = token?.trim() || undefined;
  }

  public hasToken(): boolean {
    return Boolean(this.bearerToken);
  }

  public getPort(): number {
    return this.actualPort;
  }

  public getEndpointUrl(): string {
    return `http://127.0.0.1:${this.actualPort}${this.endpointPath}`;
  }

  public isRunning(): boolean {
    return this.server !== null;
  }

  public async start(): Promise<{ readonly host: string; readonly port: number; readonly url: string }> {
    if (this.server) {
      return { host: '127.0.0.1', port: this.actualPort, url: this.getEndpointUrl() };
    }

    const srv = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    srv.keepAliveTimeout = 65_000;
    srv.headersTimeout = 66_000;
    srv.requestTimeout = 0;

    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(this.actualPort, '127.0.0.1', () => {
        srv.off('error', reject);
        const addr = srv.address();
        if (addr && typeof addr === 'object') {
          this.actualPort = addr.port;
        }
        resolve();
      });
    });

    this.server = srv;
    return { host: '127.0.0.1', port: this.actualPort, url: this.getEndpointUrl() };
  }

  public async stop(): Promise<void> {
    for (const sse of this.sseClients) {
      try {
        sse.end();
      } catch {
        // ignore closed client
      }
    }
    this.sseClients.clear();

    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise<void>(resolve => srv.close(() => resolve()));
  }

  public broadcastSseEvent(eventName: string, data: unknown): void {
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (!isAllowedOrigin(origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden origin (DNS rebinding protection)' }));
      return;
    }

    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, MCP-Protocol-Version, Mcp-Session-Id, X-MCP-Client'
      );
      res.setHeader('Access-Control-Expose-Headers', 'MCP-Protocol-Version, Mcp-Session-Id');
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (this.bearerToken) {
      const auth = req.headers.authorization;
      if (auth !== `Bearer ${this.bearerToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized: invalid or missing bearer token' }));
        return;
      }
    }

    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (reqUrl.pathname === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          service: 'neemo-mcp',
          host: '127.0.0.1',
          port: this.actualPort,
          endpoint: this.endpointPath,
          activeSessions: this.handler.getActiveSessionCount()
        })
      );
      return;
    }

    if (reqUrl.pathname !== this.endpointPath) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Not found: ${reqUrl.pathname}` }));
      return;
    }

    if (req.method === 'DELETE') {
      const sid = this.getHeader(req, 'mcp-session-id');
      if (sid) this.handler.deleteSession(sid);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ terminated: true }));
      return;
    }

    if (req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'MCP-Protocol-Version': MCP_VERSION_2026
      });
      res.write(': stream-open\n\n');
      this.sseClients.add(res);
      const keepalive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(keepalive);
          this.sseClients.delete(res);
        }
      }, 15_000);
      req.on('close', () => {
        clearInterval(keepalive);
        this.sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'POST') {
      const bodyText = await this.readBody(req);
      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error: invalid JSON payload' }
          })
        );
        return;
      }

      const headerProtocolVersion = this.getHeader(req, 'mcp-protocol-version');
      const headerSessionId = this.getHeader(req, 'mcp-session-id');
      const headerClientName =
        this.getHeader(req, 'x-mcp-client') ?? inferClientNameFromUserAgent(this.getHeader(req, 'user-agent'));

      const meta = {
        ...(headerProtocolVersion !== undefined ? { headerProtocolVersion } : {}),
        ...(headerSessionId !== undefined ? { headerSessionId } : {}),
        ...(headerClientName !== undefined ? { headerClientName } : {})
      };

      const accept = (req.headers.accept ?? '').toLowerCase();
      const wantsSseOnly = accept.includes('text/event-stream') && !accept.includes('application/json');

      if (Array.isArray(parsed)) {
        const outcomes = await Promise.all(parsed.map(item => this.handler.handleMessage(item, meta)));
        const responses = outcomes.map(o => o.response).filter((r): r is JsonRpcResponse => r !== null);
        const latest = outcomes[outcomes.length - 1];
        const headers: Record<string, string> = {
          'MCP-Protocol-Version': latest?.protocolVersion ?? MCP_VERSION_2026
        };
        if (latest?.sessionId) headers['Mcp-Session-Id'] = latest.sessionId;
        if (responses.length === 0) {
          res.writeHead(202, headers);
          res.end();
          return;
        }
        headers['Content-Type'] = 'application/json; charset=utf-8';
        res.writeHead(200, headers);
        res.end(JSON.stringify(responses));
        return;
      }

      const outcome = await this.handler.handleMessage(parsed, meta);
      const headers: Record<string, string> = {
        'MCP-Protocol-Version': outcome.protocolVersion
      };
      if (outcome.sessionId) {
        headers['Mcp-Session-Id'] = outcome.sessionId;
      }

      if (!outcome.response) {
        res.writeHead(202, headers);
        res.end();
        return;
      }

      if (wantsSseOnly) {
        headers['Content-Type'] = 'text/event-stream; charset=utf-8';
        headers['Cache-Control'] = 'no-cache';
        res.writeHead(200, headers);
        res.write(`event: message\ndata: ${JSON.stringify(outcome.response)}\n\n`);
        res.end();
        return;
      }

      headers['Content-Type'] = 'application/json; charset=utf-8';
      res.writeHead(200, headers);
      res.end(JSON.stringify(outcome.response));
      return;
    }

    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Method ${req.method} not allowed` }));
  }

  private getHeader(req: http.IncomingMessage, key: string): string | undefined {
    const val = req.headers[key.toLowerCase()];
    if (Array.isArray(val)) return val[0];
    return typeof val === 'string' ? val : undefined;
  }

  private async readBody(req: http.IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}

