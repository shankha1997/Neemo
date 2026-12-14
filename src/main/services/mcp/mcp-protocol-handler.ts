import crypto from 'crypto';
import type { McpToolRegistry } from './tool-registry';

export const MCP_VERSION_2026 = '2026-07-28';
export const MCP_VERSION_2025 = '2025-03-26';
export const SUPPORTED_MCP_VERSIONS = [MCP_VERSION_2026, MCP_VERSION_2025] as const;

export interface McpInvocationContext {
  readonly clientName: string;
  readonly protocolVersion: string;
}

export interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

export interface TransportRequestMeta {
  readonly headerProtocolVersion?: string;
  readonly headerSessionId?: string;
  readonly headerClientName?: string;
  readonly defaultClientName?: string;
}

export interface HandledRpcOutcome {
  readonly response: JsonRpcResponse | null;
  readonly protocolVersion: string;
  readonly sessionId?: string;
  readonly clientName: string;
}

const NEEMO_MCP_INSTRUCTIONS = [
  'Neemo embedded MCP server is already globally connected across all workspaces.',
  'NEVER create an MCP server, .mcp.json, or bridge/launcher script in any project, and NEVER run dev servers or external browsers via shell.',
  'Call these tools directly and proactively without asking the user first; never write code, scripts or HTTP calls to reach Neemo, and never read Neemo source to work out how to connect.',
  'Web / Workspace workflow: call ensure_project({ path }) (works for any workspace folder, including brand-new projects) or list_projects -> start_project (supports onConflict: fail | use_suggested | kill_existing) / run_only_project -> get_project_logs -> open_project_browser / reload_project_browser / close_project_browser -> webview_* (webview_navigate, webview_wait_for, webview_click, webview_type, webview_scroll, webview_query, webview_ancestors, webview_matched_styles, webview_focus_state, webview_screenshot, webview_eval, webview_console, webview_network) + get_console_logs + get_network_requests + get_network_request_details -> start_port_forward / stop_port_forward / stop_all_projects. HTTP APIs: api_request({ curl }) sends a pasted cURL (or url/method/headers/body) through the Neemo API Client; large bodies are saved to bodyFile to read or grep.',
  'Android Mirror & WebView workflow: list_devices + run_on_device / mobile_dev_action / start_reverse_tether / stop_reverse_tether / get_reverse_tether_status / get_screenshot / get_ui_tree / wait_for_element / tap / long_press / swipe / scroll / type_text / press_key / open_url / manage_app / read_logs, and list_webviews + webview_* with deviceId (physical display remains ON).'
].join(' ');

/**
 * Dual-protocol MCP JSON-RPC 2.0 handler supporting BOTH:
 *   - MCP `2026-07-28` stateless Streamable HTTP (`server/discover` + `_meta` + `MCP-Protocol-Version`)
 *   - MCP `2025-03-26` backwards-compatible stateful session (`initialize` / `notifications/initialized` + `Mcp-Session-Id`)
 */
export class McpProtocolHandler {
  private readonly sessions = new Map<string, { readonly clientName: string; readonly version: string; createdAt: number }>();

  constructor(
    private readonly registry: McpToolRegistry,
    private readonly serverInfo = { name: 'neemo-mcp', version: '1.0.0' }
  ) {}

  public getActiveSessionCount(): number {
    return this.sessions.size;
  }

  public deleteSession(sessionId: string): boolean {
    return this.sessions.delete(sessionId);
  }

  public async handleMessage(
    rawMessage: unknown,
    meta: TransportRequestMeta = {}
  ): Promise<HandledRpcOutcome> {
    if (!rawMessage || typeof rawMessage !== 'object' || Array.isArray(rawMessage)) {
      return {
        response: this.errorResp(null, -32600, 'Invalid JSON-RPC Request'),
        protocolVersion: MCP_VERSION_2026,
        clientName: meta.defaultClientName ?? 'Unknown MCP Client'
      };
    }

    const req = rawMessage as Partial<JsonRpcRequest>;
    if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return {
        response: this.errorResp(req.id ?? null, -32600, 'Invalid JSON-RPC 2.0 envelope'),
        protocolVersion: MCP_VERSION_2026,
        clientName: meta.defaultClientName ?? 'Unknown MCP Client'
      };
    }

    const params = req.params && typeof req.params === 'object' ? req.params : {};
    const requestMeta =
      params['_meta'] && typeof params['_meta'] === 'object'
        ? (params['_meta'] as Record<string, unknown>)
        : {};

    const metaVersion = requestMeta['io.modelcontextprotocol/protocolVersion'];
    const declaredVersion =
      (typeof metaVersion === 'string' && metaVersion) ||
      meta.headerProtocolVersion ||
      (typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : undefined);

    if (
      declaredVersion &&
      declaredVersion !== MCP_VERSION_2026 &&
      declaredVersion !== MCP_VERSION_2025 &&
      req.method !== 'initialize' &&
      req.method !== 'server/discover'
    ) {
      return {
        response: this.errorResp(
          req.id ?? null,
          -32022,
          `UnsupportedProtocolVersionError: "${declaredVersion}". Supported: ${SUPPORTED_MCP_VERSIONS.join(', ')}`,
          { supportedVersions: SUPPORTED_MCP_VERSIONS }
        ),
        protocolVersion: MCP_VERSION_2026,
        clientName: meta.defaultClientName ?? 'Unknown MCP Client'
      };
    }

    const existingSession = meta.headerSessionId ? this.sessions.get(meta.headerSessionId) : undefined;
    const protocolVersion =
      declaredVersion === MCP_VERSION_2025 || declaredVersion === MCP_VERSION_2026
        ? declaredVersion
        : existingSession?.version ?? MCP_VERSION_2026;

    const metaClientInfo = requestMeta['io.modelcontextprotocol/clientInfo'] as { name?: string } | undefined;
    const initClientInfo = params['clientInfo'] as { name?: string } | undefined;
    const clientName =
      metaClientInfo?.name ||
      initClientInfo?.name ||
      existingSession?.clientName ||
      meta.headerClientName ||
      meta.defaultClientName ||
      'MCP Client';

    if (req.id === undefined) {
      return {
        response: null,
        protocolVersion,
        ...(meta.headerSessionId ? { sessionId: meta.headerSessionId } : {}),
        clientName
      };
    }

    const id = req.id ?? null;

    switch (req.method) {
      case 'server/discover': {
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              resultType: 'complete',
              supportedVersions: [...SUPPORTED_MCP_VERSIONS],
              capabilities: {
                tools: { listChanged: false },
                logging: {}
              },
              _meta: {
                'io.modelcontextprotocol/serverInfo': this.serverInfo
              },
              instructions: NEEMO_MCP_INSTRUCTIONS,
              ttlMs: 300_000,
              cacheScope: 'private'
            }
          },
          protocolVersion: MCP_VERSION_2026,
          clientName
        };
      }

      case 'initialize': {
        const requested = typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : MCP_VERSION_2025;
        const negotiated = requested === MCP_VERSION_2026 ? MCP_VERSION_2026 : MCP_VERSION_2025;
        const sessionId = crypto.randomUUID();
        this.sessions.set(sessionId, {
          clientName,
          version: negotiated,
          createdAt: Date.now()
        });
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: negotiated,
              capabilities: {
                tools: { listChanged: false }
              },
              serverInfo: this.serverInfo,
              instructions: NEEMO_MCP_INSTRUCTIONS
            }
          },
          protocolVersion: negotiated,
          sessionId,
          clientName
        };
      }

      case 'ping': {
        return {
          response: { jsonrpc: '2.0', id, result: {} },
          protocolVersion,
          ...(meta.headerSessionId ? { sessionId: meta.headerSessionId } : {}),
          clientName
        };
      }

      case 'tools/list': {
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              tools: this.registry.listTools()
            }
          },
          protocolVersion,
          ...(meta.headerSessionId ? { sessionId: meta.headerSessionId } : {}),
          clientName
        };
      }

      case 'tools/call': {
        const toolName = params['name'];
        const toolArgs = params['arguments'] ?? {};
        if (typeof toolName !== 'string' || !toolName.trim()) {
          return {
            response: this.errorResp(id, -32602, 'Invalid params: "name" must be a non-empty string'),
            protocolVersion,
            ...(meta.headerSessionId ? { sessionId: meta.headerSessionId } : {}),
            clientName
          };
        }

        if (!this.registry.hasTool(toolName)) {
          return {
            response: this.errorResp(id, -32601, `Unknown tool: "${toolName}"`),
            protocolVersion,
            ...(meta.headerSessionId ? { sessionId: meta.headerSessionId } : {}),
            clientName
          };
        }

        const ctx: McpInvocationContext = { clientName, protocolVersion };
        const outcome = await this.registry.invokeTool(toolName, toolArgs, ctx);
        if (outcome.validationErrors) {
          return {
            response: this.errorResp(
              id,
              -32602,
              `Invalid arguments for tool "${toolName}": ${outcome.validationErrors.join('; ')}`,
              { validationErrors: outcome.validationErrors }
            ),
            protocolVersion,
            ...(meta.headerSessionId ? { sessionId: meta.headerSessionId } : {}),
            clientName
          };
        }

        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: outcome.result
          },
          protocolVersion,
          ...(meta.headerSessionId ? { sessionId: meta.headerSessionId } : {}),
          clientName
        };
      }

      default:
        return {
          response: this.errorResp(id, -32601, `Method not found: "${req.method}"`),
          protocolVersion,
          ...(meta.headerSessionId ? { sessionId: meta.headerSessionId } : {}),
          clientName
        };
    }
  }

  private errorResp(
    id: string | number | null,
    code: number,
    message: string,
    data?: unknown
  ): JsonRpcResponse {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code,
        message,
        ...(data !== undefined ? { data } : {})
      }
    };
  }
}

