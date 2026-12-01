#!/usr/bin/env node
// Zero-dependency stdio-to-Streamable-HTTP bridge for Neemo's embedded MCP server.
// Allows stdio-only MCP clients to connect to the running Neemo desktop app.
import { pathToFileURL } from 'node:url';

const MCP_VERSION_2026 = '2026-07-28';

export class NeemoMcpStdioBridge {
  constructor(options) {
    this.targetUrl = options.targetUrl;
    this.bearerToken = options.bearerToken;
    this.clientName = options.clientName ?? 'Stdio Bridge Client';
    this.input = options.input ?? process.stdin;
    this.output = options.output ?? process.stdout;
    this.sessionId = null;
    this.protocolVersion = MCP_VERSION_2026;
    this.buffer = '';
    this.active = false;
    this.onData = this.handleData.bind(this);
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.input.setEncoding('utf8');
    this.input.on('data', this.onData);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.input.off('data', this.onData);
  }

  handleData(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) void this.forwardLine(trimmed);
    }
  }

  async forwardLine(rawLine) {
    let parsed = null;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      this.output.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error in stdio bridge input' }
        })}\n`
      );
      return;
    }

    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': this.protocolVersion,
      'X-MCP-Client': this.clientName
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    if (this.bearerToken) headers['Authorization'] = `Bearer ${this.bearerToken}`;

    try {
      const response = await fetch(this.targetUrl, {
        method: 'POST',
        headers,
        body: rawLine
      });

      const returnedSessionId = response.headers.get('mcp-session-id');
      if (returnedSessionId) this.sessionId = returnedSessionId;
      const returnedProto = response.headers.get('mcp-protocol-version');
      if (returnedProto) this.protocolVersion = returnedProto;

      if (response.status === 202 || parsed?.id === undefined) return;

      const text = await response.text();
      if (!response.ok) {
        this.output.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id ?? null,
            error: {
              code: -32000,
              message: `Neemo MCP HTTP server returned HTTP ${response.status}: ${text}`
            }
          })}\n`
        );
        return;
      }

      const singleLine = text.replace(/\r?\n/g, ' ').trim();
      if (singleLine) this.output.write(`${singleLine}\n`);
    } catch (error) {
      if (parsed?.id === undefined) return;
      const msg = error instanceof Error ? error.message : String(error);
      this.output.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id ?? null,
          error: {
            code: -32001,
            message: `Cannot reach running Neemo MCP server at ${this.targetUrl} (${msg}). Ensure the Neemo desktop application is open.`
          }
        })}\n`
      );
    }
  }
}

export function parseBridgeCliArgs(argv) {
  let url = process.env['NEEMO_MCP_URL'] ?? 'http://127.0.0.1:3848/mcp';
  let token = process.env['NEEMO_MCP_TOKEN'];
  let clientName = process.env['NEEMO_MCP_CLIENT'];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) url = argv[++i];
    else if (arg === '--token' && argv[i + 1]) token = argv[++i];
    else if (arg === '--client' && argv[i + 1]) clientName = argv[++i];
  }

  return { url, token, clientName };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const opts = parseBridgeCliArgs(process.argv.slice(2));
  const bridge = new NeemoMcpStdioBridge({
    targetUrl: opts.url,
    bearerToken: opts.token,
    clientName: opts.clientName
  });
  bridge.start();
}

