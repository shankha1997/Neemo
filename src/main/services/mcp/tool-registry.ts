import crypto from 'crypto';
import {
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
import type { MobileDevAction, StartProjectResult } from '../../../shared/types';
import { AgentSafetyPolicyEngine } from '../mirror/agent-safety-policy';
import type { McpInvocationContext } from './mcp-protocol-handler';
import { validateAgainstSchema, type JsonObjectSchema } from './schema-validator';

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
  readonly workspace?: {
    readonly listProjects: () => Promise<readonly Record<string, unknown>[]>;
    readonly getProject: (projectId: string) => Promise<Record<string, unknown> | null>;
    readonly startProject: (projectId: string, port?: number) => Promise<StartProjectResult>;
    readonly stopProject: (projectId: string) => Promise<{ readonly success: boolean; readonly error?: string }>;
    readonly restartProject: (projectId: string) => Promise<unknown>;
    readonly getLogs: (projectId?: string, limit?: number) => Promise<readonly unknown[]>;
    readonly getNetworkRequests: (projectId: string, limit?: number) => Promise<readonly unknown[]>;
    readonly getNetworkDetails: (projectId: string, requestId: string) => Promise<unknown>;
    readonly getConsoleLogs: (projectId: string, limit?: number) => Promise<readonly unknown[]>;
    readonly openBrowser: (projectId: string, url?: string) => Promise<Record<string, unknown>>;
    readonly listPortForwards: () => Promise<readonly unknown[]>;
    readonly startPortForward: (projectId: string, mode: 'localhost' | 'lan' | 'public') => Promise<unknown>;
    readonly stopPortForward: (projectId: string) => Promise<boolean>;
    readonly runOnDevice: (projectId: string, serial: string) => Promise<unknown>;
    readonly devAction: (projectId: string, action: MobileDevAction) => Promise<unknown>;
  };
}

function jsonTextResult(data: unknown, structured?: Record<string, unknown>): McpToolExecutionResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(structured ? { structuredContent: structured } : {})
  };
}

function summarizeResult(res: unknown): string {
  if (typeof res === 'string') return res.slice(0, 140);
  if (Array.isArray(res)) return `Array(${res.length})`;
  if (res && typeof res === 'object') {
    const str = JSON.stringify(res);
    return str.length > 140 ? `${str.slice(0, 137)}...` : str;
  }
  return String(res ?? 'ok');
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
        'Capture current screen frame from the live mirror stream (zero extra ADB round-trip when mirroring) or ADB screencap fallback, returning an image plus dimension metadata.',
      inputSchema: {
        type: 'object',
        required: ['deviceId'],
        additionalProperties: false,
        properties: {
          deviceId: { type: 'string', minLength: 1 },
          maxWidth: { type: 'integer', minimum: 240, maximum: 3840, default: 1080 },
          quality: { type: 'number', minimum: 0.1, maximum: 1.0, default: 0.85 }
        }
      },
      execute: async (args, ctx) => {
        const deviceId = String(args['deviceId']);
        const opts = {
          ...(typeof args['maxWidth'] === 'number' ? { maxWidth: args['maxWidth'] } : {}),
          ...(typeof args['quality'] === 'number' ? { quality: args['quality'] } : {})
        };
        const img = await this.runTracked(ctx, 'get_screenshot', deviceId, { deviceId, ...opts }, async () => {
          await this.host.device.requireReadyDevice(deviceId);
          return await this.host.device.captureScreenshot(deviceId, opts);
        });
        return {
          content: [
            { type: 'image', data: img.dataBase64, mimeType: img.mimeType },
            {
              type: 'text',
              text: JSON.stringify({
                widthPx: img.widthPx,
                heightPx: img.heightPx,
                mimeType: img.mimeType,
                source: img.source
              })
            }
          ],
          structuredContent: {
            widthPx: img.widthPx,
            heightPx: img.heightPx,
            mimeType: img.mimeType,
            source: img.source
          }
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
        name: 'start_project',
        description: 'Start a Neemo project dev server on its designated (or override) port.',
        inputSchema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: false,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            port: { type: 'integer', minimum: 1, maximum: 65535 }
          }
        },
        execute: async (args, ctx) => {
          const projectId = String(args['projectId']);
          const port = typeof args['port'] === 'number' ? args['port'] : undefined;
          const res = await this.runTracked(ctx, 'start_project', undefined, { projectId, ...(port ? { port } : {}) }, () => {
            this.host.safetyPolicy.assertNotPaused('start_project');
            this.host.safetyPolicy.recordStep('start_project', { projectId, ...(port ? { port } : {}) });
            return ws.startProject(projectId, port);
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
        description: 'Read captured HTTP/XHR/fetch/WebSocket requests from the project Neemo Browser.',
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
          const requests = await this.runTracked(ctx, 'get_network_requests', undefined, { projectId, limit }, () =>
            ws.getNetworkRequests(projectId, limit)
          );
          return jsonTextResult({ count: requests.length, requests }, { count: requests.length, requests });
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
          const details = await this.runTracked(ctx, 'get_network_request_details', undefined, { projectId, requestId }, () =>
            ws.getNetworkDetails(projectId, requestId)
          );
          return jsonTextResult(details, (details && typeof details === 'object' ? details : { details }) as Record<string, unknown>);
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
          const entries = await this.runTracked(ctx, 'get_console_logs', undefined, { projectId, limit }, () =>
            ws.getConsoleLogs(projectId, limit)
          );
          return jsonTextResult({ count: entries.length, entries }, { count: entries.length, entries });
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
        description: 'Start a localhost, LAN, or public tunnel port forward for a running project.',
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
          const res = await this.runTracked(ctx, 'start_port_forward', undefined, { projectId, mode }, () => {
            this.host.safetyPolicy.assertNotPaused('start_port_forward');
            return ws.startPortForward(projectId, mode);
          });
          return jsonTextResult(res, (res && typeof res === 'object' ? res : { result: res }) as Record<string, unknown>);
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
  }
}

export function newEffectId(): string {
  return crypto.randomUUID();
}
