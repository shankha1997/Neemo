import { useEffect, useSyncExternalStore } from 'react';
import type {
  AgentApprovalRequest,
  AgentPolicyState,
  AgentVisualEffect,
  CursorGlobalInstallResult,
  GlobalAllClientsInstallResult,
  GlobalClientDetectionStatus,
  GlobalClientInstallResult,
  McpServerStatus,
  McpToolInvocationRecord,
  SupportedIdeClient
} from '../../shared/mirror-types';
import type { McpToolAllowRule } from '../../shared/types';

export interface McpToolSummary {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

export interface AiClientUiMeta {
  readonly id: SupportedIdeClient;
  readonly label: string;
  readonly shortLabel: string;
}

export const AI_CLIENT_ORDER: readonly AiClientUiMeta[] = [
  { id: 'antigravity', label: 'Google Antigravity', shortLabel: 'Antigravity' },
  { id: 'claude-code', label: 'Claude Code', shortLabel: 'Claude Code' },
  { id: 'cursor', label: 'Cursor', shortLabel: 'Cursor' },
  { id: 'grok-build', label: 'Grok Build', shortLabel: 'Grok Build' },
  { id: 'vscode', label: 'VS Code Copilot', shortLabel: 'VS Code' }
];

export type ClientSyncSummaryKind = 'ready' | 'stale' | 'missing' | 'error';

export interface ClientSyncSummary {
  readonly kind: ClientSyncSummaryKind;
  readonly tone: 'success' | 'warning' | 'neutral' | 'danger';
  readonly dialogLabel: string;
  readonly heroLabel: string;
  readonly tooltip: string;
}

/** Summarizes MCP config and global instructions state for one AI client. */
export function summarizeClientStatus(client?: GlobalClientDetectionStatus | null): ClientSyncSummary {
  if (!client) {
    return {
      kind: 'missing',
      tone: 'neutral',
      dialogLabel: 'Missing',
      heroLabel: 'Not configured',
      tooltip: 'Not configured yet'
    };
  }
  if (client.mcpStatus === 'error') {
    return {
      kind: 'error',
      tone: 'danger',
      dialogLabel: 'Error',
      heroLabel: 'Error',
      tooltip: client.details || `Error reading ${client.mcpConfigPath}`
    };
  }
  if (client.mcpStatus === 'missing') {
    return {
      kind: 'missing',
      tone: 'neutral',
      dialogLabel: 'Missing',
      heroLabel: 'Not configured',
      tooltip: client.details || `MCP config missing (${client.mcpConfigPath})`
    };
  }
  if (
    client.mcpStatus === 'stale' ||
    client.instructionsStatus === 'stale' ||
    client.instructionsStatus === 'missing' ||
    client.toolPermissionStatus === 'missing'
  ) {
    return {
      kind: 'stale',
      tone: 'warning',
      dialogLabel: 'Stale',
      heroLabel: 'Update available',
      tooltip:
        client.details ||
        `MCP: ${client.mcpStatus} · Instructions: ${client.instructionsStatus}${client.toolPermissionStatus === 'missing' ? ' · Tools not pre-approved' : ''}`
    };
  }
  return {
    kind: 'ready',
    tone: 'success',
    dialogLabel: 'Configured',
    heroLabel: 'Ready',
    tooltip:
      client.details ||
      `Configured at ${client.mcpConfigPath}${
        client.toolPermissionStatus === 'present'
          ? ' · tools run without asking'
          : client.toolPermissionStatus === 'denied_by_user'
            ? ' · tools blocked by your deny rule'
            : ''
      }`
  };
}

/** Formats a user-facing toast message for a bulk global client sync. */
export function formatAllClientsInstallToast(res: GlobalAllClientsInstallResult): {
  readonly text: string;
  readonly type: 'success' | 'error' | 'info';
} {
  const total = res.results.length;
  const changed = res.installedCount + res.updatedCount;
  if (res.errorCount > 0) {
    const failed = res.results
      .filter(r => !r.success)
      .map(r => r.displayName)
      .join(', ');
    return {
      text: `Configured ${total - res.errorCount}/${total} AI tools (${failed} failed)`,
      type: 'error'
    };
  }
  if (changed > 0) {
    return {
      text: `Synced ${changed} AI ${changed === 1 ? 'tool' : 'tools'} globally (${res.alreadyPresentCount} already up to date)`,
      type: 'success'
    };
  }
  return {
    text: `All ${total} AI tools are already configured globally`,
    type: 'success'
  };
}

export interface McpStoreState {
  readonly status: McpServerStatus | null;
  readonly records: readonly McpToolInvocationRecord[];
  readonly visualEffects: readonly AgentVisualEffect[];
  readonly pendingApprovals: readonly AgentApprovalRequest[];
  readonly tools: readonly McpToolSummary[];
  readonly clientsStatus: readonly GlobalClientDetectionStatus[];
  readonly connectModalOpen: boolean;
  readonly connectModalClient: SupportedIdeClient | null;
}

let state: McpStoreState = {
  status: null,
  records: [],
  visualEffects: [],
  pendingApprovals: [],
  tools: [],
  clientsStatus: [],
  connectModalOpen: false,
  connectModalClient: null
};

const listeners = new Set<() => void>();
let wired = false;

function updateState(patch: Partial<McpStoreState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function applyServerStatus(status: McpServerStatus): void {
  updateState({
    status,
    ...(status.clientsStatus ? { clientsStatus: status.clientsStatus } : {})
  });
}

export function ensureMcpListeners(): void {
  if (wired || typeof window === 'undefined') return;
  wired = true;

  const api = window.projectHubAPI;
  if (!api) return;

  api.onMcpStatus(status => {
    applyServerStatus(status);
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
  void refreshClientStatuses();
}

export async function refreshMcpStatus(): Promise<McpServerStatus | null> {
  const api = window.projectHubAPI;
  if (!api) return null;
  const status = await api.mcpGetStatus().catch(() => null);
  if (status) applyServerStatus(status);
  return status;
}

export async function refreshClientStatuses(): Promise<readonly GlobalClientDetectionStatus[]> {
  const api = window.projectHubAPI;
  if (!api?.mcpGetClientStatuses) return state.clientsStatus;
  const clientsStatus = await api.mcpGetClientStatuses().catch(() => state.clientsStatus);
  updateState({ clientsStatus });
  return clientsStatus;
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

export function setConnectModalOpen(open: boolean, clientId?: SupportedIdeClient): void {
  updateState({
    connectModalOpen: open,
    connectModalClient: open ? (clientId ?? null) : null
  });
}

export async function updateMcpConfig(patch: { enabled?: boolean; port?: number; bearerToken?: string }): Promise<McpServerStatus> {
  const status = await window.projectHubAPI.mcpUpdateConfig(patch);
  applyServerStatus(status);
  if (!status.clientsStatus) void refreshClientStatuses();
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

export async function installClientGlobal(
  clientId: SupportedIdeClient,
  options?: {
    readonly transport?: 'http' | 'stdio';
    readonly mode?: 'install_if_missing' | 'sync' | 'overwrite';
  }
): Promise<GlobalClientInstallResult> {
  const res = await window.projectHubAPI.mcpInstallClientGlobal(clientId, options);
  await refreshClientStatuses();
  return res;
}

export async function installAllClientsGlobal(options?: {
  readonly transport?: 'http' | 'stdio';
  readonly mode?: 'install_if_missing' | 'sync' | 'overwrite';
  readonly onlyDetected?: boolean;
}): Promise<GlobalAllClientsInstallResult> {
  const res = await window.projectHubAPI.mcpInstallAllClients(options);
  if (res.clientsStatus) {
    updateState({ clientsStatus: res.clientsStatus });
  } else {
    await refreshClientStatuses();
  }
  return res;
}

export async function installCursorGlobalConfig(transport: 'http' | 'stdio' = 'stdio'): Promise<CursorGlobalInstallResult> {
  const res = await window.projectHubAPI.mcpInstallCursorGlobal(transport);
  await refreshClientStatuses();
  return res;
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

