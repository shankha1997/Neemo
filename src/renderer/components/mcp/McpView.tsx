import React, { useMemo, useState } from 'react';
import {
  Bot,
  Circle,
  Copy,
  Download,
  Globe,
  Pause,
  Play,
  Plug,
  ShieldCheck,
  ShieldOff,
  Smartphone,
  Sparkles,
  TerminalSquare,
  Trash2
} from 'lucide-react';
import type { GlobalClientDetectionStatus, SupportedIdeClient } from '../../../shared/mirror-types';
import { useHubActions } from '../../context/ProjectHubContext';
import {
  AI_CLIENT_ORDER,
  clearMcpRecords,
  exportAgentRecording,
  formatAllClientsInstallToast,
  installAllClientsGlobal,
  setAgentPaused,
  setConnectModalOpen,
  setRecordingActive,
  setSensitiveGateEnabled,
  summarizeClientStatus,
  updateMcpConfig,
  useMcpState
} from '../../store/mcp';
import { Badge, Button, EmptyState, Segmented, Switch } from '../ui';

const DEVICE_TOOL_NAMES = new Set([
  'list_devices',
  'get_device_state',
  'get_screenshot',
  'get_ui_tree',
  'read_logs',
  'start_reverse_tether',
  'stop_reverse_tether',
  'get_reverse_tether_status',
  'tap',
  'long_press',
  'swipe',
  'scroll',
  'type_text',
  'press_key',
  'open_url',
  'manage_app',
  'wait_for_element'
]);

const WEBVIEW_TOOL_NAMES = new Set([
  'list_webviews',
  'webview_eval',
  'webview_query',
  'webview_ancestors',
  'webview_matched_styles',
  'webview_focus_state',
  'webview_navigate',
  'webview_click',
  'webview_type',
  'webview_scroll',
  'webview_wait_for',
  'webview_screenshot',
  'webview_console',
  'webview_network'
]);

const WORKSPACE_TOOL_NAMES = new Set([
  'ensure_project',
  'scan_projects',
  'list_projects',
  'get_project',
  'start_project',
  'stop_project',
  'stop_all_projects',
  'restart_project',
  'run_only_project',
  'get_project_logs',
  'get_network_requests',
  'get_network_request_details',
  'get_console_logs',
  'open_project_browser',
  'close_project_browser',
  'reload_project_browser',
  'list_port_forwards',
  'start_port_forward',
  'stop_port_forward',
  'get_tunnel_status',
  'start_tunnel_sign_in',
  'cancel_tunnel_sign_in',
  'run_on_device',
  'mobile_dev_action',
  'api_request'
]);

export const McpView: React.FC = () => {
  const { toast } = useHubActions();
  const mcp = useMcpState();
  const [toolFilter, setToolFilter] = useState<'all' | 'device' | 'webview' | 'workspace'>('all');
  const [selectedCallId, setSelectedCallId] = useState<string | null>(null);
  const [settingUpAll, setSettingUpAll] = useState(false);

  const status = mcp.status;
  const policy = status?.policy;

  const clientsById = useMemo(() => {
    const map = new Map<SupportedIdeClient, GlobalClientDetectionStatus>();
    for (const c of mcp.clientsStatus) map.set(c.clientId, c);
    return map;
  }, [mcp.clientsStatus]);

  const readyClientsCount = useMemo(
    () => AI_CLIENT_ORDER.filter(c => summarizeClientStatus(clientsById.get(c.id)).kind === 'ready').length,
    [clientsById]
  );

  const filteredTools = useMemo(() => {
    if (toolFilter === 'device') return mcp.tools.filter(t => DEVICE_TOOL_NAMES.has(t.name));
    if (toolFilter === 'webview') return mcp.tools.filter(t => WEBVIEW_TOOL_NAMES.has(t.name));
    if (toolFilter === 'workspace') {
      return mcp.tools.filter(
        t => WORKSPACE_TOOL_NAMES.has(t.name) || (!DEVICE_TOOL_NAMES.has(t.name) && !WEBVIEW_TOOL_NAMES.has(t.name))
      );
    }
    return mcp.tools;
  }, [mcp.tools, toolFilter]);

  const selectedRecord = useMemo(
    () => mcp.records.find(r => r.callId === selectedCallId) ?? mcp.records[0] ?? null,
    [mcp.records, selectedCallId]
  );

  const copyEndpoint = async () => {
    if (!status?.url) return;
    await navigator.clipboard.writeText(status.url).catch(() => undefined);
    toast(`Copied ${status.url}`, 'success');
  };

  const handleExport = async (format: 'json' | 'ts') => {
    const res = await exportAgentRecording(format);
    if (!res.canceled && res.path) {
      toast(`Saved recording to ${res.path}`, 'success');
    }
  };

  const handleSetupAll = async () => {
    if (settingUpAll) return;
    setSettingUpAll(true);
    try {
      const res = await installAllClientsGlobal({ transport: 'stdio', mode: 'sync' });
      const msg = formatAllClientsInstallToast(res);
      toast(msg.text, msg.type);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not set up AI tools globally', 'error');
    } finally {
      setSettingUpAll(false);
    }
  };

  return (
    <div className="page mcp-view">
      {/* Top Server & Safety Control Card */}
      <section className="card mcp-hero">
        <div className="mcp-hero__main">
          <div className="mcp-hero__icon">
            <Bot size={22} />
          </div>
          <div className="col grow" style={{ gap: 4, minWidth: 0 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <h2 className="mcp-hero__title">Embedded MCP Server</h2>
              <Badge tone={status?.running ? 'success' : status?.enabled ? 'warning' : 'neutral'}>
                {status?.running ? `Live on 127.0.0.1:${status.port}` : status?.error ? 'Port unavailable' : 'Stopped'}
              </Badge>
              {policy?.paused && <Badge tone="danger">Kill Switch Paused</Badge>}
            </div>
            <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
              Connect Claude Code, Google Antigravity, Cursor, Grok Build, and VS Code Copilot to control mirrored Android phones and Neemo dev servers.
            </p>
            {status?.error && <div className="text-danger" style={{ fontSize: 'var(--text-xs)' }}>{status.error}</div>}
          </div>

          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Switch
              checked={status?.enabled ?? true}
              onChange={enabled => void updateMcpConfig({ enabled })}
              label={status?.enabled ? 'Server on' : 'Server off'}
            />
            {status?.url && (
              <Button size="sm" variant="secondary" icon={<Copy size={13} />} onClick={copyEndpoint}>
                {status.url}
              </Button>
            )}
            <Button size="sm" variant="primary" icon={<Plug size={13} />} onClick={() => setConnectModalOpen(true)}>
              Connect AI Tool
            </Button>
          </div>
        </div>

        {/* Global Zero-Setup Connections Strip */}
        <div className="mcp-clients-strip">
          <div className="mcp-clients-strip__head">
            <span className="mcp-label">Global Zero-Setup Connections</span>
            <Badge tone={readyClientsCount === AI_CLIENT_ORDER.length ? 'success' : 'neutral'}>
              {readyClientsCount}/{AI_CLIENT_ORDER.length} Ready
            </Badge>
          </div>

          <div className="mcp-clients-strip__items">
            {AI_CLIENT_ORDER.map(client => {
              const summary = summarizeClientStatus(clientsById.get(client.id));
              return (
                <button
                  key={client.id}
                  type="button"
                  className="mcp-client-chip"
                  title={`${client.label}: ${summary.tooltip}`}
                  onClick={() => setConnectModalOpen(true, client.id)}
                >
                  <span className="mcp-client-chip__name">{client.shortLabel}</span>
                  <Badge tone={summary.tone}>{summary.heroLabel}</Badge>
                </button>
              );
            })}
          </div>

          <Button
            size="sm"
            variant="tonal"
            icon={<Sparkles size={13} />}
            loading={settingUpAll}
            onClick={() => void handleSetupAll()}
          >
            Setup All AI Tools
          </Button>
        </div>

        {/* Safety Policy, Kill Switch & Recorder Bar */}
        <div className="mcp-controls">
          <Button
            size="sm"
            variant={policy?.paused ? 'primary' : 'danger'}
            icon={policy?.paused ? <Play size={13} /> : <Pause size={13} />}
            onClick={() => void setAgentPaused(!policy?.paused)}
          >
            {policy?.paused ? 'Resume Agents' : 'Pause All Agents (Kill Switch)'}
          </Button>

          <Button
            size="sm"
            variant={policy?.sensitiveGateEnabled ? 'tonal' : 'ghost'}
            icon={policy?.sensitiveGateEnabled ? <ShieldCheck size={14} /> : <ShieldOff size={14} />}
            onClick={() => void setSensitiveGateEnabled(!policy?.sensitiveGateEnabled)}
          >
            Sensitive Screen Gate: {policy?.sensitiveGateEnabled ? 'On' : 'Off'}
          </Button>

          <span className="spacer" />

          <div className="row" style={{ gap: 6 }}>
            <Button
              size="sm"
              variant={policy?.recordingActive ? 'danger' : 'secondary'}
              icon={<Circle size={10} />}
              onClick={() => void setRecordingActive(!policy?.recordingActive)}
            >
              {policy?.recordingActive ? `Recording (${policy.recordedStepsCount})` : 'Record Steps'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<Download size={13} />}
              disabled={!policy?.recordedStepsCount}
              onClick={() => void handleExport('json')}
            >
              Export JSON
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<Download size={13} />}
              disabled={!policy?.recordedStepsCount}
              onClick={() => void handleExport('ts')}
            >
              Export TS
            </Button>
          </div>
        </div>
      </section>

      {/* Two-column Tools Catalog + Live Feed */}
      <div className="mcp-grid">
        <section className="card mcp-col">
          <div className="card__header">
            <span className="card__title">Available MCP Tools</span>
            <Badge tone="info">{filteredTools.length}</Badge>
            <span className="spacer" />
            <Segmented<'all' | 'device' | 'webview' | 'workspace'>
              size="sm"
              value={toolFilter}
              onChange={setToolFilter}
              options={[
                { value: 'all', label: 'All' },
                { value: 'device', label: 'Device Mirror', icon: <Smartphone size={12} /> },
                { value: 'webview', label: 'WebView', icon: <Globe size={12} /> },
                { value: 'workspace', label: 'Workspace', icon: <TerminalSquare size={12} /> }
              ]}
            />
          </div>
          <div className="card__body mcp-scroll" style={{ padding: 0 }}>
            {filteredTools.map(tool => {
              const kind = DEVICE_TOOL_NAMES.has(tool.name)
                ? { label: 'Android', tone: 'info' as const }
                : WEBVIEW_TOOL_NAMES.has(tool.name)
                  ? { label: 'WebView', tone: 'warning' as const }
                  : WORKSPACE_TOOL_NAMES.has(tool.name)
                    ? { label: 'Workspace', tone: 'accent' as const }
                    : { label: 'Neemo', tone: 'neutral' as const };
              return (
                <div key={tool.name} className="mcp-tool-row">
                  <div className="row" style={{ gap: 8 }}>
                    <code className="mcp-tool-row__name">{tool.name}</code>
                    <Badge tone={kind.tone}>{kind.label}</Badge>
                  </div>
                  <p className="mcp-tool-row__desc">{tool.description}</p>
                </div>
              );
            })}
          </div>
        </section>

        <section className="card mcp-col">
          <div className="card__header">
            <span className="card__title">Live Tool Activity</span>
            {mcp.records.length > 0 && <Badge tone="neutral">{mcp.records.length}</Badge>}
            <span className="spacer" />
            <Button size="xs" variant="ghost" icon={<Trash2 size={12} />} disabled={mcp.records.length === 0} onClick={() => void clearMcpRecords()}>
              Clear
            </Button>
          </div>
          <div className="card__body mcp-scroll" style={{ padding: mcp.records.length ? 0 : undefined }}>
            {mcp.records.length === 0 ? (
              <EmptyState
                icon={<Bot size={20} />}
                title="No tool calls yet"
                text="Connect Claude Code, Antigravity, Cursor, Grok Build, or VS Code using the buttons above to inspect live AI calls here."
              />
            ) : (
              <div className="mcp-feed">
                {mcp.records.map(rec => {
                  const tone =
                    rec.status === 'succeeded'
                      ? 'success'
                      : rec.status === 'running' || rec.status === 'pending_approval'
                        ? 'warning'
                        : 'danger';
                  const active = selectedRecord?.callId === rec.callId;
                  return (
                    <button
                      key={rec.callId}
                      type="button"
                      className={`mcp-call-row${active ? ' is-active' : ''}`}
                      onClick={() => setSelectedCallId(rec.callId)}
                    >
                      <div className="row" style={{ gap: 8 }}>
                        <code className="mcp-tool-row__name">{rec.toolName}</code>
                        <Badge tone={tone}>{rec.status}</Badge>
                        <span className="spacer" />
                        <span className="subtle mono" style={{ fontSize: 'var(--text-xs)' }}>
                          {rec.durationMs}ms
                        </span>
                      </div>
                      <div className="mcp-call-row__meta">
                        <span>{rec.clientName}</span>
                        {rec.deviceId && <span className="mono">{rec.deviceId}</span>}
                        {(rec.errorMessage || rec.resultSummary) && (
                          <span className="truncate">{rec.errorMessage || rec.resultSummary}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {selectedRecord && (
            <div className="mcp-call-detail">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <span className="mcp-label">
                  Arguments · <code className="mono">{selectedRecord.toolName}</code>
                </span>
                <span className="subtle mono" style={{ fontSize: 'var(--text-xs)' }}>
                  MCP {selectedRecord.protocolVersion}
                </span>
              </div>
              <pre className="mcp-snippet">{JSON.stringify(selectedRecord.argumentsJson, null, 2)}</pre>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
