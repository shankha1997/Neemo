import { useEffect, useSyncExternalStore } from 'react';
import type {
  AgentApprovalRequest,
  AgentPolicyState,
  AgentVisualEffect,
  CursorGlobalInstallResult,
  McpServerStatus,
  McpToolInvocationRecord
} from '../../shared/mirror-types';
import type { McpToolAllowRule } from '../../shared/types';

export interface McpToolSummary {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

export interface McpStoreState {
  readonly status: McpServerStatus | null;
  readonly records: readonly McpToolInvocationRecord[];
  readonly visualEffects: readonly AgentVisualEffect[];
  readonly pendingApprovals: readonly AgentApprovalRequest[];
  readonly tools: readonly McpToolSummary[];
  readonly connectModalOpen: boolean;
}

let state: McpStoreState = {
  status: null,
  records: [],
  visualEffects: [],
  pendingApprovals: [],
  tools: [],
  connectModalOpen: false
};

const listeners = new Set<() => void>();
let wired = false;

function updateState(patch: Partial<McpStoreState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export function ensureMcpListeners(): void {
  if (wired || typeof window === 'undefined') return;
  wired = true;

  const api = window.projectHubAPI;
  if (!api) return;

  api.onMcpStatus(status => {
    updateState({ status });
  });

  api.onMcpPolicyChanged((policy: AgentPolicyState) => {
    if (!state.status) return;
    updateState({ status: { ...state.status, policy } });
  });

  api.onMcpInvocation(record => {
    const idx = state.records.findIndex(r => r.callId === record.callId);
    const next =
      idx >= 0
        ? [...state.records.slice(0, idx), record, ...state.records.slice(idx + 1)]
        : [record, ...state.records].slice(0, 200);
    updateState({ records: next });
  });

  api.onMcpVisualEffect(effect => {
    const next = [...state.visualEffects, effect].slice(-12);
    updateState({ visualEffects: next });
    window.setTimeout(() => {
      updateState({
        visualEffects: state.visualEffects.filter(e => e.effectId !== effect.effectId)
      });
    }, Math.max(400, effect.durationMs));
  });

  api.onMcpApprovalRequested(req => {
    if (state.pendingApprovals.some(a => a.approvalId === req.approvalId)) return;
    updateState({ pendingApprovals: [...state.pendingApprovals, req] });
  });

  api.onMcpApprovalResolved(({ approvalId }) => {
    updateState({
      pendingApprovals: state.pendingApprovals.filter(a => a.approvalId !== approvalId)
    });
  });

  void refreshMcpStatus();
  void refreshMcpRecords();
  void refreshMcpTools();
}

export async function refreshMcpStatus(): Promise<McpServerStatus | null> {
  const api = window.projectHubAPI;
  if (!api) return null;
  const status = await api.mcpGetStatus().catch(() => null);
  if (status) updateState({ status });
  return status;
}

export async function refreshMcpRecords(): Promise<void> {
  const api = window.projectHubAPI;
  if (!api) return;
  const records = await api.mcpGetRecords().catch(() => []);
  updateState({ records });
}

export async function refreshMcpTools(): Promise<void> {
  const api = window.projectHubAPI;
  if (!api) return;
  const tools = await api.mcpListTools().catch(() => []);
  updateState({ tools });
}

export function setConnectModalOpen(open: boolean): void {
  updateState({ connectModalOpen: open });
}

export async function updateMcpConfig(patch: { enabled?: boolean; port?: number; bearerToken?: string }): Promise<McpServerStatus> {
  const status = await window.projectHubAPI.mcpUpdateConfig(patch);
  updateState({ status });
  return status;
}

export async function setAgentPaused(paused: boolean): Promise<void> {
  const policy = await window.projectHubAPI.mcpSetPaused(paused);
  if (state.status) updateState({ status: { ...state.status, policy } });
}

export async function setSensitiveGateEnabled(enabled: boolean): Promise<void> {
  const policy = await window.projectHubAPI.mcpSetSensitiveGate(enabled);
  if (state.status) updateState({ status: { ...state.status, policy } });
}

export async function setRecordingActive(active: boolean): Promise<void> {
  const policy = await window.projectHubAPI.mcpSetRecording(active);
  if (state.status) updateState({ status: { ...state.status, policy } });
}

export async function exportAgentRecording(format: 'json' | 'ts'): Promise<{ canceled: boolean; path?: string; content: string }> {
  return await window.projectHubAPI.mcpExportRecording(format);
}

export async function resolveApprovalRequest(
  approvalId: string,
  approved: boolean,
  alwaysAllowScope?: 'tool' | 'tool_package' | 'tool_project'
): Promise<void> {
  await window.projectHubAPI.mcpResolveApproval(approvalId, approved, alwaysAllowScope);
  updateState({
    pendingApprovals: state.pendingApprovals.filter(a => a.approvalId !== approvalId)
  });
}

export async function updateMcpPolicySettings(patch: {
  alwaysAllowReadOnly?: boolean;
  allowedTools?: string[];
  allowRules?: McpToolAllowRule[];
}): Promise<AgentPolicyState> {
  const policy = await window.projectHubAPI.mcpUpdatePolicySettings(patch);
  if (state.status) updateState({ status: { ...state.status, policy } });
  return policy;
}

export async function clearMcpRecords(): Promise<void> {
  await window.projectHubAPI.mcpClearRecords();
  updateState({ records: [] });
}

export async function installCursorGlobalConfig(transport: 'http' | 'stdio'): Promise<CursorGlobalInstallResult> {
  return await window.projectHubAPI.mcpInstallCursorGlobal(transport);
}

export function subscribeMcp(cb: () => void): () => void {
  ensureMcpListeners();
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getMcpSnapshot(): McpStoreState {
  return state;
}

export function useMcpState(): McpStoreState {
  useEffect(() => {
    ensureMcpListeners();
  }, []);
  return useSyncExternalStore(subscribeMcp, getMcpSnapshot, getMcpSnapshot);
}

