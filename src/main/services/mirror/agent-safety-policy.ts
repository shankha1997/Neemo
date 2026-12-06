import {
  AgentApprovalDeniedError,
  AgentApprovalTimeoutError,
  AgentPausedError,
  type AgentApprovalRequest,
  type AgentPolicyState,
  type RecordedAgentStep,
  type SensitiveReason
} from '../../../shared/mirror-types';
import type { McpToolAllowRule } from '../../../shared/types';

export const DEFAULT_SENSITIVE_PACKAGES: readonly string[] = [
  'com.android.settings',
  'com.google.android.apps.nbu.paisa.user',
  'com.phonepe.app',
  'net.one97.paytm',
  'in.org.npci.upiapp',
  'com.whatsapp',
  'com.android.packageinstaller',
  'com.google.android.packageinstaller'
];

export const DEFAULT_SENSITIVE_KEYWORDS: readonly string[] = [
  'otp',
  'one-time password',
  'one time password',
  'upi',
  'mpin',
  'cvv',
  'pin',
  'password',
  'passcode',
  'bank',
  'transfer money',
  'pay now',
  'authorize',
  'biometric'
];

const SHORT_BOUNDARY_KEYWORDS = new Set(['otp', 'upi', 'pin', 'cvv', 'pay', 'bank']);

const READ_ONLY_TOOL_NAMES = new Set([
  'list_devices',
  'get_device_state',
  'get_screenshot',
  'get_ui_tree',
  'read_logs',
  'get_reverse_tether_status',
  'wait_for_element',
  'list_projects',
  'get_project',
  'get_project_logs',
  'get_network_requests',
  'get_network_request_details',
  'get_console_logs',
  'list_port_forwards',
  'get_tunnel_status',
  'list_webviews',
  'webview_query',
  'webview_ancestors',
  'webview_matched_styles',
  'webview_focus_state',
  'webview_screenshot',
  'webview_console',
  'webview_network',
  'webview_wait_for'
]);

export function isReadOnlyMcpTool(toolName: string, args?: Record<string, unknown>): boolean {
  if (READ_ONLY_TOOL_NAMES.has(toolName)) return true;
  if (toolName.startsWith('get_') || toolName.startsWith('list_')) return true;
  if (toolName === 'manage_app' && args?.['action'] === 'list_packages') return true;
  return false;
}

export interface SensitivityEvaluationInput {
  readonly toolName: string;
  readonly callId: string;
  readonly deviceId: string;
  readonly clientName: string;
  readonly foregroundPackage: string;
  readonly packageName?: string;
  readonly projectId?: string;
  readonly visibleTexts?: readonly string[];
  readonly argumentsJson: Record<string, unknown>;
}

export interface ProjectAllowContext {
  readonly projectId?: string;
  readonly allowedTools?: readonly string[];
}

export interface SafetyPolicyListeners {
  readonly onPolicyChanged?: (policy: AgentPolicyState) => void;
  readonly onApprovalRequested?: (request: AgentApprovalRequest) => void;
  readonly onApprovalResolved?: (approvalId: string, approved: boolean) => void;
  readonly onAllowRuleAdded?: (rule: McpToolAllowRule) => void;
}

interface PendingApprovalEntry {
  readonly request: AgentApprovalRequest;
  readonly resolve: (approved: boolean) => void;
  readonly timerId: ReturnType<typeof setTimeout>;
}

function normalizeRule(rule: McpToolAllowRule): McpToolAllowRule {
  return {
    tool: rule.tool.trim(),
    ...(rule.action?.trim() ? { action: rule.action.trim() } : {}),
    ...(rule.packageName?.trim() ? { packageName: rule.packageName.trim() } : {}),
    ...(rule.projectId?.trim() ? { projectId: rule.projectId.trim() } : {})
  };
}

function ruleEquals(a: McpToolAllowRule, b: McpToolAllowRule): boolean {
  return (
    a.tool === b.tool &&
    (a.action || '') === (b.action || '') &&
    (a.packageName || '').toLowerCase() === (b.packageName || '').toLowerCase() &&
    (a.projectId || '') === (b.projectId || '')
  );
}

function matchesTokenList(list: readonly string[], toolName: string, action?: string): boolean {
  for (const raw of list) {
    const token = raw.trim();
    if (!token) continue;
    if (token === '*' || token === toolName) return true;
    if (action && (token === `${toolName}:${action}` || token === action)) return true;
  }
  return false;
}

function matchesKeyword(haystackRaw: string, haystackTokens: string, kw: string): boolean {
  if (SHORT_BOUNDARY_KEYWORDS.has(kw)) {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, 'i').test(haystackTokens);
  }
  return haystackRaw.includes(kw);
}

export class AgentSafetyPolicyEngine {
  private paused = false;
  private sensitiveGateEnabled = true;
  private alwaysAllowReadOnly = true;
  private allowedTools: string[] = [];
  private allowRules: McpToolAllowRule[] = [];
  private sensitivePackages = [...DEFAULT_SENSITIVE_PACKAGES];
  private sensitiveKeywords = [...DEFAULT_SENSITIVE_KEYWORDS];
  private recordingActive = false;
  private recordedSteps: RecordedAgentStep[] = [];
  private lastStepTimestampMs: number | null = null;
  private approvalCounter = 0;
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();
  private projectResolver: ((info: { projectId?: string; packageName?: string }) => ProjectAllowContext | null) | null = null;

  constructor(
    private readonly listeners: SafetyPolicyListeners = {},
    private readonly approvalTimeoutMs = 30_000
  ) {}

  public setProjectPolicyResolver(
    resolver: ((info: { projectId?: string; packageName?: string }) => ProjectAllowContext | null) | null
  ): void {
    this.projectResolver = resolver;
  }

  public getState(): AgentPolicyState {
    return {
      paused: this.paused,
      sensitiveGateEnabled: this.sensitiveGateEnabled,
      alwaysAllowReadOnly: this.alwaysAllowReadOnly,
      allowedTools: [...this.allowedTools],
      allowRules: this.allowRules.map(r => ({ ...r })),
      sensitivePackages: [...this.sensitivePackages],
      sensitiveKeywords: [...this.sensitiveKeywords],
      recordingActive: this.recordingActive,
      recordedStepsCount: this.recordedSteps.length
    };
  }

  public updatePolicySettings(patch: {
    readonly alwaysAllowReadOnly?: boolean;
    readonly allowedTools?: readonly string[];
    readonly allowRules?: readonly McpToolAllowRule[];
  }): AgentPolicyState {
    if (patch.alwaysAllowReadOnly !== undefined) {
      this.alwaysAllowReadOnly = Boolean(patch.alwaysAllowReadOnly);
    }
    if (patch.allowedTools !== undefined) {
      this.allowedTools = Array.from(new Set(patch.allowedTools.map(t => t.trim()).filter(Boolean)));
    }
    if (patch.allowRules !== undefined) {
      const next: McpToolAllowRule[] = [];
      for (const raw of patch.allowRules) {
        if (!raw || typeof raw.tool !== 'string' || !raw.tool.trim()) continue;
        const norm = normalizeRule(raw);
        if (!next.some(existing => ruleEquals(existing, norm))) next.push(norm);
      }
      this.allowRules = next;
    }
    const state = this.getState();
    this.listeners.onPolicyChanged?.(state);
    return state;
  }

  public addAllowRule(rule: McpToolAllowRule): AgentPolicyState {
    const norm = normalizeRule(rule);
    if (!norm.tool) return this.getState();
    if (!this.allowRules.some(r => ruleEquals(r, norm))) {
      this.allowRules = [...this.allowRules, norm];
      this.listeners.onAllowRuleAdded?.(norm);
      const state = this.getState();
      this.listeners.onPolicyChanged?.(state);
      return state;
    }
    return this.getState();
  }

  public assertNotPaused(toolName: string): void {
    if (this.paused) throw new AgentPausedError(toolName);
  }

  public setPaused(paused: boolean): AgentPolicyState {
    this.paused = paused;
    if (paused) {
      for (const [approvalId, pending] of this.pendingApprovals) {
        clearTimeout(pending.timerId);
        pending.resolve(false);
        this.pendingApprovals.delete(approvalId);
        this.listeners.onApprovalResolved?.(approvalId, false);
      }
    }
    const state = this.getState();
    this.listeners.onPolicyChanged?.(state);
    return state;
  }

  public setSensitiveGateEnabled(enabled: boolean): AgentPolicyState {
    this.sensitiveGateEnabled = enabled;
    const state = this.getState();
    this.listeners.onPolicyChanged?.(state);
    return state;
  }

  public startRecording(): AgentPolicyState {
    this.recordingActive = true;
    this.recordedSteps = [];
    this.lastStepTimestampMs = null;
    const state = this.getState();
    this.listeners.onPolicyChanged?.(state);
    return state;
  }

  public stopRecording(): AgentPolicyState {
    this.recordingActive = false;
    const state = this.getState();
    this.listeners.onPolicyChanged?.(state);
    return state;
  }

  public getRecordedSteps(): readonly RecordedAgentStep[] {
    return [...this.recordedSteps];
  }

  public recordStep(toolName: string, argumentsJson: Record<string, unknown>, nowMs = Date.now()): void {
    if (!this.recordingActive) return;
    const delayFromPrevMs = this.lastStepTimestampMs === null ? 0 : Math.max(0, nowMs - this.lastStepTimestampMs);
    this.lastStepTimestampMs = nowMs;
    this.recordedSteps.push({
      stepIndex: this.recordedSteps.length + 1,
      toolName,
      argumentsJson: structuredClone(argumentsJson),
      delayFromPrevMs,
      timestampMs: nowMs
    });
    this.listeners.onPolicyChanged?.(this.getState());
  }

  public exportRecordingAsJson(): string {
    return JSON.stringify(
      {
        schemaVersion: '1.0',
        exportedAt: new Date().toISOString(),
        steps: this.recordedSteps
      },
      null,
      2
    );
  }

  public exportRecordingAsTypeScript(mcpEndpointUrl = 'http://127.0.0.1:3848/mcp'): string {
    const lines: string[] = [
      '// Auto-generated replay script from Neemo MCP Action Recorder',
      `const MCP_URL = ${JSON.stringify(mcpEndpointUrl)};`,
      '',
      'async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {',
      '  const response = await fetch(MCP_URL, {',
      '    method: "POST",',
      '    headers: {',
      '      "Content-Type": "application/json",',
      '      "MCP-Protocol-Version": "2026-07-28"',
      '    },',
      '    body: JSON.stringify({',
      '      jsonrpc: "2.0",',
      '      id: crypto.randomUUID(),',
      '      method: "tools/call",',
      '      params: {',
      '        name,',
      '        arguments: args,',
      '        _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" }',
      '      }',
      '    })',
      '  });',
      '  const json = await response.json();',
      '  if (json.error) throw new Error(`${name} failed: ${json.error.message}`);',
      '  return json.result;',
      '}',
      '',
      'async function replay(): Promise<void> {'
    ];

    for (const step of this.recordedSteps) {
      if (step.delayFromPrevMs > 0) {
        lines.push(`  await new Promise((r) => setTimeout(r, ${Math.min(step.delayFromPrevMs, 5000)}));`);
      }
      lines.push(`  await callTool(${JSON.stringify(step.toolName)}, ${JSON.stringify(step.argumentsJson)});`);
    }

    lines.push('}', '', 'replay().catch((err) => { console.error(err); process.exit(1); });', '');
    return lines.join('\n');
  }

  private resolveEffectiveAction(input: SensitivityEvaluationInput): string | undefined {
    const raw = input.argumentsJson['action'];
    return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
  }

  private resolveEffectivePackage(input: SensitivityEvaluationInput): string | undefined {
    if (input.packageName && input.packageName.trim()) return input.packageName.trim();
    if (input.toolName === 'manage_app') {
      const action = this.resolveEffectiveAction(input);
      const target = input.argumentsJson['target'];
      if ((action === 'launch' || action === 'force_stop' || action === 'clear_data') && typeof target === 'string' && target.trim()) {
        return target.trim();
      }
    }
    return input.foregroundPackage && input.foregroundPackage !== 'unknown' ? input.foregroundPackage : undefined;
  }

  private isExplicitlyAllowed(
    toolName: string,
    action: string | undefined,
    packageName: string | undefined,
    projectId: string | undefined
  ): boolean {
    if (matchesTokenList(this.allowedTools, toolName, action)) return true;

    for (const rule of this.allowRules) {
      if (rule.tool !== '*' && rule.tool !== toolName) continue;
      if (rule.action && rule.action !== action) continue;
      if (rule.packageName && rule.packageName !== '*') {
        if (!packageName || packageName.toLowerCase() !== rule.packageName.toLowerCase()) continue;
      }
      if (rule.projectId && rule.projectId !== '*') {
        if (!projectId || projectId !== rule.projectId) continue;
      }
      return true;
    }

    const projCtx = this.projectResolver?.({ projectId, packageName });
    if (projCtx?.allowedTools && matchesTokenList(projCtx.allowedTools, toolName, action)) {
      return true;
    }
    return false;
  }

  public async enforceMutationAllowed(input: SensitivityEvaluationInput): Promise<void> {
    this.assertNotPaused(input.toolName);
    if (isReadOnlyMcpTool(input.toolName, input.argumentsJson)) return;

    const action = this.resolveEffectiveAction(input);
    const packageName = this.resolveEffectivePackage(input);
    const projCtx = this.projectResolver?.({ projectId: input.projectId, packageName });
    const effectiveProjectId = input.projectId || projCtx?.projectId;

    if (this.isExplicitlyAllowed(input.toolName, action, packageName, effectiveProjectId)) {
      return;
    }

    if (!this.sensitiveGateEnabled) return;

    const match = this.detectSensitiveContext(input);
    if (!match) return;

    this.approvalCounter += 1;
    const approvalId = `apr-${Date.now()}-${this.approvalCounter}`;
    const request: AgentApprovalRequest = {
      approvalId,
      callId: input.callId,
      deviceId: input.deviceId,
      toolName: input.toolName,
      ...(action ? { action } : {}),
      ...(packageName ? { packageName } : {}),
      ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}),
      clientName: input.clientName,
      foregroundPackage: input.foregroundPackage,
      reason: match.reason,
      matchedDetail: match.detail,
      argumentsJson: input.argumentsJson,
      createdAtMs: Date.now(),
      timeoutMs: this.approvalTimeoutMs
    };

    this.listeners.onApprovalRequested?.(request);

    const approved = await new Promise<boolean>((resolve, reject) => {
      const timerId = setTimeout(() => {
        this.pendingApprovals.delete(approvalId);
        this.listeners.onApprovalResolved?.(approvalId, false);
        reject(
          new AgentApprovalTimeoutError(input.toolName, this.approvalTimeoutMs, {
            action,
            packageName,
            projectId: effectiveProjectId
          })
        );
      }, this.approvalTimeoutMs);
      this.pendingApprovals.set(approvalId, { request, resolve, timerId });
    });

    if (!approved) {
      throw new AgentApprovalDeniedError(input.toolName, match.detail);
    }
  }

  public resolveApproval(
    approvalId: string,
    approved: boolean,
    alwaysAllowScope?: 'tool' | 'tool_package' | 'tool_project'
  ): boolean {
    const pending = this.pendingApprovals.get(approvalId);
    if (!pending) return false;
    clearTimeout(pending.timerId);
    this.pendingApprovals.delete(approvalId);
    if (approved && alwaysAllowScope) {
      const req = pending.request;
      const rule: McpToolAllowRule = {
        tool: req.toolName,
        ...(req.action ? { action: req.action } : {}),
        ...(alwaysAllowScope === 'tool_package' && req.packageName ? { packageName: req.packageName } : {}),
        ...(alwaysAllowScope === 'tool_project' && req.projectId ? { projectId: req.projectId } : {})
      };
      this.addAllowRule(rule);
    }
    pending.resolve(approved);
    this.listeners.onApprovalResolved?.(approvalId, approved);
    return true;
  }

  private detectSensitiveContext(
    input: SensitivityEvaluationInput
  ): { readonly reason: SensitiveReason; readonly detail: string } | null {
    const fgLower = input.foregroundPackage.toLowerCase();
    for (const pkg of this.sensitivePackages) {
      if (fgLower === pkg.toLowerCase() || fgLower.startsWith(`${pkg.toLowerCase()}.`)) {
        const reason = this.classifyPackageReason(fgLower);
        return { reason, detail: `Foreground package "${input.foregroundPackage}" is gated.` };
      }
    }

    const argValues = Object.values(input.argumentsJson)
      .filter((v): v is string => typeof v === 'string')
      .join(' ');
    const rawJoined = [input.foregroundPackage, argValues, ...(input.visibleTexts ?? [])].join(' ');
    const haystackRaw = rawJoined.toLowerCase();
    const haystackTokens = rawJoined.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

    for (const kw of this.sensitiveKeywords) {
      if (matchesKeyword(haystackRaw, haystackTokens, kw)) {
        const reason = this.classifyKeywordReason(kw);
        return { reason, detail: `Matched sensitive keyword "${kw}".` };
      }
    }
    return null;
  }

  private classifyPackageReason(pkgLower: string): SensitiveReason {
    if (pkgLower.includes('settings')) return 'system_settings';
    if (pkgLower.includes('paisa') || pkgLower.includes('phonepe') || pkgLower.includes('paytm') || pkgLower.includes('upi')) {
      return 'payment_upi';
    }
    return 'banking';
  }

  private classifyKeywordReason(keyword: string): SensitiveReason {
    if (keyword.includes('otp') || keyword.includes('one-time') || keyword.includes('one time')) return 'otp';
    if (keyword.includes('upi') || keyword.includes('pay') || keyword.includes('mpin')) return 'payment_upi';
    if (keyword.includes('bank') || keyword.includes('cvv')) return 'banking';
    if (keyword.includes('password') || keyword.includes('passcode') || keyword.includes('pin')) return 'password_field';
    return 'custom_keyword';
  }
}

