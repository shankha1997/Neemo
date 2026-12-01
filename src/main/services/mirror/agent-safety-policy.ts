import {
  AgentApprovalDeniedError,
  AgentApprovalTimeoutError,
  AgentPausedError,
  type AgentApprovalRequest,
  type AgentPolicyState,
  type RecordedAgentStep,
  type SensitiveReason
} from '../../../shared/mirror-types';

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

export interface SensitivityEvaluationInput {
  readonly toolName: string;
  readonly callId: string;
  readonly deviceId: string;
  readonly clientName: string;
  readonly foregroundPackage: string;
  readonly visibleTexts?: readonly string[];
  readonly argumentsJson: Record<string, unknown>;
}

export interface SafetyPolicyListeners {
  readonly onPolicyChanged?: (policy: AgentPolicyState) => void;
  readonly onApprovalRequested?: (request: AgentApprovalRequest) => void;
  readonly onApprovalResolved?: (approvalId: string, approved: boolean) => void;
}

interface PendingApprovalEntry {
  readonly request: AgentApprovalRequest;
  readonly resolve: (approved: boolean) => void;
  readonly timerId: ReturnType<typeof setTimeout>;
}

export class AgentSafetyPolicyEngine {
  private paused = false;
  private sensitiveGateEnabled = true;
  private sensitivePackages = [...DEFAULT_SENSITIVE_PACKAGES];
  private sensitiveKeywords = [...DEFAULT_SENSITIVE_KEYWORDS];
  private recordingActive = false;
  private recordedSteps: RecordedAgentStep[] = [];
  private lastStepTimestampMs: number | null = null;
  private approvalCounter = 0;
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();

  constructor(
    private readonly listeners: SafetyPolicyListeners = {},
    private readonly approvalTimeoutMs = 30_000
  ) {}

  public getState(): AgentPolicyState {
    return {
      paused: this.paused,
      sensitiveGateEnabled: this.sensitiveGateEnabled,
      sensitivePackages: [...this.sensitivePackages],
      sensitiveKeywords: [...this.sensitiveKeywords],
      recordingActive: this.recordingActive,
      recordedStepsCount: this.recordedSteps.length
    };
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

  public async enforceMutationAllowed(input: SensitivityEvaluationInput): Promise<void> {
    this.assertNotPaused(input.toolName);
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
        reject(new AgentApprovalTimeoutError(input.toolName, this.approvalTimeoutMs));
      }, this.approvalTimeoutMs);
      this.pendingApprovals.set(approvalId, { request, resolve, timerId });
    });

    if (!approved) {
      throw new AgentApprovalDeniedError(input.toolName, match.detail);
    }
  }

  public resolveApproval(approvalId: string, approved: boolean): boolean {
    const pending = this.pendingApprovals.get(approvalId);
    if (!pending) return false;
    clearTimeout(pending.timerId);
    this.pendingApprovals.delete(approvalId);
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
    const haystack = [input.foregroundPackage, argValues, ...(input.visibleTexts ?? [])].join(' ').toLowerCase();

    for (const kw of this.sensitiveKeywords) {
      if (haystack.includes(kw)) {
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

