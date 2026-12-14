import crypto from 'crypto';
import { mkdir, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { emptyRequest, kv, parseCurl, type ApiRequestSpec } from '../../../shared/api-client';
import { ApiClientService } from '../api-client-service';
import {
  ProtocolError,
  UiElementNotFoundError,
  ValidationError,
  type AgentVisualEffect,
  type AndroidKeyCode,
  type AppManageAction,
  type LogcatEntry,
  type LogcatFilter,
  type LogcatPriority,
  type McpToolCallStatus,
  type McpToolInvocationRecord,
  type MirrorDeviceInfo,
  type MirrorDeviceStateSnapshot,
  type ScreenshotImage,
  type ScrollDirection,
  type SwipeGesture,
  type UiNode,
  type UiSelector,
  type UiTreeSnapshot
} from '../../../shared/mirror-types';
import type {
  ConsoleLevel,
  MobileDevAction,
  NetworkEntryDetails,
  NetworkRequestEntry,
  ReverseTetherStartResult,
  ReverseTetherStatus,
  ReverseTetherStopResult,
  StartProjectResult
} from '../../../shared/types';
import { REVERSE_TETHER_LIMITS } from '../../../shared/constants';
import { AgentSafetyPolicyEngine } from '../mirror/agent-safety-policy';
import { redactTunnelSecrets } from '../tunnel-cli';
import type { McpInvocationContext } from './mcp-protocol-handler';
import { capObjectResponse, redactNetworkDetails, redactNetworkEntry } from './output-limiter';
import {
  DEFAULT_DESKTOP_SCREENSHOT_MAX_WIDTH,
  DEFAULT_DEVICE_SCREENSHOT_MAX_WIDTH,
  DEFAULT_MAX_INLINE_BASE64_CHARS,
  optimizeScreenshot
} from './screenshot-optimizer';
import { validateAgainstSchema, type JsonObjectSchema, type JsonSchemaProperty } from './schema-validator';
import type { ListWebViewsResult, TargetSelectorInput } from './webview-inspector';

export type McpContentItem =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string };

export interface McpToolExecutionResult {
  readonly content: readonly McpContentItem[];
  readonly structuredContent?: Record<string, unknown>;
  readonly isError?: boolean;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonObjectSchema;
  readonly execute: (args: Record<string, unknown>, ctx: McpInvocationContext) => Promise<McpToolExecutionResult>;
}

export interface McpToolHost {
  readonly safetyPolicy: AgentSafetyPolicyEngine;
  readonly onRecordInvocation?: (record: McpToolInvocationRecord) => void;
  readonly onVisualEffect?: (effect: AgentVisualEffect) => void;
  readonly device: {
    readonly listDevices: () => Promise<readonly MirrorDeviceInfo[]>;
    readonly getDeviceState: (deviceId: string) => Promise<MirrorDeviceStateSnapshot>;
    readonly requireReadyDevice: (deviceId: string) => Promise<MirrorDeviceInfo>;
    readonly captureScreenshot: (
      deviceId: string,
      options?: { readonly maxWidth?: number; readonly quality?: number }
    ) => Promise<ScreenshotImage>;
    readonly dumpUiTree: (query: {
      readonly deviceId: string;
      readonly includeNonInteractive?: boolean;
      readonly maxDepth?: number;
    }) => Promise<UiTreeSnapshot>;
    readonly resolveElement: (deviceId: string, selector: UiSelector) => Promise<UiNode | null>;
    readonly readLogs: (deviceId: string, filter: LogcatFilter) => Promise<readonly LogcatEntry[]>;
    readonly tap: (deviceId: string, x: number, y: number) => Promise<void>;
    readonly longPress: (deviceId: string, x: number, y: number, durationMs: number) => Promise<void>;
    readonly swipe: (gesture: SwipeGesture) => Promise<void>;
    readonly typeText: (deviceId: string, text: string, submit?: boolean) => Promise<void>;
    readonly pressAndroidKey: (deviceId: string, key: AndroidKeyCode) => Promise<void>;
    readonly openUrl: (deviceId: string, url: string) => Promise<void>;
    readonly manageApp: (deviceId: string, action: AppManageAction, target?: string) => Promise<string | readonly string[]>;
  };
  readonly reverseTether?: {
    readonly start: (deviceId: string, port?: number) => Promise<ReverseTetherStartResult>;
    readonly stop: (deviceId: string) => Promise<ReverseTetherStopResult>;
    readonly getStatus: (deviceId?: string) => Promise<ReverseTetherStatus>;
  };
  readonly workspace?: {
    readonly listProjects: () => Promise<readonly Record<string, unknown>[]>;
    readonly getProject: (projectId: string) => Promise<Record<string, unknown> | null>;
    readonly ensureProject?: (targetPath: string, rescan?: boolean) => Promise<Record<string, unknown>>;
    readonly scanProjects?: (rootPath?: string) => Promise<Record<string, unknown>>;
    readonly startProject: (
      projectId: string,
      port?: number,
      options?: { readonly onConflict?: 'fail' | 'use_suggested' | 'kill_existing' }
    ) => Promise<StartProjectResult>;
    readonly stopProject: (projectId: string) => Promise<{ readonly success: boolean; readonly error?: string }>;
    readonly stopAllProjects?: () => Promise<Record<string, unknown>>;
    readonly restartProject: (projectId: string) => Promise<unknown>;
    readonly getLogs: (projectId?: string, limit?: number) => Promise<readonly unknown[]>;
    readonly getNetworkRequests: (projectId: string, limit?: number) => Promise<readonly unknown[]>;
    readonly getNetworkDetails: (projectId: string, requestId: string) => Promise<unknown>;
    readonly getConsoleLogs: (projectId: string, limit?: number) => Promise<readonly unknown[]>;
    readonly isSensitiveDataAllowed?: (projectId: string) => boolean;
    readonly openBrowser: (projectId: string, url?: string) => Promise<Record<string, unknown>>;
    readonly closeBrowser?: (projectId: string) => Promise<Record<string, unknown>>;
    readonly reloadBrowser?: (projectId: string, hard?: boolean, agentName?: string) => Promise<Record<string, unknown>>;
    readonly listPortForwards: () => Promise<readonly unknown[]>;
    readonly startPortForward: (projectId: string, mode: 'localhost' | 'lan' | 'public') => Promise<unknown>;
    readonly stopPortForward: (projectId: string) => Promise<boolean>;
    readonly runOnlyProject?: (projectId: string, port?: number) => Promise<Record<string, unknown>>;
    readonly getTunnelStatus?: (refresh?: boolean) => Promise<Record<string, unknown>>;
    readonly startTunnelSignIn?: () => Promise<Record<string, unknown>>;
    readonly cancelTunnelSignIn?: () => Promise<Record<string, unknown>>;
    readonly runOnDevice: (projectId: string, serial: string) => Promise<unknown>;
    readonly devAction: (projectId: string, action: MobileDevAction) => Promise<unknown>;
  };
  readonly webview?: {
    readonly listWebViews: (deviceId: string) => Promise<ListWebViewsResult>;
    readonly eval: (
      args: TargetSelectorInput & { readonly expression: string; readonly awaitPromise?: boolean; readonly timeoutMs?: number; readonly agentName?: string; readonly intent?: string }
    ) => Promise<Record<string, unknown>>;
    readonly click?: (
      args: TargetSelectorInput & {
        readonly selector?: string;
        readonly x?: number;
        readonly y?: number;
        readonly agentName?: string;
        readonly intent?: string;
      }
    ) => Promise<Record<string, unknown>>;
    readonly type?: (
      args: TargetSelectorInput & {
        readonly selector: string;
        readonly agentName?: string;
        readonly intent?: string;
        readonly text: string;
        readonly clear?: boolean;
        readonly submit?: boolean;
      }
    ) => Promise<Record<string, unknown>>;
    readonly scroll?: (
      args: TargetSelectorInput & {
        readonly selector?: string;
        readonly x?: number;
        readonly y?: number;
        readonly direction?: 'up' | 'down' | 'left' | 'right';
        readonly amount?: number;
        readonly deltaX?: number;
        readonly deltaY?: number;
        readonly agentName?: string;
        readonly intent?: string;
      }
    ) => Promise<Record<string, unknown>>;
    readonly waitFor?: (
      args: TargetSelectorInput & {
        readonly selector: string;
        readonly timeoutMs?: number;
        readonly visible?: boolean;
        readonly pollIntervalMs?: number;
        readonly assertActive?: () => void;
      }
    ) => Promise<Record<string, unknown>>;
    readonly query: (
      args: TargetSelectorInput & { readonly selector: string; readonly properties?: readonly string[]; readonly limit?: number }
    ) => Promise<Record<string, unknown>>;
    readonly ancestors: (
      args: TargetSelectorInput & { readonly selector: string; readonly properties?: readonly string[] }
    ) => Promise<Record<string, unknown>>;
    readonly matchedStyles: (
      args: TargetSelectorInput & { readonly selector: string; readonly property?: string }
    ) => Promise<Record<string, unknown>>;
    readonly focusState: (args: TargetSelectorInput) => Promise<Record<string, unknown>>;
    readonly navigate: (args: TargetSelectorInput & { readonly url?: string; readonly path?: string; readonly agentName?: string; readonly intent?: string }) => Promise<Record<string, unknown>>;
    readonly screenshot: (
      args: TargetSelectorInput & {
        readonly selector?: string;
        readonly fullPage?: boolean;
        readonly format?: 'png' | 'jpeg' | 'webp';
        readonly quality?: number;
        readonly maxWidth?: number;
        readonly maxInlineBase64Chars?: number;
        readonly saveToFile?: boolean;
      }
    ) => Promise<{
      readonly dataBase64: string;
      readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
      readonly metadata: Record<string, unknown>;
    }>;
    readonly getConsole: (
      args: TargetSelectorInput & { readonly limit?: number; readonly level?: ConsoleLevel }
    ) => Promise<Record<string, unknown>>;
    readonly getNetwork: (
      args: TargetSelectorInput & { readonly limit?: number; readonly requestId?: string }
    ) => Promise<Record<string, unknown>>;
    readonly peekTargetPolicyContext?: (
      args: TargetSelectorInput
    ) => Promise<{ readonly packageName?: string; readonly projectId?: string; readonly foregroundPackage: string }>;
  };
}

/** Optional `intent` on desktop-browser actions: shown to the user in the agent cursor's bubble. */
const AGENT_INTENT_PROP = {
  type: 'string',
  maxLength: 80,
  description: 'Short note (a few words) shown to the user in a bubble next to your cursor in the Neemo browser, e.g. "Opening the settings page". Optional.'
} as const;

function optionalIntent(args: Record<string, unknown>): string | undefined {
  return typeof args['intent'] === 'string' ? args['intent'] : undefined;
}

function jsonTextResult(data: unknown, structured?: Record<string, unknown>): McpToolExecutionResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(structured ? { structuredContent: structured } : {})
  };
}

function isJson(text: string): boolean {
  if (!/^\s*[[{]/.test(text)) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function summarizeResult(res: unknown): string {
  if (typeof res === 'string') return res.slice(0, 140);
  if (Array.isArray(res)) return `Array(${res.length})`;
  if (res && typeof res === 'object') {
    const obj = res as Record<string, unknown>;
    if (typeof obj['dataBase64'] === 'string') {
      const meta = (obj['metadata'] && typeof obj['metadata'] === 'object' ? obj['metadata'] : obj) as Record<string, unknown>;
      const kb = Math.max(1, Math.round((obj['dataBase64'].length * 0.75) / 1024));
      const mime = typeof obj['mimeType'] === 'string' ? obj['mimeType'] : typeof meta['mimeType'] === 'string' ? meta['mimeType'] : 'image';
      const dims = typeof meta['widthPx'] === 'number' && typeof meta['heightPx'] === 'number' ? ` ${meta['widthPx']}x${meta['heightPx']}` : '';
      return `Screenshot (${mime}${dims}, ~${kb} KB${meta['filePath'] ? ', filePath saved' : ''})`;
    }
    const str = JSON.stringify(res);
    return str.length > 140 ? `${str.slice(0, 137)}...` : str;
  }
  return String(res ?? 'ok');
}

const BLOCKED_TUNNEL_FIELDS = new Set([
  'exePath',
  'rawOutput',
  'rawCliOutput',
  'stdout',
  'stderr',
  'token',
  'githubToken',
  'accessToken',
  'refreshToken'
]);

function sanitizeTunnelPayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { result: typeof raw === 'string' ? redactTunnelSecrets(raw) : raw };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (BLOCKED_TUNNEL_FIELDS.has(k) || v === undefined) continue;
    if (typeof v === 'string') {
      out[k] = redactTunnelSecrets(v);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = sanitizeTunnelPayload(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export class McpToolRegistry {
  private readonly tools = new Map<string, McpToolDefinition>();
  private callSeq = 0;
  private effectSeq = 0;

  constructor(private readonly host: McpToolHost) {
    this.registerBuiltInTools();
  }

  public listTools(): ReadonlyArray<{
    readonly name: string;
    readonly description: string;
    readonly inputSchema: JsonObjectSchema;
  }> {
    return [...this.tools.values()].map(t => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema
    }));
  }

  public hasTool(name: string): boolean {
    return this.tools.has(name);
  }

  public async invokeTool(
    name: string,
    rawArgs: unknown,
    ctx: McpInvocationContext
  ): Promise<{ readonly validationErrors?: readonly string[]; readonly result?: McpToolExecutionResult }> {
    const def = this.tools.get(name);
    if (!def) {
      return {
        result: {
          isError: true,
          content: [{ type: 'text', text: `Unknown MCP tool "${name}"` }]
        }
      };
    }

    const validation = validateAgainstSchema(def.inputSchema, rawArgs);
    if (!validation.ok) {
      return { validationErrors: validation.errors };
    }

    try {
      const result = await def.execute(validation.value, ctx);
      return { result };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = (error as { code?: string }).code;
      return {
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({ error: message, ...(code ? { code } : {}) })
            }
          ]
        }
      };
    }
  }

  private register(def: McpToolDefinition): void {
    this.tools.set(def.name, def);
  }

  private async runTracked<T>(
    ctx: McpInvocationContext,
    toolName: string,
    deviceId: string | undefined,
    argumentsJson: Record<string, unknown>,
    fn: (callId: string) => Promise<T>
  ): Promise<T> {
    this.callSeq += 1;
    const callId = `mcp-${Date.now()}-${this.callSeq}`;
    const startedAt = Date.now();

    this.host.onRecordInvocation?.({
      callId,
      clientName: ctx.clientName,
      protocolVersion: ctx.protocolVersion,
      toolName,
      ...(deviceId ? { deviceId } : {}),
      argumentsJson,
      status: 'running',
      durationMs: 0,
      timestampMs: startedAt
    });

    try {
      const result = await fn(callId);
      this.host.onRecordInvocation?.({
        callId,
        clientName: ctx.clientName,
        protocolVersion: ctx.protocolVersion,
        toolName,
        ...(deviceId ? { deviceId } : {}),
        argumentsJson,
        resultSummary: summarizeResult(result),
        status: 'succeeded',
        durationMs: Date.now() - startedAt,
        timestampMs: startedAt
      });
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = (err as { code?: string }).code;
      const status: McpToolCallStatus =
        code === 'AGENT_PAUSED'
          ? 'rejected_paused'
          : code === 'AGENT_APPROVAL_DENIED' || code === 'AGENT_APPROVAL_TIMEOUT'
            ? 'rejected_denied'
            : 'failed';
      this.host.onRecordInvocation?.({
        callId,
        clientName: ctx.clientName,
        protocolVersion: ctx.protocolVersion,
        toolName,
        ...(deviceId ? { deviceId } : {}),
        argumentsJson,
        errorMessage: msg,
        status,
        durationMs: Date.now() - startedAt,
        timestampMs: startedAt
      });
      throw err;
    }
  }

  private emitVisualEffect(effect: Omit<AgentVisualEffect, 'effectId' | 'createdAtMs'>): void {
    this.effectSeq += 1;
    this.host.onVisualEffect?.({
      ...effect,
      effectId: `fx-${Date.now()}-${this.effectSeq}`,
      createdAtMs: Date.now()
    });
  }

  private async enforceDeviceMutationPolicy(
    callId: string,
    ctx: McpInvocationContext,
    toolName: string,
    deviceId: string,
    argumentsJson: Record<string, unknown>,
    targetNode?: UiNode
  ): Promise<void> {
    this.host.safetyPolicy.assertNotPaused(toolName);
    const state = await this.host.device.getDeviceState(deviceId).catch(() => null);
    const visibleTexts: string[] = [];
    if (targetNode) {
      if (targetNode.text) visibleTexts.push(targetNode.text);
      if (targetNode.contentDesc) visibleTexts.push(targetNode.contentDesc);
      if (targetNode.resourceId) visibleTexts.push(targetNode.resourceId);
    }

    await this.host.safetyPolicy.enforceMutationAllowed({
      toolName,
      callId,
      deviceId,
      clientName: ctx.clientName,
      foregroundPackage: state?.foregroundPackage ?? '',
      visibleTexts,
      argumentsJson
    });
  }

  private async resolveCoordinatesOrElement(params: {
    readonly deviceId: string;
    readonly x?: number;
    readonly y?: number;
    readonly elementId?: string;
    readonly text?: string;
    readonly resourceId?: string;
    readonly contentDesc?: string;
  }): Promise<{ readonly x: number; readonly y: number; readonly node?: UiNode }> {
    const hasSelector = Boolean(params.elementId || params.text || params.resourceId || params.contentDesc);
    if (hasSelector) {
      const selector: UiSelector = {
        ...(params.elementId ? { elementId: params.elementId } : {}),
        ...(params.text ? { text: params.text } : {}),
        ...(params.resourceId ? { resourceId: params.resourceId } : {}),
        ...(params.contentDesc ? { contentDesc: params.contentDesc } : {})
      };
      const node = await this.host.device.resolveElement(params.deviceId, selector);
      if (!node) throw new UiElementNotFoundError(JSON.stringify(selector), { selector });
      return { x: node.center[0], y: node.center[1], node };
    }
    if (typeof params.x === 'number' && typeof params.y === 'number') {
      return { x: Math.round(params.x), y: Math.round(params.y) };
    }
    throw new ValidationError('Provide either (x, y) coordinates or a selector (elementId, text, resourceId, contentDesc).');
  }

  private registerBuiltInTools(): void {
    // --------------------------------------------------------- Android Mirror Tools

    this.register({
      name: 'list_devices',
      description:
        'List all connected physical and virtual Android devices with serial, model, Android version, resolution, refresh rate, connection type (usb/wifi/emulator), and mirroring status.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: async (_args, ctx) => {
        const devices = await this.runTracked(ctx, 'list_devices', undefined, {}, () => this.host.device.listDevices());
        return jsonTextResult({ devices }, { devices });
      }
    });

    this.register({
      name: 'get_device_state',
      description:
        'Return current foreground package/activity, screen orientation, battery level & temperature, and active window bounds for a connected device.',
      inputSchema: {
        type: 'object',
        required: ['deviceId'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1, description: 'Target device serial or host:port ID' }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const state = await this.runTracked(ctx, 'get_device_state', deviceId, { deviceId }, async () => {
          await this.host.device.requireReadyDevice(deviceId);
          return await this.host.device.getDeviceState(deviceId);
        });
        return jsonTextResult(state, state as unknown as Record<string, unknown>);
      }
    });

    this.register({
      name: 'get_screenshot',
      description:
        'Capture current screen frame from the live mirror stream (zero extra ADB round-trip when mirroring) or ADB screencap fallback, returning a compact MCP-safe inline image plus dimension metadata and filePath.',
      inputSchema: {
        type: 'object',
        required: ['deviceId'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          maxWidth: { type: 'integer', minimum: 240, maximum: 3840, default: DEFAULT_DEVICE_SCREENSHOT_MAX_WIDTH },
          quality: { type: 'number', minimum: 0.1, maximum: 1.0, default: 0.8 },
          inline: {
            type: 'boolean',
            default: true,
            description: 'Include compact inline image block (recommended); full-resolution image is saved to filePath when available'
          }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const maxWidth = typeof args['maxWidth'] === 'number' ? args['maxWidth'] : DEFAULT_DEVICE_SCREENSHOT_MAX_WIDTH;
        const quality = typeof args['quality'] === 'number' ? args['quality'] : 0.8;
        const inline = typeof args['inline'] === 'boolean' ? args['inline'] : true;
        const opts = { maxWidth, quality };
        const img = await this.runTracked(ctx, 'get_screenshot', deviceId, { deviceId, ...opts, inline }, async () => {
          await this.host.device.requireReadyDevice(deviceId);
          const captured = await this.host.device.captureScreenshot(deviceId, opts);
          const opt = await optimizeScreenshot({
            dataBase64: captured.dataBase64,
            mimeType: captured.mimeType,
            widthPx: captured.widthPx,
            heightPx: captured.heightPx,
            maxWidth,
            maxInlineBase64Chars: DEFAULT_MAX_INLINE_BASE64_CHARS,
            quality,
            saveToFile: !captured.filePath,
            filePrefix: `device-${deviceId}`
          });
          return {
            mimeType: opt.mimeType as ScreenshotImage['mimeType'],
            dataBase64: opt.dataBase64,
            widthPx: opt.widthPx ?? captured.widthPx,
            heightPx: opt.heightPx ?? captured.heightPx,
            ...(captured.originalWidthPx || opt.originalWidthPx
              ? { originalWidthPx: captured.originalWidthPx ?? opt.originalWidthPx }
              : {}),
            ...(captured.originalHeightPx || opt.originalHeightPx
              ? { originalHeightPx: captured.originalHeightPx ?? opt.originalHeightPx }
              : {}),
            ...(captured.filePath || opt.filePath ? { filePath: captured.filePath ?? opt.filePath } : {}),
            source: captured.source
          } satisfies ScreenshotImage;
        });
        const meta = {
          widthPx: img.widthPx,
          heightPx: img.heightPx,
          mimeType: img.mimeType,
          ...(img.originalWidthPx ? { originalWidthPx: img.originalWidthPx } : {}),
          ...(img.originalHeightPx ? { originalHeightPx: img.originalHeightPx } : {}),
          ...(img.filePath ? { filePath: img.filePath } : {}),
          source: img.source
        };
        if (!inline && img.filePath) {
          return {
            content: [{ type: 'text', text: JSON.stringify(meta) }],
            structuredContent: meta
          };
        }
        return {
          content: [
            { type: 'image', data: img.dataBase64, mimeType: img.mimeType },
            {
              type: 'text',
              text: JSON.stringify(meta)
            }
          ],
          structuredContent: meta
        };
      }
    });

    this.register({
      name: 'get_ui_tree',
      description:
        'Dump and parse the Android Accessibility / View Hierarchy into a compact JSON tree with elementId, resourceId, text, contentDesc, bounds [x1,y1,x2,y2], and center [cx,cy].',
      inputSchema: {
        type: 'object',
        required: ['deviceId'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          includeNonInteractive: { type: 'boolean', default: false },
          maxDepth: { type: 'integer', minimum: 1, maximum: 64, default: 28 }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const opts = {
          deviceId,
          ...(typeof args['includeNonInteractive'] === 'boolean' ? { includeNonInteractive: args['includeNonInteractive'] } : {}),
          ...(typeof args['maxDepth'] === 'number' ? { maxDepth: args['maxDepth'] } : {})
        };
        const tree = await this.runTracked(ctx, 'get_ui_tree', deviceId, opts, async () => {
          await this.host.device.requireReadyDevice(deviceId);
          return await this.host.device.dumpUiTree(opts);
        });
        return jsonTextResult(tree, tree as unknown as Record<string, unknown>);
      }
    });

    this.register({
      name: 'read_logs',
      description: 'Read recent Android Logcat entries filtered by priority (V/D/I/W/E/F), tag, packageName, or regex.',
      inputSchema: {
        type: 'object',
        required: ['deviceId'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          priority: { type: 'string', enum: ['V', 'D', 'I', 'W', 'E', 'F'] },
          tag: { type: 'string' },
          packageName: { type: 'string' },
          searchRegex: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 1000, default: 100 }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const filter: LogcatFilter = {
          ...(args['priority'] ? { priority: args['priority'] as LogcatPriority } : {}),
          ...(typeof args['tag'] === 'string' ? { tag: args['tag'] } : {}),
          ...(typeof args['packageName'] === 'string' ? { packageName: args['packageName'] } : {}),
          ...(typeof args['searchRegex'] === 'string' ? { searchRegex: args['searchRegex'] } : {}),
          ...(typeof args['limit'] === 'number' ? { limit: args['limit'] } : {})
        };
        const entries = await this.runTracked(ctx, 'read_logs', deviceId, { deviceId, ...filter }, () =>
          this.host.device.readLogs(deviceId, filter)
        );
        return jsonTextResult({ count: entries.length, entries }, { count: entries.length, entries });
      }
    });

    this.register({
      name: 'tap',
      description: 'Tap on the device screen by UI selector (elementId, text, resourceId, contentDesc) OR explicit (x, y) device pixel coordinates.',
      inputSchema: {
        type: 'object',
        required: ['deviceId'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          elementId: { type: 'string' },
          text: { type: 'string' },
          resourceId: { type: 'string' },
          contentDesc: { type: 'string' },
          x: { type: 'number', minimum: 0 },
          y: { type: 'number', minimum: 0 }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const params = {
          deviceId,
          ...(typeof args['elementId'] === 'string' ? { elementId: args['elementId'] } : {}),
          ...(typeof args['text'] === 'string' ? { text: args['text'] } : {}),
          ...(typeof args['resourceId'] === 'string' ? { resourceId: args['resourceId'] } : {}),
          ...(typeof args['contentDesc'] === 'string' ? { contentDesc: args['contentDesc'] } : {}),
          ...(typeof args['x'] === 'number' ? { x: args['x'] } : {}),
          ...(typeof args['y'] === 'number' ? { y: args['y'] } : {})
        };
        const out = await this.runTracked(ctx, 'tap', deviceId, params, async callId => {
          await this.host.device.requireReadyDevice(deviceId);
          const target = await this.resolveCoordinatesOrElement(params);
          await this.enforceDeviceMutationPolicy(callId, ctx, 'tap', deviceId, params, target.node);
          this.emitVisualEffect({
            deviceId,
            kind: 'tap',
            x: target.x,
            y: target.y,
            ...(target.node ? { bounds: target.node.bounds } : {}),
            label: target.node?.text || target.node?.resourceId || `${target.x},${target.y}`,
            durationMs: 650
          });
          await this.host.device.tap(deviceId, target.x, target.y);
          this.host.safetyPolicy.recordStep('tap', params);
          return { x: target.x, y: target.y, ...(target.node ? { matchedElement: target.node } : {}) };
        });
        return jsonTextResult(out, out as Record<string, unknown>);
      }
    });

    this.register({
      name: 'long_press',
      description: 'Press and hold at a UI selector or explicit (x, y) coordinates for durationMs.',
      inputSchema: {
        type: 'object',
        required: ['deviceId'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          elementId: { type: 'string' },
          text: { type: 'string' },
          resourceId: { type: 'string' },
          contentDesc: { type: 'string' },
          x: { type: 'number', minimum: 0 },
          y: { type: 'number', minimum: 0 },
          durationMs: { type: 'integer', minimum: 300, maximum: 10000, default: 750 }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const durationMs = typeof args['durationMs'] === 'number' ? args['durationMs'] : 750;
        const params = {
          deviceId,
          ...(typeof args['elementId'] === 'string' ? { elementId: args['elementId'] } : {}),
          ...(typeof args['text'] === 'string' ? { text: args['text'] } : {}),
          ...(typeof args['resourceId'] === 'string' ? { resourceId: args['resourceId'] } : {}),
          ...(typeof args['contentDesc'] === 'string' ? { contentDesc: args['contentDesc'] } : {}),
          ...(typeof args['x'] === 'number' ? { x: args['x'] } : {}),
          ...(typeof args['y'] === 'number' ? { y: args['y'] } : {}),
          durationMs
        };
        const out = await this.runTracked(ctx, 'long_press', deviceId, params, async callId => {
          await this.host.device.requireReadyDevice(deviceId);
          const target = await this.resolveCoordinatesOrElement(params);
          await this.enforceDeviceMutationPolicy(callId, ctx, 'long_press', deviceId, params, target.node);
          this.emitVisualEffect({
            deviceId,
            kind: 'long_press',
            x: target.x,
            y: target.y,
            ...(target.node ? { bounds: target.node.bounds } : {}),
            label: `hold ${durationMs}ms`,
            durationMs
          });
          await this.host.device.longPress(deviceId, target.x, target.y, durationMs);
          this.host.safetyPolicy.recordStep('long_press', params);
          return { x: target.x, y: target.y, durationMs };
        });
        return jsonTextResult(out, out as Record<string, unknown>);
      }
    });

    this.register({
      name: 'swipe',
      description: 'Perform a smooth swipe gesture from (x1, y1) to (x2, y2) over durationMs.',
      inputSchema: {
        type: 'object',
        required: ['deviceId', 'x1', 'y1', 'x2', 'y2'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          x1: { type: 'number', minimum: 0 },
          y1: { type: 'number', minimum: 0 },
          x2: { type: 'number', minimum: 0 },
          y2: { type: 'number', minimum: 0 },
          durationMs: { type: 'integer', minimum: 50, maximum: 5000, default: 300 }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const gesture: SwipeGesture = {
          deviceId,
          x1: Math.round(Number(args['x1'])),
          y1: Math.round(Number(args['y1'])),
          x2: Math.round(Number(args['x2'])),
          y2: Math.round(Number(args['y2'])),
          durationMs: typeof args['durationMs'] === 'number' ? args['durationMs'] : 300
        };
        const out = await this.runTracked(ctx, 'swipe', deviceId, { ...gesture }, async callId => {
          await this.host.device.requireReadyDevice(deviceId);
          await this.enforceDeviceMutationPolicy(callId, ctx, 'swipe', deviceId, { ...gesture });
          this.emitVisualEffect({
            deviceId,
            kind: 'swipe',
            x: gesture.x1,
            y: gesture.y1,
            x2: gesture.x2,
            y2: gesture.y2,
            label: `swipe ${gesture.durationMs}ms`,
            durationMs: Math.max(600, gesture.durationMs + 250)
          });
          await this.host.device.swipe(gesture);
          this.host.safetyPolicy.recordStep('swipe', { ...gesture });
          return gesture;
        });
        return jsonTextResult(out, out as unknown as Record<string, unknown>);
      }
    });

    this.register({
      name: 'scroll',
      description: 'Scroll in a direction (up, down, left, right) across the screen or within a target UI container.',
      inputSchema: {
        type: 'object',
        required: ['deviceId', 'direction'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
          elementId: { type: 'string' },
          text: { type: 'string' },
          resourceId: { type: 'string' },
          distanceRatio: { type: 'number', minimum: 0.1, maximum: 0.9, default: 0.65 },
          durationMs: { type: 'integer', minimum: 100, maximum: 3000, default: 350 }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const direction = args['direction'] as ScrollDirection;
        const distanceRatio = typeof args['distanceRatio'] === 'number' ? args['distanceRatio'] : 0.65;
        const durationMs = typeof args['durationMs'] === 'number' ? args['durationMs'] : 350;
        const params = {
          deviceId,
          direction,
          ...(typeof args['elementId'] === 'string' ? { elementId: args['elementId'] } : {}),
          ...(typeof args['text'] === 'string' ? { text: args['text'] } : {}),
          ...(typeof args['resourceId'] === 'string' ? { resourceId: args['resourceId'] } : {}),
          distanceRatio,
          durationMs
        };
        const out = await this.runTracked(ctx, 'scroll', deviceId, params, async callId => {
          await this.host.device.requireReadyDevice(deviceId);
          const state = await this.host.device.getDeviceState(deviceId);
          let [x1, y1, x2, y2] = state.activeWindowBounds;
          if (params.elementId || params.text || params.resourceId) {
            const node = await this.host.device.resolveElement(deviceId, {
              ...(params.elementId ? { elementId: params.elementId } : {}),
              ...(params.text ? { text: params.text } : {}),
              ...(params.resourceId ? { resourceId: params.resourceId } : {})
            });
            if (node) [x1, y1, x2, y2] = node.bounds;
          }
          await this.enforceDeviceMutationPolicy(callId, ctx, 'scroll', deviceId, params);

          const w = Math.max(100, x2 - x1);
          const h = Math.max(100, y2 - y1);
          const cx = Math.round(x1 + w / 2);
          const cy = Math.round(y1 + h / 2);
          const dx = Math.round((w * distanceRatio) / 2);
          const dy = Math.round((h * distanceRatio) / 2);

          // Scrolling "down" reveals lower content -> swipe bottom-to-top
          const gesture: SwipeGesture =
            direction === 'down'
              ? { deviceId, x1: cx, y1: cy + dy, x2: cx, y2: cy - dy, durationMs }
              : direction === 'up'
                ? { deviceId, x1: cx, y1: cy - dy, x2: cx, y2: cy + dy, durationMs }
                : direction === 'right'
                  ? { deviceId, x1: cx + dx, y1: cy, x2: cx - dx, y2: cy, durationMs }
                  : { deviceId, x1: cx - dx, y1: cy, x2: cx + dx, y2: cy, durationMs };

          this.emitVisualEffect({
            deviceId,
            kind: 'scroll',
            x: gesture.x1,
            y: gesture.y1,
            x2: gesture.x2,
            y2: gesture.y2,
            label: `scroll ${direction}`,
            durationMs: Math.max(600, durationMs + 250)
          });
          await this.host.device.swipe(gesture);
          this.host.safetyPolicy.recordStep('scroll', params);
          return { direction, gesture };
        });
        return jsonTextResult(out, out as Record<string, unknown>);
      }
    });

    this.register({
      name: 'type_text',
      description: 'Inject text (ASCII or Unicode) into the focused input or a target elementId/resourceId, optionally submitting with Enter.',
      inputSchema: {
        type: 'object',
        required: ['deviceId', 'text'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          text: { type: 'string', minLength: 1 },
          elementId: { type: 'string' },
          resourceId: { type: 'string' },
          submit: { type: 'boolean', default: false }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const text = String(args['text']);
        const submit = typeof args['submit'] === 'boolean' ? args['submit'] : false;
        const params = {
          deviceId,
          text,
          ...(typeof args['elementId'] === 'string' ? { elementId: args['elementId'] } : {}),
          ...(typeof args['resourceId'] === 'string' ? { resourceId: args['resourceId'] } : {}),
          submit
        };
        const out = await this.runTracked(ctx, 'type_text', deviceId, params, async callId => {
          await this.host.device.requireReadyDevice(deviceId);
          let targetNode: UiNode | undefined;
          if (params.elementId || params.resourceId) {
            const node = await this.host.device.resolveElement(deviceId, {
              ...(params.elementId ? { elementId: params.elementId } : {}),
              ...(params.resourceId ? { resourceId: params.resourceId } : {})
            });
            if (!node) throw new UiElementNotFoundError(JSON.stringify(params), { selector: params });
            targetNode = node;
          }
          await this.enforceDeviceMutationPolicy(callId, ctx, 'type_text', deviceId, params, targetNode);

          if (targetNode) {
            await this.host.device.tap(deviceId, targetNode.center[0], targetNode.center[1]);
            await new Promise(r => setTimeout(r, 120));
          }
          this.emitVisualEffect({
            deviceId,
            kind: 'type_text',
            ...(targetNode ? { x: targetNode.center[0], y: targetNode.center[1], bounds: targetNode.bounds } : {}),
            label: `type "${text.slice(0, 24)}${text.length > 24 ? '...' : ''}"`,
            durationMs: 700
          });
          await this.host.device.typeText(deviceId, text, submit);
          this.host.safetyPolicy.recordStep('type_text', params);
          return { typedLength: text.length, submitted: submit };
        });
        return jsonTextResult(out, out as Record<string, unknown>);
      }
    });

    this.register({
      name: 'press_key',
      description: 'Send a hardware or navigation Android keycode.',
      inputSchema: {
        type: 'object',
        required: ['deviceId', 'key'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          key: {
            type: 'string',
            enum: ['HOME', 'BACK', 'RECENTS', 'ENTER', 'DEL', 'VOLUME_UP', 'VOLUME_DOWN', 'TAB']
          }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const key = args['key'] as AndroidKeyCode;
        const out = await this.runTracked(ctx, 'press_key', deviceId, { deviceId, key }, async callId => {
          await this.host.device.requireReadyDevice(deviceId);
          await this.enforceDeviceMutationPolicy(callId, ctx, 'press_key', deviceId, { deviceId, key });
          this.emitVisualEffect({ deviceId, kind: 'highlight_box', label: `key ${key}`, durationMs: 500 });
          await this.host.device.pressAndroidKey(deviceId, key);
          this.host.safetyPolicy.recordStep('press_key', { deviceId, key });
          return { key };
        });
        return jsonTextResult(out, out as Record<string, unknown>);
      }
    });

    this.register({
      name: 'open_url',
      description: 'Open an HTTPS URL or Android deep-link URI on the device via Android Activity Manager.',
      inputSchema: {
        type: 'object',
        required: ['deviceId', 'url'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          url: { type: 'string', minLength: 4 }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const url = String(args['url']);
        const out = await this.runTracked(ctx, 'open_url', deviceId, { deviceId, url }, async callId => {
          await this.host.device.requireReadyDevice(deviceId);
          await this.enforceDeviceMutationPolicy(callId, ctx, 'open_url', deviceId, { deviceId, url });
          await this.host.device.openUrl(deviceId, url);
          this.host.safetyPolicy.recordStep('open_url', { deviceId, url });
          return { opened: url };
        });
        return jsonTextResult(out, out as Record<string, unknown>);
      }
    });

    this.register({
      name: 'manage_app',
      description: 'Manage Android apps: launch, force_stop, clear_data, install_apk, or list_packages.',
      inputSchema: {
        type: 'object',
        required: ['deviceId', 'action'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          action: { type: 'string', enum: ['launch', 'force_stop', 'clear_data', 'install_apk', 'list_packages'] },
          target: { type: 'string', description: 'Package name (for launch/force_stop/clear_data) or local APK path (for install_apk)' }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const action = args['action'] as AppManageAction;
        const target = typeof args['target'] === 'string' ? args['target'] : undefined;
        const out = await this.runTracked(ctx, 'manage_app', deviceId, { deviceId, action, ...(target ? { target } : {}) }, async callId => {
          await this.host.device.requireReadyDevice(deviceId);
          if (action !== 'list_packages') {
            await this.enforceDeviceMutationPolicy(callId, ctx, 'manage_app', deviceId, { deviceId, action, ...(target ? { target } : {}) });
          }
          const result = await this.host.device.manageApp(deviceId, action, target);
          if (action !== 'list_packages') {
            this.host.safetyPolicy.recordStep('manage_app', { deviceId, action, ...(target ? { target } : {}) });
          }
          return { action, result };
        });
        return jsonTextResult(out, out as Record<string, unknown>);
      }
    });

    this.register({
      name: 'wait_for_element',
      description: 'Poll the device UI tree until an element matching elementId, text, resourceId, or contentDesc appears or timeoutMs expires.',
      inputSchema: {
        type: 'object',
        required: ['deviceId'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          elementId: { type: 'string' },
          text: { type: 'string' },
          resourceId: { type: 'string' },
          contentDesc: { type: 'string' },
          timeoutMs: { type: 'integer', minimum: 250, maximum: 60000, default: 10000 },
          pollIntervalMs: { type: 'integer', minimum: 100, maximum: 5000, default: 350 }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const timeoutMs = typeof args['timeoutMs'] === 'number' ? args['timeoutMs'] : 10000;
        const pollIntervalMs = typeof args['pollIntervalMs'] === 'number' ? args['pollIntervalMs'] : 350;
        const selector: UiSelector = {
          ...(typeof args['elementId'] === 'string' ? { elementId: args['elementId'] } : {}),
          ...(typeof args['text'] === 'string' ? { text: args['text'] } : {}),
          ...(typeof args['resourceId'] === 'string' ? { resourceId: args['resourceId'] } : {}),
          ...(typeof args['contentDesc'] === 'string' ? { contentDesc: args['contentDesc'] } : {})
        };
        const out = await this.runTracked(
          ctx,
          'wait_for_element',
          deviceId,
          { deviceId, ...selector, timeoutMs, pollIntervalMs },
          async () => {
            await this.host.device.requireReadyDevice(deviceId);
            if (!selector.elementId && !selector.text && !selector.resourceId && !selector.contentDesc) {
              throw new ValidationError('Provide elementId, text, resourceId, or contentDesc for wait_for_element.');
            }
            const deadline = Date.now() + timeoutMs;
            while (Date.now() <= deadline) {
              this.host.safetyPolicy.assertNotPaused('wait_for_element');
              const found = await this.host.device.resolveElement(deviceId, selector);
              if (found) {
                this.emitVisualEffect({
                  deviceId,
                  kind: 'highlight_box',
                  x: found.center[0],
                  y: found.center[1],
                  bounds: found.bounds,
                  label: found.text || found.resourceId || 'found',
                  durationMs: 700
                });
                return { found: true, node: found };
              }
              await new Promise(r => setTimeout(r, pollIntervalMs));
            }
            throw new UiElementNotFoundError(JSON.stringify(selector), { selector });
          }
        );
        return jsonTextResult(out, out as Record<string, unknown>);
      }
    });

    this.registerReverseTetherTools();
    this.registerApiClientTool();

    // --------------------------------------------------------- Neemo Workspace Tools

    if (this.host.workspace) {
      const ws = this.host.workspace;

      this.register({
        name: 'list_projects',
        description: 'List all discovered workspaces/projects in Neemo with framework, status (running/stopped/error), allocated port, URL, and path.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        execute: async (_args, ctx) => {
          const projects = await this.runTracked(ctx, 'list_projects', undefined, {}, () => ws.listProjects());
          return jsonTextResult({ count: projects.length, projects }, { count: projects.length, projects });
        }
      });

      this.register({
        name: 'get_project',
        description: 'Get full metadata and live status for a single Neemo project by projectId.',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: { projectId: { type: 'string', minLength: 1 } }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const project = await this.runTracked(ctx, 'get_project', undefined, { projectId }, () => ws.getProject(projectId));
          if (!project) throw new ValidationError(`Project "${projectId}" not found.`);
          return jsonTextResult(project, project);
        }
      });

      this.register({
        name: 'ensure_project',
        description:
          'Find or register any workspace/project folder in Neemo (including newly created projects not yet scanned). Scans the path if missing or rescan=true, merges into Neemo without dropping existing projects, syncs live processes, and returns { count, created, projects }.',
        inputSchema: {
          type: 'object',
          required: ['path'],
          additionalProperties: false,
          properties: {
            path: { type: 'string', minLength: 1, description: 'Workspace or project directory path' },
            rescan: { type: 'boolean', default: false, description: 'Rescan the directory even if a matching project already exists' }
          }
        },
        execute: async (args, ctx) => {
          const targetPath = String(args['path']);
          const rescan = typeof args['rescan'] === 'boolean' ? args['rescan'] : false;
          const trackedArgs = { path: targetPath, ...(rescan ? { rescan } : {}) };
          const res = await this.runTracked(ctx, 'ensure_project', undefined, trackedArgs, async () => {
            this.host.safetyPolicy.assertNotPaused('ensure_project');
            if (!ws.ensureProject) {
              throw new ProtocolError('ensure_project is not configured on this Neemo MCP host.');
            }
            this.host.safetyPolicy.recordStep('ensure_project', trackedArgs);
            return await ws.ensureProject(targetPath, rescan);
          });
          return jsonTextResult(res, res);
        }
      });

      this.register({
        name: 'scan_projects',
        description:
          'Rescan the active workspace root (or an explicit rootPath) to discover projects, sync live processes, update Neemo state, and return { count, projects }.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            rootPath: { type: 'string', minLength: 1, description: 'Optional workspace root directory to scan' }
          }
        },
        execute: async (args, ctx) => {
          const rootPath = typeof args['rootPath'] === 'string' && args['rootPath'].trim() ? args['rootPath'].trim() : undefined;
          const trackedArgs = rootPath ? { rootPath } : {};
          const res = await this.runTracked(ctx, 'scan_projects', undefined, trackedArgs, async () => {
            this.host.safetyPolicy.assertNotPaused('scan_projects');
            if (!ws.scanProjects) {
              throw new ProtocolError('scan_projects is not configured on this Neemo MCP host.');
            }
            this.host.safetyPolicy.recordStep('scan_projects', trackedArgs);
            return await ws.scanProjects(rootPath);
          });
          return jsonTextResult(res, res);
        }
      });

      this.register({
        name: 'start_project',
        description:
          'Start a Neemo project dev server on its designated (or override) port. Supports onConflict ("fail", "use_suggested", or "kill_existing") to resolve busy ports directly.',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            port: { type: 'integer', minimum: 1, maximum: 65535 },
            onConflict: {
              type: 'string',
              enum: ['fail', 'use_suggested', 'kill_existing'],
              default: 'fail',
              description:
                'How to handle port conflicts: fail (return conflict + suggestedPort), use_suggested (start on a free suggested port), or kill_existing (stop the process using the port and start).'
            }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const port = typeof args['port'] === 'number' ? args['port'] : undefined;
          const onConflict = (args['onConflict'] as 'fail' | 'use_suggested' | 'kill_existing' | undefined) ?? 'fail';
          const trackedArgs = {
            projectId,
            ...(port !== undefined ? { port } : {}),
            ...(onConflict !== 'fail' ? { onConflict } : {})
          };
          const res = await this.runTracked(ctx, 'start_project', undefined, trackedArgs, () => {
            this.host.safetyPolicy.assertNotPaused('start_project');
            this.host.safetyPolicy.recordStep('start_project', trackedArgs);
            return onConflict !== 'fail' ? ws.startProject(projectId, port, { onConflict }) : ws.startProject(projectId, port);
          });
          return jsonTextResult(res, res as unknown as Record<string, unknown>);
        }
      });

      this.register({
        name: 'stop_project',
        description: 'Stop a running Neemo project dev server cleanly.',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: { projectId: { type: 'string', minLength: 1 } }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const res = await this.runTracked(ctx, 'stop_project', undefined, { projectId }, () => {
            this.host.safetyPolicy.assertNotPaused('stop_project');
            this.host.safetyPolicy.recordStep('stop_project', { projectId });
            return ws.stopProject(projectId);
          });
          return jsonTextResult(res, res as Record<string, unknown>);
        }
      });

      this.register({
        name: 'stop_all_projects',
        description: 'Cleanly stop all running Neemo project dev servers, close their project browsers, and stop all active port forwards.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        execute: async (_args, ctx) => {
          const res = await this.runTracked(ctx, 'stop_all_projects', undefined, {}, async () => {
            this.host.safetyPolicy.assertNotPaused('stop_all_projects');
            this.host.safetyPolicy.recordStep('stop_all_projects', {});
            if (ws.stopAllProjects) {
              return await ws.stopAllProjects();
            }
            return await this.stopAllProjectsFallback(ws);
          });
          return jsonTextResult(res, res);
        }
      });

      this.register({
        name: 'restart_project',
        description: 'Restart a Neemo project dev server.',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: { projectId: { type: 'string', minLength: 1 } }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const res = await this.runTracked(ctx, 'restart_project', undefined, { projectId }, () => {
            this.host.safetyPolicy.assertNotPaused('restart_project');
            this.host.safetyPolicy.recordStep('restart_project', { projectId });
            return ws.restartProject(projectId);
          });
          return jsonTextResult(res, (res && typeof res === 'object' ? res : { result: res }) as Record<string, unknown>);
        }
      });

      this.register({
        name: 'run_only_project',
        description:
          'Ensure only the specified Neemo project runs: stops all other running dev servers and their active port forwards, then starts the target project if it is not already running.',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1, description: 'ID of the single project to run' },
            port: { type: 'integer', minimum: 1, maximum: 65535, description: 'Optional port override' }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const port = typeof args['port'] === 'number' ? args['port'] : undefined;
          const trackedArgs = { projectId, ...(port !== undefined ? { port } : {}) };
          const res = await this.runTracked(ctx, 'run_only_project', undefined, trackedArgs, async () => {
            this.host.safetyPolicy.assertNotPaused('run_only_project');
            this.host.safetyPolicy.recordStep('run_only_project', trackedArgs);
            if (ws.runOnlyProject) {
              return await ws.runOnlyProject(projectId, port);
            }
            return await this.runOnlyProjectFallback(ws, projectId, port);
          });
          return jsonTextResult(res, res);
        }
      });

      this.register({
        name: 'get_project_logs',
        description: 'Read recent dev-server stdout/stderr logs captured by Neemo (optionally filtered by projectId).',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            projectId: { type: 'string' },
            limit: { type: 'integer', minimum: 1, maximum: 500, default: 120 }
          }
        },
        execute: async (args, ctx) => {
          const projectId = typeof args['projectId'] === 'string' && args['projectId'] ? args['projectId'] : undefined;
          const limit = typeof args['limit'] === 'number' ? args['limit'] : 120;
          const logs = await this.runTracked(ctx, 'get_project_logs', undefined, { ...(projectId ? { projectId } : {}), limit }, () =>
            ws.getLogs(projectId, limit)
          );
          return jsonTextResult({ count: logs.length, logs }, { count: logs.length, logs });
        }
      });

      this.register({
        name: 'get_network_requests',
        description:
          'Read captured HTTP/XHR/fetch/WebSocket requests from the project Neemo Browser (Authorization/Cookie/Set-Cookie headers are redacted unless enabled per project).',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const limit = typeof args['limit'] === 'number' ? args['limit'] : 100;
          const payload = await this.runTracked(ctx, 'get_network_requests', undefined, { projectId, limit }, async () => {
            const raw = (await ws.getNetworkRequests(projectId, limit)) as NetworkRequestEntry[];
            const allowSensitive = ws.isSensitiveDataAllowed?.(projectId) ?? false;
            const requests = raw.map(r => redactNetworkEntry(r, allowSensitive));
            return capObjectResponse({ count: requests.length, requests });
          });
          return jsonTextResult(payload, payload);
        }
      });

      this.register({
        name: 'get_network_request_details',
        description: 'Fetch request/response headers and body for a specific captured network request ID.',
        inputSchema: {
          type: 'object',
          required: ['projectId', 'requestId'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            requestId: { type: 'string', minLength: 1 }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const requestId = String(args['requestId']);
          const details = await this.runTracked(ctx, 'get_network_request_details', undefined, { projectId, requestId }, async () => {
            const raw = await ws.getNetworkDetails(projectId, requestId);
            const allowSensitive = ws.isSensitiveDataAllowed?.(projectId) ?? false;
            const obj = raw && typeof raw === 'object' ? redactNetworkDetails(raw as NetworkEntryDetails, allowSensitive) : { details: raw };
            return capObjectResponse(obj as unknown as Record<string, unknown>);
          });
          return jsonTextResult(details, details);
        }
      });

      this.register({
        name: 'get_console_logs',
        description: 'Read captured browser console logs and uncaught exceptions from the project Neemo Browser.',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const limit = typeof args['limit'] === 'number' ? args['limit'] : 100;
          const payload = await this.runTracked(ctx, 'get_console_logs', undefined, { projectId, limit }, async () => {
            const entries = await ws.getConsoleLogs(projectId, limit);
            return capObjectResponse({ count: entries.length, entries });
          });
          return jsonTextResult(payload, payload);
        }
      });

      this.register({
        name: 'open_project_browser',
        description: 'Open or focus Neemo’s instrumented Chromium browser for a running project.',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            url: { type: 'string' }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const url = typeof args['url'] === 'string' && args['url'] ? args['url'] : undefined;
          const res = await this.runTracked(ctx, 'open_project_browser', undefined, { projectId, ...(url ? { url } : {}) }, () =>
            ws.openBrowser(projectId, url)
          );
          return jsonTextResult(res, res);
        }
      });

      this.register({
        name: 'close_project_browser',
        description: 'Close Neemo’s instrumented Chromium browser for a projectId.',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1 }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const res = await this.runTracked(ctx, 'close_project_browser', undefined, { projectId }, async () => {
            this.host.safetyPolicy.assertNotPaused('close_project_browser');
            if (!ws.closeBrowser) {
              throw new ProtocolError('close_project_browser is not configured on this Neemo MCP host.');
            }
            this.host.safetyPolicy.recordStep('close_project_browser', { projectId });
            return await ws.closeBrowser(projectId);
          });
          return jsonTextResult(res, res);
        }
      });

      this.register({
        name: 'reload_project_browser',
        description: 'Reload Neemo’s instrumented Chromium browser for a projectId.',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            hard: { type: 'boolean', default: false, description: 'Reload bypassing cache when true' }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const hard = typeof args['hard'] === 'boolean' ? args['hard'] : false;
          const trackedArgs = { projectId, ...(hard ? { hard } : {}) };
          const res = await this.runTracked(ctx, 'reload_project_browser', undefined, trackedArgs, async () => {
            this.host.safetyPolicy.assertNotPaused('reload_project_browser');
            if (!ws.reloadBrowser) {
              throw new ProtocolError('reload_project_browser is not configured on this Neemo MCP host.');
            }
            this.host.safetyPolicy.recordStep('reload_project_browser', trackedArgs);
            return await ws.reloadBrowser(projectId, hard, ctx.clientName);
          });
          return jsonTextResult(res, res);
        }
      });

      this.register({
        name: 'list_port_forwards',
        description: 'List active localhost, LAN, or public dev-tunnel port forwards managed by Neemo.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        execute: async (_args, ctx) => {
          const forwards = await this.runTracked(ctx, 'list_port_forwards', undefined, {}, () => ws.listPortForwards());
          return jsonTextResult({ forwards }, { forwards });
        }
      });

      this.register({
        name: 'start_port_forward',
        description:
          'Start a localhost, LAN, or public tunnel port forward for a running project. For mode "public", returns needsSignIn with verificationUri and userCode immediately if GitHub sign-in is required instead of blocking.',
        inputSchema: {
          type: 'object',
          required: ['projectId', 'mode'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            mode: { type: 'string', enum: ['localhost', 'lan', 'public'] }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const mode = args['mode'] as 'localhost' | 'lan' | 'public';
          const res = await this.runTracked(ctx, 'start_port_forward', undefined, { projectId, mode }, async () => {
            this.host.safetyPolicy.assertNotPaused('start_port_forward');
            const raw = await ws.startPortForward(projectId, mode);
            return mode === 'public' ? sanitizeTunnelPayload(raw) : raw;
          });
          const structured = (res && typeof res === 'object' ? res : { result: res }) as Record<string, unknown>;
          return jsonTextResult(res, structured);
        }
      });

      this.register({
        name: 'stop_port_forward',
        description: 'Stop an active port forward for a project.',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: { projectId: { type: 'string', minLength: 1 } }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const success = await this.runTracked(ctx, 'stop_port_forward', undefined, { projectId }, () => {
            this.host.safetyPolicy.assertNotPaused('stop_port_forward');
            return ws.stopPortForward(projectId);
          });
          return jsonTextResult({ success }, { success });
        }
      });

      this.register({
        name: 'get_tunnel_status',
        description:
          'Get the current dev tunnel and GitHub sign-in status for public links (returns signedIn, needsSignIn, and any active verificationUri/userCode without tokens or raw CLI output).',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            refresh: { type: 'boolean', description: 'When true, queries the tunnel CLI for the latest account status' }
          }
        },
        execute: async (args, ctx) => {
          const refresh = typeof args['refresh'] === 'boolean' ? args['refresh'] : undefined;
          const res = await this.runTracked(
            ctx,
            'get_tunnel_status',
            undefined,
            refresh !== undefined ? { refresh } : {},
            async () => {
              if (!ws.getTunnelStatus) {
                throw new ProtocolError('Tunnel status service is not configured on this Neemo MCP host.');
              }
              return sanitizeTunnelPayload(await ws.getTunnelStatus(refresh));
            }
          );
          return jsonTextResult(res, res);
        }
      });

      this.register({
        name: 'start_tunnel_sign_in',
        description:
          'Start GitHub device-code sign-in for public dev tunnels and return verificationUri and userCode immediately without blocking for completion.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        execute: async (_args, ctx) => {
          const res = await this.runTracked(ctx, 'start_tunnel_sign_in', undefined, {}, async () => {
            this.host.safetyPolicy.assertNotPaused('start_tunnel_sign_in');
            if (!ws.startTunnelSignIn) {
              throw new ProtocolError('Tunnel sign-in service is not configured on this Neemo MCP host.');
            }
            return sanitizeTunnelPayload(await ws.startTunnelSignIn());
          });
          return jsonTextResult(res, res);
        }
      });

      this.register({
        name: 'cancel_tunnel_sign_in',
        description: 'Cancel an active or pending GitHub device-code tunnel sign-in.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        execute: async (_args, ctx) => {
          const res = await this.runTracked(ctx, 'cancel_tunnel_sign_in', undefined, {}, async () => {
            this.host.safetyPolicy.assertNotPaused('cancel_tunnel_sign_in');
            if (!ws.cancelTunnelSignIn) {
              throw new ProtocolError('Tunnel sign-in service is not configured on this Neemo MCP host.');
            }
            return sanitizeTunnelPayload(await ws.cancelTunnelSignIn());
          });
          return jsonTextResult(res, res);
        }
      });

      this.register({
        name: 'run_on_device',
        description: 'Build and launch a mobile project (React Native / Expo / Flutter) onto a connected Android device.',
        inputSchema: {
          type: 'object',
          required: ['projectId', 'deviceId'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            deviceId: { type: 'string', minLength: 1 }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const deviceId = String(args['deviceId']);
          const res = await this.runTracked(ctx, 'run_on_device', deviceId, { projectId, deviceId }, () => {
            this.host.safetyPolicy.assertNotPaused('run_on_device');
            this.host.safetyPolicy.recordStep('run_on_device', { projectId, deviceId });
            return ws.runOnDevice(projectId, deviceId);
          });
          return jsonTextResult(res, (res && typeof res === 'object' ? res : { result: res }) as Record<string, unknown>);
        }
      });

      this.register({
        name: 'mobile_dev_action',
        description: 'Trigger a React Native / Metro / WebView developer action on a running mobile project (reload, dev-menu, devtools, inspect-webview).',
        inputSchema: {
          type: 'object',
          required: ['projectId', 'action'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            action: { type: 'string', enum: ['reload', 'dev-menu', 'devtools', 'inspect-webview'] }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const action = args['action'] as MobileDevAction;
          const res = await this.runTracked(ctx, 'mobile_dev_action', undefined, { projectId, action }, () => {
            this.host.safetyPolicy.assertNotPaused('mobile_dev_action');
            this.host.safetyPolicy.recordStep('mobile_dev_action', { projectId, action });
            return ws.devAction(projectId, action);
          });
          return jsonTextResult(res, (res && typeof res === 'object' ? res : { result: res }) as Record<string, unknown>);
        }
      });
    }

    this.registerWebViewTools();
  }

  private registerApiClientTool(): void {
    this.register({
      name: 'api_request',
      description:
        "Send an HTTP request through Neemo's API Client (from Neemo itself: no CORS, every header incl. Authorization/Cookie goes out as written) and return status, headers, timing and body. Pass a pasted cURL command (bash, cmd or PowerShell quoting, -H/-d/--data-raw/-F/-u/-b…) or url + method/headers/body. A body longer than maxChars is saved in full to a local file (bodyFile, JSON pretty-printed) and only its start is returned: read or grep that file instead of sending the request again.",
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          curl: { type: 'string', minLength: 1, description: 'A cURL command, as copied from DevTools/Postman/Bruno' },
          url: { type: 'string', minLength: 1, description: 'Used when curl is not given' },
          method: { type: 'string', minLength: 1, default: 'GET' },
          headers: { type: 'object', description: 'Header name → value' },
          body: { type: 'string', description: 'Raw request body (JSON is sent as application/json)' },
          maxChars: { type: 'integer', minimum: 0, maximum: 200_000, default: 20_000, description: 'Body characters returned inline' }
        }
      },
      execute: async (args, ctx) => {
        let req: ApiRequestSpec;
        let warnings: string[] = [];
        if (typeof args['curl'] === 'string') {
          ({ request: req, warnings } = parseCurl(args['curl']));
        } else if (typeof args['url'] === 'string') {
          req = emptyRequest();
          req.url = args['url'];
          req.method = typeof args['method'] === 'string' ? args['method'].toUpperCase() : 'GET';
          const headers = (args['headers'] ?? {}) as Record<string, unknown>;
          req.headers = Object.entries(headers).map(([k, v]) => kv(k, String(v)));
          if (typeof args['body'] === 'string') {
            req.bodyMode = 'raw';
            req.rawBody = args['body'];
            req.rawLanguage = isJson(args['body']) ? 'json' : 'text';
          }
        } else {
          throw new ValidationError('Pass either curl or url.');
        }
        if (!req.url.trim()) throw new ValidationError('The request has no URL.');
        const maxChars = typeof args['maxChars'] === 'number' ? args['maxChars'] : 20_000;

        // Only method + URL path are recorded: query strings and headers often carry tokens.
        const recorded = { method: req.method, url: req.url.split(/[?#]/)[0] };
        const payload = await this.runTracked(ctx, 'api_request', undefined, recorded, async callId => {
          const res = await ApiClientService.send(crypto.randomUUID(), req);
          const contentType = res.headers.find(([k]) => k === 'content-type')?.[1] ?? '';
          let text = res.bodyEncoding === 'text' ? res.body : '';
          if (text && isJson(text) && text.length > maxChars) text = JSON.stringify(JSON.parse(text), null, 2);
          let bodyFile: string | undefined;
          if (res.bodyEncoding === 'base64' || text.length > maxChars) {
            // shortcut: files stay in %TEMP%\neemo-api until Windows cleans temp; add pruning if they pile up.
            const dir = join(tmpdir(), 'neemo-api');
            await mkdir(dir, { recursive: true });
            const ext = res.bodyEncoding === 'base64' ? 'bin' : /json/i.test(contentType) || isJson(text) ? 'json' : 'txt';
            bodyFile = join(dir, `${callId}.${ext}`);
            await writeFile(bodyFile, res.bodyEncoding === 'base64' ? Buffer.from(res.body, 'base64') : text);
          }
          return {
            status: res.status,
            statusText: res.statusText,
            timeMs: res.timeMs,
            sizeBytes: res.sizeBytes,
            url: res.url,
            redirected: res.redirected,
            contentType,
            ...(res.error ? { error: res.error } : {}),
            ...(warnings.length ? { warnings } : {}),
            ...(res.truncated ? { note: 'Response was over 20 MB; only the first 20 MB were kept.' } : {}),
            ...(bodyFile ? { bodyFile } : {}),
            bodyChars: text.length,
            bodyTruncated: text.length > maxChars,
            body: res.bodyEncoding === 'base64' ? '(binary body, see bodyFile)' : text.slice(0, maxChars),
            headers: Object.fromEntries(res.headers)
          };
        });
        return jsonTextResult(payload, payload as Record<string, unknown>);
      }
    });
  }

  private registerReverseTetherTools(): void {
    const reverseTetherLimitsText = REVERSE_TETHER_LIMITS.join(' ');

    this.register({
      name: 'start_reverse_tether',
      description:
        `Share the PC's internet connection with a USB-connected Android device over adb reverse via a 127.0.0.1-only HTTP + HTTPS CONNECT proxy (defaults to port 8888), reading and saving the device's current global http_proxy setting before pointing it at the proxy. Refuses wifi and emulator devices. Limits: ${reverseTetherLimitsText}`,
      inputSchema: {
        type: 'object',
        required: ['deviceId'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1, description: 'USB-connected Android device serial ID' },
          port: { type: 'integer', minimum: 1, maximum: 65535, description: 'Optional local loopback proxy port (defaults to 8888 or next free port)' }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const port = typeof args['port'] === 'number' ? args['port'] : undefined;
        const trackedArgs = { deviceId, ...(port !== undefined ? { port } : {}) };
        const res = await this.runTracked(ctx, 'start_reverse_tether', deviceId, trackedArgs, async () => {
          this.host.safetyPolicy.assertNotPaused('start_reverse_tether');
          if (!this.host.reverseTether) {
            throw new ProtocolError('USB reverse tethering service is not configured on this Neemo MCP host.');
          }
          this.host.safetyPolicy.recordStep('start_reverse_tether', trackedArgs);
          return await this.host.reverseTether.start(deviceId, port);
        });
        return jsonTextResult(res, res as unknown as Record<string, unknown>);
      }
    });

    this.register({
      name: 'stop_reverse_tether',
      description:
        'Stop USB reverse tethering for a device: restores the saved previous global http_proxy value (:0 if it was null), removes the adb reverse tunnel, and stops the proxy if no other device is using it.',
      inputSchema: {
        type: 'object',
        required: ['deviceId'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1, description: 'Android device serial ID' }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const res = await this.runTracked(ctx, 'stop_reverse_tether', deviceId, { deviceId }, async () => {
          this.host.safetyPolicy.assertNotPaused('stop_reverse_tether');
          if (!this.host.reverseTether) {
            throw new ProtocolError('USB reverse tethering service is not configured on this Neemo MCP host.');
          }
          this.host.safetyPolicy.recordStep('stop_reverse_tether', { deviceId });
          return await this.host.reverseTether.stop(deviceId);
        });
        return jsonTextResult(res, res as unknown as Record<string, unknown>);
      }
    });

    this.register({
      name: 'get_reverse_tether_status',
      description:
        `Get USB reverse tethering status: proxy running state, 127.0.0.1 port, active devices, byte and connection counts, pending crash-recovery sessions, and the global http_proxy setting currently on the device. Limits: ${reverseTetherLimitsText}`,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1, description: 'Optional Android device serial ID to inspect its live global http_proxy setting' }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = typeof args['deviceId'] === 'string' && args['deviceId'].trim() ? args['deviceId'].trim() : undefined;
        const trackedArgs = deviceId ? { deviceId } : {};
        const res = await this.runTracked(ctx, 'get_reverse_tether_status', deviceId, trackedArgs, async () => {
          if (!this.host.reverseTether) {
            throw new ProtocolError('USB reverse tethering service is not configured on this Neemo MCP host.');
          }
          return await this.host.reverseTether.getStatus(deviceId);
        });
        return jsonTextResult(res, res as unknown as Record<string, unknown>);
      }
    });
  }

  private async runOnlyProjectFallback(
    ws: NonNullable<McpToolHost['workspace']>,
    projectId: string,
    port?: number
  ): Promise<Record<string, unknown>> {
    const projects = await ws.listProjects();
    const target = projects.find(p => p['id'] === projectId);
    if (!target) {
      throw new ValidationError(`Project "${projectId}" not found.`);
    }

    const stoppedForwardProjectIds: string[] = [];
    const forwards = await ws.listPortForwards();
    for (const fwd of forwards) {
      if (!fwd || typeof fwd !== 'object') continue;
      const rec = fwd as Record<string, unknown>;
      const fid = typeof rec['projectId'] === 'string' ? rec['projectId'] : '';
      const active = rec['isActive'] !== false;
      if (fid && fid !== projectId && active) {
        if (await ws.stopPortForward(fid)) stoppedForwardProjectIds.push(fid);
      }
    }

    const stoppedProjectIds: string[] = [];
    for (const proj of projects) {
      const pid = typeof proj['id'] === 'string' ? proj['id'] : '';
      const status = proj['status'];
      const procPid = proj['pid'];
      if (
        pid &&
        pid !== projectId &&
        (status === 'running' || status === 'starting' || status === 'stopping' || Boolean(procPid))
      ) {
        const res = await ws.stopProject(pid);
        if (res.success) stoppedProjectIds.push(pid);
      }
    }

    const targetStatus = target['status'];
    const currentPort = typeof target['allocatedPort'] === 'number' ? target['allocatedPort'] : undefined;
    const currentPid = typeof target['pid'] === 'number' ? target['pid'] : undefined;
    const targetRunning = targetStatus === 'running' || targetStatus === 'starting';

    if (targetRunning && (port === undefined || port === currentPort)) {
      return {
        success: true,
        projectId,
        ...(currentPort !== undefined ? { port: currentPort } : {}),
        ...(currentPid !== undefined ? { pid: currentPid } : {}),
        alreadyRunning: true,
        stoppedProjectIds,
        stoppedForwardProjectIds
      };
    }

    if (targetRunning && port !== undefined && port !== currentPort) {
      await ws.stopPortForward(projectId).catch(() => false);
      await ws.stopProject(projectId);
    }

    const startRes = await ws.startProject(projectId, port);
    return {
      ...startRes,
      projectId,
      stoppedProjectIds,
      stoppedForwardProjectIds
    };
  }

  private async stopAllProjectsFallback(ws: NonNullable<McpToolHost['workspace']>): Promise<Record<string, unknown>> {
    const stoppedForwardProjectIds: string[] = [];
    const forwards = await ws.listPortForwards();
    for (const fwd of forwards) {
      if (!fwd || typeof fwd !== 'object') continue;
      const rec = fwd as Record<string, unknown>;
      const fid = typeof rec['projectId'] === 'string' ? rec['projectId'] : '';
      const active = rec['isActive'] !== false;
      if (fid && active) {
        if (await ws.stopPortForward(fid)) stoppedForwardProjectIds.push(fid);
      }
    }

    const stoppedProjectIds: string[] = [];
    const projects = await ws.listProjects();
    for (const proj of projects) {
      const pid = typeof proj['id'] === 'string' ? proj['id'] : '';
      const status = proj['status'];
      const procPid = proj['pid'];
      if (pid && (status === 'running' || status === 'starting' || status === 'stopping' || Boolean(procPid))) {
        const res = await ws.stopProject(pid);
        if (res.success) stoppedProjectIds.push(pid);
      }
    }

    return {
      success: true,
      count: stoppedProjectIds.length,
      stoppedProjectIds,
      stoppedForwardProjectIds
    };
  }

  private requireWebViewHost() {
    if (!this.host.webview) {
      throw new ProtocolError('WebView inspection service is not configured on this Neemo MCP host.');
    }
    return this.host.webview;
  }

  private extractTargetSelector(args: Record<string, unknown>): TargetSelectorInput {
    const deviceId = typeof args['deviceId'] === 'string' && args['deviceId'].trim() ? args['deviceId'].trim() : undefined;
    const targetId = typeof args['targetId'] === 'string' && args['targetId'].trim() ? args['targetId'].trim() : undefined;
    const projectId = typeof args['projectId'] === 'string' && args['projectId'].trim() ? args['projectId'].trim() : undefined;
    if (Boolean(deviceId) === Boolean(projectId)) {
      throw new ValidationError('Provide either deviceId (Android WebView) or projectId (Neemo desktop browser), and not both.');
    }
    if (projectId && targetId) {
      throw new ValidationError('targetId cannot be used together with projectId.');
    }
    return {
      ...(deviceId ? { deviceId } : {}),
      ...(targetId ? { targetId } : {}),
      ...(projectId ? { projectId } : {})
    };
  }

  private async enforceWebViewMutationPolicy(
    callId: string,
    ctx: McpInvocationContext,
    toolName: string,
    selector: TargetSelectorInput,
    argumentsJson: Record<string, unknown>
  ): Promise<void> {
    this.host.safetyPolicy.assertNotPaused(toolName);
    const wv = this.requireWebViewHost();
    const peek = (await wv.peekTargetPolicyContext?.(selector).catch(() => null)) ?? {
      ...(selector.projectId ? { projectId: selector.projectId } : {}),
      foregroundPackage: ''
    };
    await this.host.safetyPolicy.enforceMutationAllowed({
      toolName,
      callId,
      deviceId: selector.deviceId ?? `desktop-browser:${selector.projectId ?? 'unknown'}`,
      clientName: ctx.clientName,
      foregroundPackage: peek.foregroundPackage,
      ...(peek.packageName ? { packageName: peek.packageName } : {}),
      ...(peek.projectId ? { projectId: peek.projectId } : {}),
      argumentsJson
    });
  }

  private registerWebViewTools(): void {
    const targetProps: Record<string, JsonSchemaProperty> = {
      deviceId: { type: 'string', minLength: 1, description: 'Android device serial (for inspecting an Android WebView)' },
      targetId: { type: 'string', minLength: 1, description: 'Optional WebView targetId from list_webviews; defaults to visible page of foreground app' },
      projectId: { type: 'string', minLength: 1, description: 'Neemo project ID (to inspect Neemo desktop browser instead of a phone)' }
    };

    this.register({
      name: 'list_webviews',
      description:
        'Discover debuggable Android WebView sockets on a device, map each to its package and PID, forward to a local port (reused across calls), and list pages from /json (targetId, url, title, attached, visible). Only attaches to Neemo-registered apps or debug builds.',
      inputSchema: {
        type: 'object',
        required: ['deviceId'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1, description: 'Target Android device serial or host:port ID' }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const res = await this.runTracked(ctx, 'list_webviews', deviceId, { deviceId }, () =>
          this.requireWebViewHost().listWebViews(deviceId)
        );
        return jsonTextResult(res, res as unknown as Record<string, unknown>);
      }
    });

    this.register({
      name: 'webview_eval',
      description:
        'Evaluate JavaScript inside an Android WebView or Neemo desktop browser tab via CDP Runtime.evaluate (returnByValue) with timeout + Runtime.terminateExecution guard.',
      inputSchema: {
        type: 'object',
        required: ['expression'],
        additionalProperties: false,
        properties: {
          ...targetProps,
          expression: { type: 'string', minLength: 1, description: 'JavaScript expression or IIFE to evaluate in the page' },
          awaitPromise: { type: 'boolean', default: false, description: 'Await if the expression returns a Promise' },
          timeoutMs: { type: 'integer', minimum: 100, maximum: 30000, default: 10000, description: 'Execution timeout in ms (max 30000)' },
          intent: AGENT_INTENT_PROP
        }
      },
      execute: async (args, ctx) => {
        const selector = this.extractTargetSelector(args);
        const expression = String(args['expression']);
        const awaitPromise = typeof args['awaitPromise'] === 'boolean' ? args['awaitPromise'] : false;
        const timeoutMs = typeof args['timeoutMs'] === 'number' ? args['timeoutMs'] : 10000;
        const trackedArgs = { ...selector, expression, awaitPromise, timeoutMs };
        const res = await this.runTracked(ctx, 'webview_eval', selector.deviceId, trackedArgs, async callId => {
          await this.enforceWebViewMutationPolicy(callId, ctx, 'webview_eval', selector, trackedArgs);
          return await this.requireWebViewHost().eval({ ...selector, expression, awaitPromise, timeoutMs, agentName: ctx.clientName, intent: optionalIntent(args) });
        });
        return jsonTextResult(res, res);
      }
    });

    this.register({
      name: 'webview_click',
      description:
        'Click an element matching a CSS selector or at viewport CSS (x, y) coordinates using real Chromium pointer/mouse input in Neemo desktop browser (with DOM fallback on Android WebViews).',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...targetProps,
          selector: { type: 'string', minLength: 1, description: 'CSS selector of the element to click (supports open Shadow DOM)' },
          x: { type: 'number', description: 'Optional viewport CSS X coordinate when clicking by position' },
          y: { type: 'number', description: 'Optional viewport CSS Y coordinate when clicking by position' },
          intent: AGENT_INTENT_PROP
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const selector = typeof args['selector'] === 'string' && args['selector'].trim() ? args['selector'].trim() : undefined;
        const hasX = typeof args['x'] === 'number' && Number.isFinite(args['x']);
        const hasY = typeof args['y'] === 'number' && Number.isFinite(args['y']);
        if (!selector && !(hasX && hasY)) {
          throw new ValidationError('Provide either a non-empty CSS selector or both finite (x, y) coordinates for webview_click.');
        }
        const trackedArgs = {
          ...target,
          ...(selector ? { selector } : {}),
          ...(hasX && hasY ? { x: Number(args['x']), y: Number(args['y']) } : {})
        };
        const res = await this.runTracked(ctx, 'webview_click', target.deviceId, trackedArgs, async callId => {
          await this.enforceWebViewMutationPolicy(callId, ctx, 'webview_click', target, trackedArgs);
          const wv = this.requireWebViewHost();
          if (!wv.click) {
            throw new ProtocolError('webview_click is not configured on this Neemo MCP host.');
          }
          this.host.safetyPolicy.recordStep('webview_click', trackedArgs);
          return await wv.click({
            ...target,
            ...(selector ? { selector } : {}),
            ...(hasX && hasY ? { x: Number(args['x']), y: Number(args['y']) } : {}),
            agentName: ctx.clientName,
            intent: optionalIntent(args)
          });
        });
        return jsonTextResult(res, res);
      }
    });

    this.register({
      name: 'webview_scroll',
      description:
        'Scroll the page or a scrollable container (optionally matching a CSS selector or at viewport coordinates) using real mouse-wheel events with scrollable-container fallback.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...targetProps,
          selector: { type: 'string', minLength: 1, description: 'Optional CSS selector of the scrollable container or target area' },
          x: { type: 'number', description: 'Optional viewport CSS X coordinate at which to scroll' },
          y: { type: 'number', description: 'Optional viewport CSS Y coordinate at which to scroll' },
          direction: {
            type: 'string',
            enum: ['up', 'down', 'left', 'right'],
            default: 'down',
            description: 'Scroll direction when deltaX/deltaY are not explicitly given'
          },
          amount: {
            type: 'integer',
            minimum: 1,
            maximum: 5000,
            default: 480,
            description: 'Scroll distance in CSS pixels (default 480)'
          },
          deltaX: { type: 'number', description: 'Explicit horizontal wheel delta in CSS pixels (positive scrolls right)' },
          deltaY: { type: 'number', description: 'Explicit vertical wheel delta in CSS pixels (positive scrolls down)' },
          intent: AGENT_INTENT_PROP
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const selector = typeof args['selector'] === 'string' && args['selector'].trim() ? args['selector'].trim() : undefined;
        const hasX = typeof args['x'] === 'number' && Number.isFinite(args['x']);
        const hasY = typeof args['y'] === 'number' && Number.isFinite(args['y']);
        const direction = typeof args['direction'] === 'string' ? (args['direction'] as 'up' | 'down' | 'left' | 'right') : undefined;
        const amount = typeof args['amount'] === 'number' ? args['amount'] : undefined;
        const deltaX = typeof args['deltaX'] === 'number' && Number.isFinite(args['deltaX']) ? Number(args['deltaX']) : undefined;
        const deltaY = typeof args['deltaY'] === 'number' && Number.isFinite(args['deltaY']) ? Number(args['deltaY']) : undefined;
        const trackedArgs = {
          ...target,
          ...(selector ? { selector } : {}),
          ...(hasX && hasY ? { x: Number(args['x']), y: Number(args['y']) } : {}),
          ...(direction ? { direction } : {}),
          ...(amount !== undefined ? { amount } : {}),
          ...(deltaX !== undefined ? { deltaX } : {}),
          ...(deltaY !== undefined ? { deltaY } : {})
        };
        const res = await this.runTracked(ctx, 'webview_scroll', target.deviceId, trackedArgs, async callId => {
          await this.enforceWebViewMutationPolicy(callId, ctx, 'webview_scroll', target, trackedArgs);
          const wv = this.requireWebViewHost();
          if (!wv.scroll) {
            throw new ProtocolError('webview_scroll is not configured on this Neemo MCP host.');
          }
          this.host.safetyPolicy.recordStep('webview_scroll', trackedArgs);
          return await wv.scroll({
            ...target,
            ...(selector ? { selector } : {}),
            ...(hasX && hasY ? { x: Number(args['x']), y: Number(args['y']) } : {}),
            ...(direction ? { direction } : {}),
            ...(amount !== undefined ? { amount } : {}),
            ...(deltaX !== undefined ? { deltaX } : {}),
            ...(deltaY !== undefined ? { deltaY } : {}),
            agentName: ctx.clientName,
            intent: optionalIntent(args)
          });
        });
        return jsonTextResult(res, res);
      }
    });

    this.register({
      name: 'webview_type',
      description:
        'Focus an input, textarea, select, or contentEditable element matching a CSS selector, set its value natively (React/Angular-compatible), dispatch input/change events, and optionally clear first or submit.',
      inputSchema: {
        type: 'object',
        required: ['selector', 'text'],
        additionalProperties: false,
        properties: {
          ...targetProps,
          selector: { type: 'string', minLength: 1, description: 'CSS selector of the target input/textarea/editable element' },
          intent: AGENT_INTENT_PROP,
          text: { type: 'string', description: 'Text to type into the element' },
          clear: { type: 'boolean', default: true, description: 'Clear existing value before typing (default true)' },
          submit: { type: 'boolean', default: false, description: 'Dispatch Enter key events and submit the enclosing form when true' }
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const selector = String(args['selector']);
        const text = String(args['text']);
        const clear = typeof args['clear'] === 'boolean' ? args['clear'] : true;
        const submit = typeof args['submit'] === 'boolean' ? args['submit'] : false;
        const trackedArgs = { ...target, selector, text, clear, submit };
        const res = await this.runTracked(ctx, 'webview_type', target.deviceId, trackedArgs, async callId => {
          await this.enforceWebViewMutationPolicy(callId, ctx, 'webview_type', target, trackedArgs);
          const wv = this.requireWebViewHost();
          if (!wv.type) {
            throw new ProtocolError('webview_type is not configured on this Neemo MCP host.');
          }
          this.host.safetyPolicy.recordStep('webview_type', trackedArgs);
          return await wv.type({ ...target, selector, text, clear, submit, agentName: ctx.clientName, intent: optionalIntent(args) });
        });
        return jsonTextResult(res, res);
      }
    });

    this.register({
      name: 'webview_wait_for',
      description:
        'Read-only poll until an element matching a CSS selector exists (and is visible by default) in an Android WebView or Neemo desktop browser tab, or timeoutMs expires.',
      inputSchema: {
        type: 'object',
        required: ['selector'],
        additionalProperties: false,
        properties: {
          ...targetProps,
          selector: { type: 'string', minLength: 1, description: 'CSS selector to wait for' },
          timeoutMs: { type: 'integer', minimum: 100, maximum: 60000, default: 10000, description: 'Maximum wait duration in ms (default 10000)' },
          visible: { type: 'boolean', default: true, description: 'Require the matched element to be visible (default true)' },
          pollIntervalMs: { type: 'integer', minimum: 50, maximum: 2000, default: 200, description: 'Poll interval in ms (default 200)' }
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const selector = String(args['selector']);
        const timeoutMs = typeof args['timeoutMs'] === 'number' ? args['timeoutMs'] : 10000;
        const visible = typeof args['visible'] === 'boolean' ? args['visible'] : true;
        const pollIntervalMs = typeof args['pollIntervalMs'] === 'number' ? args['pollIntervalMs'] : 200;
        const trackedArgs = { ...target, selector, timeoutMs, visible, pollIntervalMs };
        const res = await this.runTracked(ctx, 'webview_wait_for', target.deviceId, trackedArgs, async () => {
          const wv = this.requireWebViewHost();
          if (!wv.waitFor) {
            throw new ProtocolError('webview_wait_for is not configured on this Neemo MCP host.');
          }
          return await wv.waitFor({
            ...target,
            selector,
            timeoutMs,
            visible,
            pollIntervalMs,
            assertActive: () => this.host.safetyPolicy.assertNotPaused('webview_wait_for')
          });
        });
        return jsonTextResult(res, res);
      }
    });

    this.register({
      name: 'webview_query',
      description:
        'Query DOM elements by CSS selector and return tag, id, classes, bounding rect, scrollTop/scrollHeight/clientHeight, and computed CSS properties.',
      inputSchema: {
        type: 'object',
        required: ['selector'],
        additionalProperties: false,
        properties: {
          ...targetProps,
          selector: { type: 'string', minLength: 1, description: 'CSS selector to match elements' },
          properties: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            description: 'Computed CSS property names (defaults to display, position, overflow-x/y, height, min/max-height, flex, background-color)'
          },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 }
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const selector = String(args['selector']);
        const properties = Array.isArray(args['properties']) ? args['properties'].map(String) : undefined;
        const limit = typeof args['limit'] === 'number' ? args['limit'] : 20;
        const trackedArgs = { ...target, selector, ...(properties ? { properties } : {}), limit };
        const res = await this.runTracked(ctx, 'webview_query', target.deviceId, trackedArgs, () =>
          this.requireWebViewHost().query({ ...target, selector, ...(properties ? { properties } : {}), limit })
        );
        return jsonTextResult(res, res);
      }
    });

    this.register({
      name: 'webview_ancestors',
      description:
        'Inspect the first element matching a CSS selector and every ancestor up to <html> (including scroll metrics and computed layout/overflow styles) to diagnose clipping and scroll containers.',
      inputSchema: {
        type: 'object',
        required: ['selector'],
        additionalProperties: false,
        properties: {
          ...targetProps,
          selector: { type: 'string', minLength: 1, description: 'CSS selector for the target element' },
          properties: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            description: 'Computed CSS property names to inspect at each ancestor'
          }
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const selector = String(args['selector']);
        const properties = Array.isArray(args['properties']) ? args['properties'].map(String) : undefined;
        const trackedArgs = { ...target, selector, ...(properties ? { properties } : {}) };
        const res = await this.runTracked(ctx, 'webview_ancestors', target.deviceId, trackedArgs, () =>
          this.requireWebViewHost().ancestors({ ...target, selector, ...(properties ? { properties } : {}) })
        );
        return jsonTextResult(res, res);
      }
    });

    this.register({
      name: 'webview_matched_styles',
      description:
        'Return CSS.getMatchedStylesForNode in cascade order: origin, stylesheet URL, @media/@layer, matching selector + specificity, declarations (with !important flags), and winning declaration.',
      inputSchema: {
        type: 'object',
        required: ['selector'],
        additionalProperties: false,
        properties: {
          ...targetProps,
          selector: { type: 'string', minLength: 1, description: 'CSS selector for the target element' },
          property: { type: 'string', minLength: 1, description: 'Optional CSS property name to filter declarations and identify the winner' }
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const selector = String(args['selector']);
        const property = typeof args['property'] === 'string' && args['property'].trim() ? args['property'].trim() : undefined;
        const trackedArgs = { ...target, selector, ...(property ? { property } : {}) };
        const res = await this.runTracked(ctx, 'webview_matched_styles', target.deviceId, trackedArgs, () =>
          this.requireWebViewHost().matchedStyles({ ...target, selector, ...(property ? { property } : {}) })
        );
        return jsonTextResult(res, res);
      }
    });

    this.register({
      name: 'webview_focus_state',
      description:
        'Return document.activeElement (tag, classes, rect), visualViewport height vs window.innerHeight, and Android soft-keyboard state (dumpsys input_method mInputShown).',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...targetProps
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const res = await this.runTracked(ctx, 'webview_focus_state', target.deviceId, { ...target }, () =>
          this.requireWebViewHost().focusState(target)
        );
        return jsonTextResult(res, res);
      }
    });

    this.register({
      name: 'webview_navigate',
      description:
        'Navigate the WebView or desktop browser: pass `path` for SPA in-app navigation (history.pushState + popstate / optional __NEEMO_NAVIGATE__ hook) without a full reload, or `url` for a full page load.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...targetProps,
          url: { type: 'string', minLength: 1, description: 'Full URL for a full page load via Page.navigate' },
          path: { type: 'string', minLength: 1, description: 'In-app route path (e.g. "/orders/123") for SPA navigation without full reload' },
          intent: AGENT_INTENT_PROP
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const url = typeof args['url'] === 'string' ? args['url'] : undefined;
        const routePath = typeof args['path'] === 'string' ? args['path'] : undefined;
        const trackedArgs = { ...target, ...(url !== undefined ? { url } : {}), ...(routePath !== undefined ? { path: routePath } : {}) };
        const res = await this.runTracked(ctx, 'webview_navigate', target.deviceId, trackedArgs, async callId => {
          await this.enforceWebViewMutationPolicy(callId, ctx, 'webview_navigate', target, trackedArgs);
          return await this.requireWebViewHost().navigate({ ...target, ...(url !== undefined ? { url } : {}), ...(routePath !== undefined ? { path: routePath } : {}), agentName: ctx.clientName, intent: optionalIntent(args) });
        });
        return jsonTextResult(res, res);
      }
    });

    this.register({
      name: 'webview_screenshot',
      description:
        'Capture a screenshot of an Android WebView or Neemo desktop browser tab, returning a compact MCP-safe inline image (default JPEG maxWidth 1280) plus full-res filePath.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...targetProps,
          selector: { type: 'string', minLength: 1, description: 'Optional CSS selector to clip screenshot to an element' },
          fullPage: { type: 'boolean', default: false, description: 'Capture full scrollable content height/width when true' },
          format: { type: 'string', enum: ['png', 'jpeg', 'webp'], default: 'jpeg' },
          quality: { type: 'integer', minimum: 1, maximum: 100, default: 78, description: 'Compression quality (1-100) for jpeg/webp' },
          maxWidth: { type: 'integer', minimum: 240, maximum: 3840, default: DEFAULT_DESKTOP_SCREENSHOT_MAX_WIDTH },
          inline: {
            type: 'boolean',
            default: true,
            description: 'Include compact inline image block (recommended); full-resolution image is saved to filePath when available'
          }
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const selector = typeof args['selector'] === 'string' && args['selector'].trim() ? args['selector'].trim() : undefined;
        const fullPage = typeof args['fullPage'] === 'boolean' ? args['fullPage'] : false;
        const format = (args['format'] as 'png' | 'jpeg' | 'webp' | undefined) ?? 'jpeg';
        const quality = typeof args['quality'] === 'number' ? args['quality'] : format === 'png' ? undefined : 78;
        const maxWidth = typeof args['maxWidth'] === 'number' ? args['maxWidth'] : DEFAULT_DESKTOP_SCREENSHOT_MAX_WIDTH;
        const inline = typeof args['inline'] === 'boolean' ? args['inline'] : true;
        const trackedArgs = {
          ...target,
          ...(selector ? { selector } : {}),
          fullPage,
          format,
          ...(quality !== undefined ? { quality } : {}),
          maxWidth,
          inline
        };
        const shot = await this.runTracked(ctx, 'webview_screenshot', target.deviceId, trackedArgs, async () => {
          const captured = await this.requireWebViewHost().screenshot({
            ...target,
            ...(selector ? { selector } : {}),
            fullPage,
            format,
            ...(quality !== undefined ? { quality } : {}),
            maxWidth,
            maxInlineBase64Chars: DEFAULT_MAX_INLINE_BASE64_CHARS
          });
          const hasSavedFile = typeof captured.metadata?.['filePath'] === 'string';
          const needsPostOptimize = !hasSavedFile || captured.dataBase64.length > DEFAULT_MAX_INLINE_BASE64_CHARS;
          if (!needsPostOptimize) return captured;
          const opt = await optimizeScreenshot({
            dataBase64: captured.dataBase64,
            mimeType: captured.mimeType,
            widthPx: typeof captured.metadata?.['widthPx'] === 'number' ? Number(captured.metadata['widthPx']) : undefined,
            heightPx: typeof captured.metadata?.['heightPx'] === 'number' ? Number(captured.metadata['heightPx']) : undefined,
            maxWidth,
            maxInlineBase64Chars: DEFAULT_MAX_INLINE_BASE64_CHARS,
            quality,
            saveToFile: !hasSavedFile,
            filePrefix: target.projectId ? `browser-${target.projectId}` : `wv-${target.deviceId ?? 'device'}`
          });
          return {
            dataBase64: opt.dataBase64,
            mimeType: opt.mimeType as 'image/png' | 'image/jpeg' | 'image/webp',
            metadata: {
              ...captured.metadata,
              mimeType: opt.mimeType,
              ...(opt.widthPx ? { widthPx: opt.widthPx } : {}),
              ...(opt.heightPx ? { heightPx: opt.heightPx } : {}),
              ...(opt.filePath ? { filePath: opt.filePath } : {}),
              ...(opt.inlineOptimized ? { inlineOptimized: true, originalBytes: opt.originalBytes, inlineBytes: opt.inlineBytes } : {})
            }
          };
        });
        const hasFile = typeof shot.metadata?.['filePath'] === 'string';
        if (!inline && hasFile) {
          return {
            content: [{ type: 'text', text: JSON.stringify(shot.metadata) }],
            structuredContent: shot.metadata
          };
        }
        return {
          content: [
            { type: 'image', data: shot.dataBase64, mimeType: shot.mimeType },
            { type: 'text', text: JSON.stringify(shot.metadata) }
          ],
          structuredContent: shot.metadata
        };
      }
    });

    this.register({
      name: 'webview_console',
      description:
        'Read console logs and exceptions (Runtime.consoleAPICalled, Log.entryAdded, Runtime.exceptionThrown) buffered since the WebView or desktop browser target was first attached.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...targetProps,
          limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
          level: { type: 'string', enum: ['verbose', 'info', 'warning', 'error'] }
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const limit = typeof args['limit'] === 'number' ? args['limit'] : 100;
        const level = typeof args['level'] === 'string' ? (args['level'] as ConsoleLevel) : undefined;
        const trackedArgs = { ...target, limit, ...(level ? { level } : {}) };
        const res = await this.runTracked(ctx, 'webview_console', target.deviceId, trackedArgs, () =>
          this.requireWebViewHost().getConsole({ ...target, limit, ...(level ? { level } : {}) })
        );
        return jsonTextResult(res, res);
      }
    });

    this.register({
      name: 'webview_network',
      description:
        'Read network requests (Network.*) buffered since the WebView or desktop browser target was first attached, with Authorization/Cookie/Set-Cookie headers redacted unless allowed per project.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...targetProps,
          limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
          requestId: { type: 'string', minLength: 1, description: 'Optional request ID or entry ID to inspect full request/response details' }
        }
      },
      execute: async (args, ctx) => {
        const target = this.extractTargetSelector(args);
        const limit = typeof args['limit'] === 'number' ? args['limit'] : 100;
        const requestId = typeof args['requestId'] === 'string' && args['requestId'].trim() ? args['requestId'].trim() : undefined;
        const trackedArgs = { ...target, limit, ...(requestId ? { requestId } : {}) };
        const res = await this.runTracked(ctx, 'webview_network', target.deviceId, trackedArgs, () =>
          this.requireWebViewHost().getNetwork({ ...target, limit, ...(requestId ? { requestId } : {}) })
        );
        return jsonTextResult(res, res);
      }
    });
  }
}

export function newEffectId(): string {
  return crypto.randomUUID();
}
