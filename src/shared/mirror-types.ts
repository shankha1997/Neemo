import type { McpToolAllowRule } from './types';

// Pure domain types, errors, and invariants for Device Mirror & MCP agent control.
// Ported and adapted from the standalone Device Mirror project (@mirror/core-domain).

export type VideoCodec = 'h265' | 'av1' | 'h264';
export type AudioCodec = 'opus' | 'aac' | 'raw';

export type MirrorConnectionType = 'usb' | 'wifi' | 'emulator';
export type MirrorDeviceOrientation = 0 | 90 | 180 | 270;

export interface MirrorDisplayResolution {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly densityDpi: number;
  readonly refreshRateHz: number;
  readonly supportedRefreshRatesHz: readonly number[];
}

export interface MirrorBatteryInfo {
  readonly levelPercent: number;
  readonly temperatureCelsius: number;
  readonly charging: boolean;
}

export interface MirrorDeviceStateSnapshot {
  readonly deviceId: string;
  readonly foregroundPackage: string;
  readonly foregroundActivity: string;
  readonly orientation: MirrorDeviceOrientation;
  readonly battery: MirrorBatteryInfo;
  readonly activeWindowBounds: readonly [number, number, number, number];
  readonly display: MirrorDisplayResolution;
}

export interface MirrorDeviceInfo {
  readonly id: string;
  readonly serial: string;
  readonly model: string;
  readonly manufacturer: string;
  readonly androidVersion: string;
  readonly sdkLevel: number;
  readonly connectionType: MirrorConnectionType;
  readonly status: 'connected' | 'unauthorized' | 'offline' | 'disconnected';
  readonly ipAddress?: string;
  readonly adbPort?: number;
  readonly display: MirrorDisplayResolution;
  readonly orientation: MirrorDeviceOrientation;
  readonly battery?: MirrorBatteryInfo;
  readonly foregroundPackage?: string;
  readonly foregroundActivity?: string;
  readonly isMirroring: boolean;
}

/**
 * HARD INVARIANT:
 * Physical device screen MUST stay ON and awake during the entire mirroring session.
 * `stayAwake` is locked to `true`, `turnScreenOff` is locked to `false`, and
 * `powerOffOnClose` is locked to `false`.
 */
export interface StreamPowerPolicy {
  readonly stayAwake: true;
  readonly turnScreenOff: false;
  readonly powerOffOnClose: false;
}

export const IMMUTABLE_SCREEN_ALWAYS_ON_POLICY: StreamPowerPolicy = Object.freeze({
  stayAwake: true,
  turnScreenOff: false,
  powerOffOnClose: false
});

export interface VirtualDisplaySpec {
  readonly displayId?: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly densityDpi: number;
  readonly launchPackage?: string;
  readonly displayName: string;
}

export interface MirrorSessionConfig {
  readonly deviceId: string;
  readonly maxSize: number;
  readonly targetFps: number;
  readonly bitrateMbps: number;
  readonly codec: VideoCodec;
  readonly audioEnabled: boolean;
  readonly audioVolume: number;
  readonly showTouches: boolean;
  readonly virtualDisplay?: VirtualDisplaySpec;
  readonly powerPolicy: StreamPowerPolicy;
}

export interface MirrorSessionConfigInput {
  readonly deviceId: string;
  readonly maxSize?: number;
  readonly targetFps?: number;
  readonly bitrateMbps?: number;
  readonly codec?: VideoCodec;
  readonly audioEnabled?: boolean;
  readonly audioVolume?: number;
  readonly showTouches?: boolean;
  readonly virtualDisplay?: VirtualDisplaySpec;
  readonly powerPolicy?: {
    readonly stayAwake?: boolean;
    readonly turnScreenOff?: boolean;
    readonly powerOffOnClose?: boolean;
  };
}

export interface StreamMetrics {
  readonly deviceId: string;
  readonly sessionId: string;
  readonly codec: VideoCodec;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly fps: number;
  readonly decodeLatencyMs: number;
  readonly e2eLatencyEstimateMs: number;
  readonly bitrateMbps: number;
  readonly jitterMs: number;
  readonly rttMs: number;
  readonly droppedFrames: number;
  readonly keyframeCount: number;
  readonly connectionType: MirrorConnectionType;
  readonly timestampMs: number;
}

export interface EncodedMediaPacket {
  readonly kind: 'video' | 'audio';
  readonly codec: VideoCodec | AudioCodec;
  readonly ptsUs: bigint;
  readonly isConfig: boolean;
  readonly isKeyFrame: boolean;
  readonly captureTimestampMs: number;
  readonly data: Uint8Array;
}

export type StreamSessionStatus = 'starting' | 'active' | 'reconfiguring' | 'stopped' | 'error';

export interface StreamSessionState {
  readonly sessionId: string;
  readonly deviceId: string;
  readonly status: StreamSessionStatus;
  readonly config: MirrorSessionConfig;
  readonly startedAtMs: number;
  readonly virtualDisplayId?: number;
  readonly errorMessage?: string;
}

export type TouchAction = 'down' | 'move' | 'up' | 'cancel';

export type AndroidKeyCode =
  | 'HOME'
  | 'BACK'
  | 'RECENTS'
  | 'ENTER'
  | 'DEL'
  | 'VOLUME_UP'
  | 'VOLUME_DOWN'
  | 'TAB'
  | 'ESCAPE'
  | 'DPAD_UP'
  | 'DPAD_DOWN'
  | 'DPAD_LEFT'
  | 'DPAD_RIGHT'
  | 'APP_SWITCH'
  | 'WAKEUP';

export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

export interface TouchInputCommand {
  readonly deviceId: string;
  readonly action: TouchAction;
  readonly pointerId: number;
  readonly xPx: number;
  readonly yPx: number;
  readonly screenWidthPx: number;
  readonly screenHeightPx: number;
  readonly pressure: number;
}

export interface ScrollInputCommand {
  readonly deviceId: string;
  readonly xPx: number;
  readonly yPx: number;
  readonly screenWidthPx: number;
  readonly screenHeightPx: number;
  readonly hScroll: number;
  readonly vScroll: number;
}

export interface KeyInputCommand {
  readonly deviceId: string;
  readonly action: 'down' | 'up';
  readonly keyCode: number;
  readonly repeat: number;
  readonly metaState: number;
}

export interface SwipeGesture {
  readonly deviceId: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly durationMs: number;
}

export type UiBounds = readonly [number, number, number, number];
export type UiPoint = readonly [number, number];

export interface UiNode {
  readonly elementId: string;
  readonly resourceId: string;
  readonly text: string;
  readonly contentDesc: string;
  readonly className: string;
  readonly packageName: string;
  readonly clickable: boolean;
  readonly scrollable: boolean;
  readonly focused: boolean;
  readonly enabled: boolean;
  readonly checked: boolean;
  readonly bounds: UiBounds;
  readonly center: UiPoint;
  readonly children: readonly UiNode[];
}

export interface UiTreeSnapshot {
  readonly deviceId: string;
  readonly capturedAtMs: number;
  readonly root: UiNode | null;
  readonly flatNodes: readonly UiNode[];
  readonly totalRawNodes: number;
  readonly prunedNodes: number;
}

export interface UiSelector {
  readonly elementId?: string;
  readonly text?: string;
  readonly resourceId?: string;
  readonly contentDesc?: string;
  readonly exactMatch?: boolean;
}

export interface UiTreeQuery {
  readonly deviceId: string;
  readonly includeNonInteractive?: boolean;
  readonly maxDepth?: number;
}

export type LogcatPriority = 'V' | 'D' | 'I' | 'W' | 'E' | 'F';

export interface LogcatEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly pid: number;
  readonly tid: number;
  readonly priority: LogcatPriority;
  readonly tag: string;
  readonly message: string;
  readonly packageName?: string;
}

export interface LogcatFilter {
  readonly priority?: LogcatPriority;
  readonly tag?: string;
  readonly packageName?: string;
  readonly searchRegex?: string;
  readonly limit?: number;
}

export interface ScreenshotImage {
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  readonly dataBase64: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly source: 'live_mirror' | 'adb_screencap';
  readonly filePath?: string;
  readonly originalWidthPx?: number;
  readonly originalHeightPx?: number;
}

export interface TransferResult {
  readonly transferId: string;
  readonly deviceId: string;
  readonly kind: 'apk_install' | 'push' | 'pull';
  readonly localPath: string;
  readonly remotePath: string;
  readonly bytesTransferred: number;
  readonly totalBytes: number;
  readonly percent: number;
  readonly status: 'queued' | 'in_progress' | 'completed' | 'failed';
  readonly message?: string;
}

export type AppManageAction = 'launch' | 'force_stop' | 'clear_data' | 'install_apk' | 'list_packages';

export type AgentVisualEffectKind = 'tap' | 'long_press' | 'swipe' | 'type_text' | 'scroll' | 'highlight_box';

export interface AgentVisualEffect {
  readonly effectId: string;
  readonly deviceId: string;
  readonly kind: AgentVisualEffectKind;
  readonly x?: number;
  readonly y?: number;
  readonly x2?: number;
  readonly y2?: number;
  readonly bounds?: UiBounds;
  readonly label?: string;
  readonly durationMs: number;
  readonly createdAtMs: number;
}

export type McpToolCallStatus =
  | 'pending_approval'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'rejected_paused'
  | 'rejected_denied';

export interface McpToolInvocationRecord {
  readonly callId: string;
  readonly clientName: string;
  readonly protocolVersion: string;
  readonly toolName: string;
  readonly deviceId?: string;
  readonly argumentsJson: Record<string, unknown>;
  readonly resultSummary?: string;
  readonly errorMessage?: string;
  readonly status: McpToolCallStatus;
  readonly durationMs: number;
  readonly timestampMs: number;
}

export type SensitiveReason =
  | 'otp'
  | 'payment_upi'
  | 'banking'
  | 'system_settings'
  | 'password_field'
  | 'custom_keyword';

export interface AgentApprovalRequest {
  readonly approvalId: string;
  readonly callId: string;
  readonly deviceId: string;
  readonly toolName: string;
  readonly action?: string;
  readonly packageName?: string;
  readonly projectId?: string;
  readonly clientName: string;
  readonly foregroundPackage: string;
  readonly reason: SensitiveReason;
  readonly matchedDetail: string;
  readonly argumentsJson: Record<string, unknown>;
  readonly createdAtMs: number;
  readonly timeoutMs: number;
}

export interface RecordedAgentStep {
  readonly stepIndex: number;
  readonly toolName: string;
  readonly argumentsJson: Record<string, unknown>;
  readonly delayFromPrevMs: number;
  readonly timestampMs: number;
}

export interface AgentPolicyState {
  readonly paused: boolean;
  readonly sensitiveGateEnabled: boolean;
  readonly alwaysAllowReadOnly: boolean;
  readonly allowedTools: readonly string[];
  readonly allowRules: readonly McpToolAllowRule[];
  readonly sensitivePackages: readonly string[];
  readonly sensitiveKeywords: readonly string[];
  readonly recordingActive: boolean;
  readonly recordedStepsCount: number;
}

export type SupportedIdeClient = 'antigravity' | 'claude-code' | 'cursor' | 'grok-build' | 'vscode';

export type GlobalClientMcpStatus = 'configured' | 'stale' | 'missing' | 'error';
export type GlobalClientInstructionsStatus = 'installed' | 'stale' | 'missing';
export type GlobalClientInstallStatus = 'installed' | 'updated' | 'already_present' | 'error';

export interface IdeClientConfigSpec {
  readonly id: SupportedIdeClient;
  readonly displayName: string;
  readonly globalPath: string;
  readonly windowsGlobalPath?: string;
  readonly unixGlobalPath?: string;
  readonly workspacePath?: string;
  readonly legacyWorkspacePath?: string;
  readonly instructionsPath?: string;
  readonly supportsGlobalInstall?: boolean;
  readonly httpConfigJson: string;
  readonly stdioConfigJson: string;
  readonly tomlConfig?: string;
  readonly legacyHttpConfigJson?: string;
  readonly legacyStdioConfigJson?: string;
  readonly cliCommand?: string;
  readonly cliCommandStdio?: string;
  readonly notes: string;
}

export interface CursorGlobalInstallResult {
  readonly success: boolean;
  readonly status: 'installed' | 'updated' | 'already_present' | 'error';
  readonly path: string;
  readonly changed: boolean;
  readonly message?: string;
  readonly error?: string;
}

export interface GlobalClientInstallResult {
  readonly clientId: SupportedIdeClient;
  readonly displayName: string;
  readonly success: boolean;
  readonly status: GlobalClientInstallStatus;
  readonly mcpConfigPath: string;
  readonly mcpChanged: boolean;
  readonly mcpStatus: GlobalClientMcpStatus;
  readonly instructionsPath: string;
  readonly instructionsStatus: GlobalClientInstructionsStatus;
  readonly instructionsChanged: boolean;
  /** Neemo's tools pre-approved in the client's permission file (Claude Code, Cursor CLI); 'unsupported' elsewhere. */
  readonly toolPermissionStatus?: GlobalClientToolPermissionStatus;
  readonly toolPermissionPath?: string;
  readonly changed: boolean;
  readonly message?: string;
  readonly error?: string;
}

export type GlobalClientToolPermissionStatus = 'added' | 'present' | 'missing' | 'denied_by_user' | 'unsupported' | 'skipped' | 'error';

export interface GlobalClientDetectionStatus {
  readonly clientId: SupportedIdeClient;
  readonly displayName: string;
  readonly detected: boolean;
  readonly mcpConfigPath: string;
  readonly mcpStatus: GlobalClientMcpStatus;
  readonly toolPermissionStatus?: GlobalClientToolPermissionStatus;
  readonly instructionsPath: string;
  readonly instructionsStatus: GlobalClientInstructionsStatus;
  readonly details?: string;
}

export interface GlobalAllClientsInstallResult {
  readonly success: boolean;
  readonly results: readonly GlobalClientInstallResult[];
  readonly installedCount: number;
  readonly updatedCount: number;
  readonly alreadyPresentCount: number;
  readonly errorCount: number;
  readonly clientsStatus: readonly GlobalClientDetectionStatus[];
}

export interface McpServerStatus {
  readonly enabled: boolean;
  readonly running: boolean;
  readonly error?: string;
  readonly port: number;
  readonly url: string;
  readonly hasToken: boolean;
  readonly activeSessions: number;
  readonly toolCount: number;
  readonly policy: AgentPolicyState;
  readonly configs: readonly IdeClientConfigSpec[];
  readonly clientsStatus?: readonly GlobalClientDetectionStatus[];
}

export interface LiveSnapshotRequest {
  readonly requestId: string;
  readonly deviceId: string;
  readonly maxWidth?: number;
  readonly quality?: number;
}

export interface LiveSnapshotReply {
  readonly requestId: string;
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  readonly widthPx: number;
  readonly heightPx: number;
  readonly dataBase64: string | null;
}

// ------------------------------------------------------------------ errors & policy helpers

export type MirrorDomainErrorCode =
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_UNAUTHORIZED'
  | 'DEVICE_OFFLINE'
  | 'STREAM_INVARIANT_VIOLATION'
  | 'STREAM_ERROR'
  | 'UI_ELEMENT_NOT_FOUND'
  | 'AGENT_PAUSED'
  | 'AGENT_APPROVAL_DENIED'
  | 'AGENT_APPROVAL_TIMEOUT'
  | 'VALIDATION_ERROR'
  | 'PROTOCOL_ERROR';

export class MirrorDomainError extends Error {
  public readonly code: MirrorDomainErrorCode;
  public readonly recoverable: boolean;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: MirrorDomainErrorCode,
    message: string,
    options?: { recoverable?: boolean; details?: Record<string, unknown>; cause?: unknown }
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.recoverable = options?.recoverable ?? false;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }
}

export class DeviceNotFoundError extends MirrorDomainError {
  constructor(deviceId: string) {
    super('DEVICE_NOT_FOUND', `Device "${deviceId}" is not connected or could not be found.`, {
      recoverable: true,
      details: { deviceId }
    });
  }
}

export class DeviceUnauthorizedError extends MirrorDomainError {
  constructor(deviceId: string) {
    super(
      'DEVICE_UNAUTHORIZED',
      `Device "${deviceId}" is unauthorized. Accept the USB debugging prompt on the physical phone screen.`,
      { recoverable: true, details: { deviceId } }
    );
  }
}

export class DeviceOfflineError extends MirrorDomainError {
  constructor(deviceId: string) {
    super('DEVICE_OFFLINE', `Device "${deviceId}" is offline.`, {
      recoverable: true,
      details: { deviceId }
    });
  }
}

export class StreamInvariantViolationError extends MirrorDomainError {
  constructor(reason: string, details?: Record<string, unknown>) {
    super(
      'STREAM_INVARIANT_VIOLATION',
      `Physical screen always-on invariant violated: ${reason}`,
      { recoverable: false, ...(details ? { details } : {}) }
    );
  }
}

export class StreamError extends MirrorDomainError {
  constructor(message: string, details?: Record<string, unknown>, cause?: unknown) {
    super('STREAM_ERROR', message, {
      recoverable: true,
      ...(details ? { details } : {}),
      ...(cause !== undefined ? { cause } : {})
    });
  }
}

export class UiElementNotFoundError extends MirrorDomainError {
  constructor(description: string, details?: Record<string, unknown>) {
    super('UI_ELEMENT_NOT_FOUND', `UI element not found: ${description}`, {
      recoverable: true,
      ...(details ? { details } : {})
    });
  }
}

export class AgentPausedError extends MirrorDomainError {
  constructor(toolName: string) {
    super(
      'AGENT_PAUSED',
      `MCP tool "${toolName}" rejected because the Agent Kill Switch / Pause mode is active.`,
      { recoverable: true, details: { toolName } }
    );
  }
}

export class AgentApprovalDeniedError extends MirrorDomainError {
  constructor(toolName: string, reason: string) {
    super(
      'AGENT_APPROVAL_DENIED',
      `MCP tool "${toolName}" denied by user safety gate (${reason}).`,
      { recoverable: true, details: { toolName, reason } }
    );
  }
}

export class AgentApprovalTimeoutError extends MirrorDomainError {
  constructor(
    toolName: string,
    timeoutMs: number,
    context?: { readonly action?: string; readonly packageName?: string; readonly projectId?: string }
  ) {
    const toolLabel = context?.action ? `${toolName}:${context.action}` : toolName;
    const scopeLabel = context?.packageName
      ? ` for "${context.packageName}"`
      : context?.projectId
        ? ` for project "${context.projectId}"`
        : '';
    super(
      'AGENT_APPROVAL_TIMEOUT',
      `MCP tool "${toolName}"${scopeLabel} timed out waiting for user approval after ${timeoutMs}ms. ` +
        `To run without prompting, allow "${toolLabel}"${scopeLabel} in Neemo Settings > AI Tools & MCP Server > Tool Allow List (` +
        `mcpAllowRules / mcpAllowedTools)` +
        `${context?.projectId || context?.packageName ? ', or in Project Settings > MCP Tool Permissions' : ''}` +
        `, or disable "Sensitive Screen Gate" (sensitiveGateEnabled) in AI Agents.`,
      {
        recoverable: true,
        details: {
          toolName,
          timeoutMs,
          ...(context?.action ? { action: context.action } : {}),
          ...(context?.packageName ? { packageName: context.packageName } : {}),
          ...(context?.projectId ? { projectId: context.projectId } : {}),
          settingsToChange: ['mcpAllowRules', 'mcpAllowedTools', 'sensitiveGateEnabled']
        }
      }
    );
  }
}

export class ValidationError extends MirrorDomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('VALIDATION_ERROR', message, {
      recoverable: true,
      ...(details ? { details } : {})
    });
  }
}

export class ProtocolError extends MirrorDomainError {
  constructor(message: string, details?: Record<string, unknown>, cause?: unknown) {
    super('PROTOCOL_ERROR', message, {
      recoverable: true,
      ...(details ? { details } : {}),
      ...(cause !== undefined ? { cause } : {})
    });
  }
}

export function assertScreenAlwaysOnPolicy(policy?: {
  readonly stayAwake?: boolean;
  readonly turnScreenOff?: boolean;
  readonly powerOffOnClose?: boolean;
}): StreamPowerPolicy {
  if (policy) {
    if (policy.turnScreenOff === true) {
      throw new StreamInvariantViolationError('turnScreenOff=true is strictly forbidden.');
    }
    if (policy.stayAwake === false) {
      throw new StreamInvariantViolationError('stayAwake=false is strictly forbidden.');
    }
    if (policy.powerOffOnClose === true) {
      throw new StreamInvariantViolationError('powerOffOnClose=true is strictly forbidden.');
    }
  }
  return IMMUTABLE_SCREEN_ALWAYS_ON_POLICY;
}

export function createMirrorSessionConfig(input: MirrorSessionConfigInput): MirrorSessionConfig {
  if (!input.deviceId || input.deviceId.trim().length === 0) {
    throw new ValidationError('deviceId is required to create a MirrorSessionConfig.');
  }

  const maxSize = input.maxSize ?? 0;
  if (maxSize < 0 || maxSize > 4096) {
    throw new ValidationError(`maxSize must be between 0 (native) and 4096; received ${maxSize}.`);
  }

  const targetFps = input.targetFps ?? 60;
  if (targetFps < 15 || targetFps > 240) {
    throw new ValidationError(`targetFps must be between 15 and 240; received ${targetFps}.`);
  }

  const bitrateMbps = input.bitrateMbps ?? 16;
  if (bitrateMbps < 1 || bitrateMbps > 100) {
    throw new ValidationError(`bitrateMbps must be between 1 and 100; received ${bitrateMbps}.`);
  }

  const audioVolume = input.audioVolume ?? 1.0;
  if (audioVolume < 0 || audioVolume > 1) {
    throw new ValidationError(`audioVolume must be between 0 and 1; received ${audioVolume}.`);
  }

  const powerPolicy = assertScreenAlwaysOnPolicy(input.powerPolicy);

  return {
    deviceId: input.deviceId.trim(),
    maxSize,
    targetFps,
    bitrateMbps,
    codec: input.codec ?? 'h264',
    audioEnabled: input.audioEnabled ?? false,
    audioVolume,
    showTouches: input.showTouches ?? false,
    ...(input.virtualDisplay !== undefined ? { virtualDisplay: input.virtualDisplay } : {}),
    powerPolicy
  };
}

