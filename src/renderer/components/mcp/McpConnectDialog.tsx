import React, { useEffect, useMemo, useState } from 'react';
import { Bot, Check, Copy, FolderDown, Info, KeyRound, Plug, RefreshCw, Sparkles, X } from 'lucide-react';
import type {
  GlobalAllClientsInstallResult,
  GlobalClientDetectionStatus,
  GlobalClientInstallResult,
  SupportedIdeClient
} from '../../../shared/mirror-types';
import { useHubActions, useProjectHub } from '../../context/ProjectHubContext';
import {
  AI_CLIENT_ORDER,
  formatAllClientsInstallToast,
  installAllClientsGlobal,
  installClientGlobal,
  refreshClientStatuses,
  setConnectModalOpen,
  summarizeClientStatus,
  updateMcpConfig,
  useMcpState
} from '../../store/mcp';
import { Badge, Button, IconButton, Segmented } from '../ui';

type TransportMode = 'stdio' | 'http';

function mcpBadge(status?: GlobalClientDetectionStatus['mcpStatus']): { label: string; tone: 'success' | 'warning' | 'neutral' | 'danger' } {
  switch (status) {
    case 'configured':
      return { label: 'Configured', tone: 'success' };
    case 'stale':
      return { label: 'Stale', tone: 'warning' };
    case 'error':
      return { label: 'Error', tone: 'danger' };
    default:
      return { label: 'Missing', tone: 'neutral' };
  }
}

function instructionsBadge(status?: GlobalClientDetectionStatus['instructionsStatus']): { label: string; tone: 'success' | 'warning' | 'neutral' } {
  switch (status) {
    case 'installed':
      return { label: 'Installed', tone: 'success' };
    case 'stale':
      return { label: 'Stale', tone: 'warning' };
    default:
      return { label: 'Missing', tone: 'neutral' };
  }
}

export const McpConnectDialog: React.FC = () => {
  const { toast } = useHubActions();
  const { settings } = useProjectHub();
  const mcp = useMcpState();

  const [selectedIde, setSelectedIde] = useState<SupportedIdeClient>('antigravity');
  const [transport, setTransport] = useState<TransportMode>('stdio');
  const [vscodeLegacy, setVscodeLegacy] = useState(false);
  const [portInput, setPortInput] = useState('3848');
  const [tokenInput, setTokenInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [installingClient, setInstallingClient] = useState<SupportedIdeClient | null>(null);
  const [installingAll, setInstallingAll] = useState(false);
  const [installResults, setInstallResults] = useState<Partial<Record<SupportedIdeClient, GlobalClientInstallResult>>>({});
  const [allResult, setAllResult] = useState<GlobalAllClientsInstallResult | null>(null);

  useEffect(() => {
    if (!mcp.connectModalOpen) return;
    setPortInput(String(mcp.status?.port ?? settings?.mcpPort ?? 3848));
    setTokenInput(settings?.mcpBearerToken ?? '');
    if (mcp.connectModalClient) setSelectedIde(mcp.connectModalClient);
    setInstallResults({});
    setAllResult(null);
    void refreshClientStatuses();
    // Only on open (or a new client asked for): a status or settings push must not wipe what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mcp.connectModalOpen, mcp.connectModalClient]);

  useEffect(() => {
    if (!mcp.connectModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setConnectModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mcp.connectModalOpen]);

  const clientsById = useMemo(() => {
    const map = new Map<SupportedIdeClient, GlobalClientDetectionStatus>();
    for (const c of mcp.clientsStatus) map.set(c.clientId, c);
    return map;
  }, [mcp.clientsStatus]);

  const readyCount = useMemo(
    () => AI_CLIENT_ORDER.filter(c => summarizeClientStatus(clientsById.get(c.id)).kind === 'ready').length,
    [clientsById]
  );

  if (!mcp.connectModalOpen) return null;

  const status = mcp.status;
  const spec = status?.configs.find(c => c.id === selectedIde) ?? status?.configs[0];
  const clientStatus = clientsById.get(selectedIde);
  const clientSummary = summarizeClientStatus(clientStatus);
  const clientInstallResult = installResults[selectedIde] ?? null;

  const workspacePath =
    selectedIde === 'vscode' && vscodeLegacy && spec?.legacyWorkspacePath
      ? spec.legacyWorkspacePath
      : spec?.workspacePath;

  const snippet = (() => {
    if (!spec) return '';
    if (selectedIde === 'vscode' && vscodeLegacy) {
      return transport === 'http'
        ? spec.legacyHttpConfigJson || spec.httpConfigJson
        : spec.legacyStdioConfigJson || spec.stdioConfigJson;
    }
    if (selectedIde === 'grok-build' && spec.tomlConfig) {
      return spec.tomlConfig;
    }
    return transport === 'http' ? spec.httpConfigJson : spec.stdioConfigJson;
  })();

  const isTomlSnippet = snippet.trimStart().startsWith('[');
  const activeCliCommand =
    transport === 'stdio'
      ? spec?.cliCommandStdio || spec?.cliCommand
      : spec?.cliCommand || spec?.cliCommandStdio;
  const activeCliModeLabel =
    transport === 'stdio' && spec?.cliCommandStdio
      ? 'Stdio'
      : spec?.cliCommand
        ? 'HTTP'
        : 'Stdio';

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast(`Copied ${label} to clipboard`, 'success');
      window.setTimeout(() => setCopiedKey(k => (k === key ? null : k)), 1800);
    } catch {
      toast('Could not copy to clipboard', 'error');
    }
  };

  const applyServerSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedPort = Number.parseInt(portInput.trim(), 10);
    if (!Number.isFinite(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      toast('Enter a port between 1024 and 65535', 'error');
      return;
    }
    setSaving(true);
    try {
      // No `enabled` here: changing the port or token must not switch a stopped server back on.
      const next = await updateMcpConfig({
        port: parsedPort,
        bearerToken: tokenInput.trim()
      });
      if (!next.enabled) toast('Saved. The MCP server is off.', 'success');
      else if (next.running) toast(`MCP server listening on ${next.url}`, 'success');
      else toast(next.error || 'Could not start MCP server on that port', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleInstallAll = async () => {
    if (installingAll) return;
    setInstallingAll(true);
    try {
      const res = await installAllClientsGlobal({ transport, mode: 'sync' });
      setAllResult(res);
      const nextByClient: Partial<Record<SupportedIdeClient, GlobalClientInstallResult>> = {};
      for (const r of res.results) nextByClient[r.clientId] = r;
      setInstallResults(prev => ({ ...prev, ...nextByClient }));
      const msg = formatAllClientsInstallToast(res);
      toast(msg.text, msg.type);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to configure AI tools globally', 'error');
    } finally {
      setInstallingAll(false);
    }
  };

  const handleInstallClient = async (clientId: SupportedIdeClient) => {
    if (installingClient) return;
    setInstallingClient(clientId);
    try {
      const res = await installClientGlobal(clientId, { transport, mode: 'sync' });
      setInstallResults(prev => ({ ...prev, [clientId]: res }));
      if (!res.success) {
        toast(res.error || `Could not update global config for ${res.displayName}`, 'error');
      } else if (res.status === 'already_present') {
        toast(res.message || `${res.displayName} is already synced globally`, 'info');
      } else {
        toast(res.message || `Synced global Neemo MCP config & instructions for ${res.displayName}`, 'success');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not update global client config', 'error');
    } finally {
      setInstallingClient(null);
    }
  };

  const globalMcpPath = clientStatus?.mcpConfigPath || spec?.globalPath || '';
  const globalInstructionsPath = clientStatus?.instructionsPath || spec?.instructionsPath || '';
  const mcpStateBadge = mcpBadge(clientStatus?.mcpStatus);
  const instStateBadge = instructionsBadge(clientStatus?.instructionsStatus);

  return (
    <div className="dialog-backdrop" onMouseDown={e => e.target === e.currentTarget && setConnectModalOpen(false)}>
      <div className="dialog dialog--wide dialog--mcp" role="dialog" aria-modal="true" aria-label="Connect external AI tools via MCP">
        <div className="dialog__header">
          <div className="dialog__icon">
            <Plug size={20} />
          </div>
          <div className="col grow" style={{ gap: 2, minWidth: 0 }}>
            <div className="row" style={{ gap: 8 }}>
              <h2 className="dialog__title">Connect AI Agents to Neemo</h2>
              <Badge tone={status?.running ? 'success' : 'warning'}>
                {status?.running ? `Listening :${status.port}` : 'Stopped'}
              </Badge>
            </div>
            <p className="dialog__desc">
              Dual-protocol embedded MCP server (`2026-07-28` + `2025-03-26`) exposing {status?.toolCount ?? 0} device mirror, WebView, and workspace tools on loopback only.
            </p>
          </div>
          <div className="dialog__close">
            <IconButton label="Close" size="sm" onClick={() => setConnectModalOpen(false)}>
              <X size={15} />
            </IconButton>
          </div>
        </div>

        <div className="dialog__body col" style={{ gap: 14 }}>
          {/* Global Zero-Setup Banner */}
          <div className="mcp-global-banner">
            <div className="mcp-global-banner__top">
              <div className="col grow" style={{ gap: 3, minWidth: 0 }}>
                <div className="row" style={{ gap: 8 }}>
                  <span className="mcp-global-banner__title">Zero-Setup Global AI Connections</span>
                  <Badge tone={readyCount === AI_CLIENT_ORDER.length ? 'success' : 'info'}>
                    {readyCount}/{AI_CLIENT_ORDER.length} Configured
                  </Badge>
                </div>
                <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                  Installs user-global MCP configs &amp; Neemo instructions once across all projects — no per-repo scripts or <code>.mcp.json</code>.
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="primary"
                icon={<Sparkles size={13} />}
                loading={installingAll}
                onClick={() => void handleInstallAll()}
              >
                Setup All AI Tools Globally
              </Button>
            </div>

            <div className="mcp-client-pills" role="list" aria-label="Global AI tool status">
              {AI_CLIENT_ORDER.map(client => {
                const summary = summarizeClientStatus(clientsById.get(client.id));
                const active = selectedIde === client.id;
                return (
                  <button
                    key={client.id}
                    type="button"
                    role="listitem"
                    className={`mcp-client-pill${active ? ' is-selected' : ''}`}
                    title={summary.tooltip}
                    onClick={() => setSelectedIde(client.id)}
                  >
                    <span className="mcp-client-pill__name">{client.shortLabel}</span>
                    <Badge tone={summary.tone}>{summary.dialogLabel}</Badge>
                  </button>
                );
              })}
            </div>

            {allResult && (
              <div className={allResult.errorCount > 0 ? 'text-danger' : 'text-success'} style={{ fontSize: 'var(--text-xs)' }}>
                {formatAllClientsInstallToast(allResult).text}
              </div>
            )}
          </div>

          {/* Client Tabs & Transport Selector */}
          <div className="col" style={{ gap: 10 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' }}>
              <Segmented<SupportedIdeClient>
                size="sm"
                value={selectedIde}
                onChange={setSelectedIde}
                options={[
                  { value: 'antigravity', label: 'Antigravity', icon: <Bot size={12} /> },
                  { value: 'claude-code', label: 'Claude Code' },
                  { value: 'cursor', label: 'Cursor' },
                  { value: 'grok-build', label: 'Grok Build' },
                  { value: 'vscode', label: 'VS Code' }
                ]}
              />

              <Segmented<TransportMode>
                size="sm"
                value={transport}
                onChange={setTransport}
                options={[
                  { value: 'stdio', label: 'Auto-Launch Bridge (Recommended)' },
                  { value: 'http', label: 'Streamable HTTP' }
                ]}
              />
            </div>

            <div className="callout callout--info" style={{ fontSize: 'var(--text-xs)' }}>
              <Info size={14} style={{ flexShrink: 0 }} />
              {transport === 'stdio' ? (
                <span>
                  <strong>Auto-Launch Bridge</strong> — built-in stdio bridge starts Neemo automatically when closed and tracks port/token changes via runtime discovery, so editors never need project-local launcher scripts or <code>.mcp.json</code>.
                </span>
              ) : (
                <span>
                  <strong>Streamable HTTP</strong> — connects directly to <code className="mono">{status?.url ?? 'http://127.0.0.1:3848/mcp'}</code>. Neemo must already be running; re-sync clients if you change port or Bearer token.
                </span>
              )}
            </div>

            {spec && (
              <div className="mcp-config-card">
                <div className="mcp-config-card__meta">
                  <div className="mcp-path-row">
                    <span className="mcp-path-row__label">Global MCP</span>
                    <code className="mono mcp-path-row__val">{globalMcpPath}</code>
                    <Badge tone={mcpStateBadge.tone}>{mcpStateBadge.label}</Badge>
                  </div>
                  {globalInstructionsPath && (
                    <div className="mcp-path-row">
                      <span className="mcp-path-row__label">Global skill / rules</span>
                      <code className="mono mcp-path-row__val">{globalInstructionsPath}</code>
                      <Badge tone={instStateBadge.tone}>{instStateBadge.label}</Badge>
                    </div>
                  )}
                  {spec.windowsGlobalPath && spec.unixGlobalPath && (
                    <span className="subtle">
                      Cross-platform paths: Windows <code className="mono">{spec.windowsGlobalPath}</code> · macOS &amp; Linux{' '}
                      <code className="mono">{spec.unixGlobalPath}</code>
                    </span>
                  )}
                  {workspacePath && (
                    <span className="subtle">
                      Optional project override: <code className="mono">{workspacePath}</code>
                    </span>
                  )}
                </div>

                {spec.supportsGlobalInstall !== false && (
                  <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      icon={
                        clientInstallResult?.success || clientSummary.kind === 'ready' ? (
                          <Check size={13} />
                        ) : (
                          <FolderDown size={13} />
                        )
                      }
                      loading={installingClient === selectedIde}
                      onClick={() => void handleInstallClient(selectedIde)}
                    >
                      {clientSummary.kind === 'ready'
                        ? `Re-sync ${spec.displayName} Globally`
                        : clientSummary.kind === 'stale'
                          ? `Update / Sync ${spec.displayName} Globally`
                          : `Install / Sync ${spec.displayName} Globally`}
                    </Button>
                    {clientInstallResult && (
                      <span
                        className={clientInstallResult.success ? 'subtle' : 'text-danger'}
                        style={{ fontSize: 'var(--text-xs)' }}
                      >
                        {clientInstallResult.message || clientInstallResult.error}
                      </span>
                    )}
                  </div>
                )}

                {activeCliCommand && (
                  <div className="mcp-cli-box">
                    <Badge tone="neutral">{activeCliModeLabel} CLI</Badge>
                    <code className="mono truncate grow">{activeCliCommand}</code>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      icon={copiedKey === 'cli' ? <Check size={12} /> : <Copy size={12} />}
                      onClick={() => void copyText('cli', activeCliCommand, 'CLI command')}
                    >
                      {copiedKey === 'cli' ? 'Copied' : 'Copy CLI'}
                    </Button>
                  </div>
                )}

                {selectedIde === 'vscode' && (
                  <label className="mcp-legacy-toggle">
                    <input
                      type="checkbox"
                      checked={vscodeLegacy}
                      onChange={e => setVscodeLegacy(e.target.checked)}
                    />
                    <span>
                      Use legacy <code>.vscode/mcp.json</code> format (<code>servers</code> root key)
                    </span>
                  </label>
                )}

                <div className="mcp-snippet-wrap">
                  <pre className="mcp-snippet">{snippet}</pre>
                  <Button
                    type="button"
                    size="xs"
                    variant="tonal"
                    className="mcp-snippet__copy"
                    icon={copiedKey === 'snippet' ? <Check size={12} /> : <Copy size={12} />}
                    onClick={() =>
                      void copyText(
                        'snippet',
                        snippet,
                        `${spec.displayName} ${isTomlSnippet ? 'TOML' : 'JSON'} config`
                      )
                    }
                  >
                    {copiedKey === 'snippet' ? 'Copied' : isTomlSnippet ? 'Copy TOML' : 'Copy JSON'}
                  </Button>
                </div>

                <div className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                  {spec.notes}
                </div>
              </div>
            )}
          </div>

          {/* Endpoint strip & Server Port / Bearer configuration */}
          <form className="mcp-server-form" onSubmit={applyServerSettings}>
            <div className="mcp-server-form__row">
              <div className="col" style={{ gap: 4, width: 110 }}>
                <label className="mcp-label" htmlFor="mcp-port-input">
                  Loopback port
                </label>
                <input
                  id="mcp-port-input"
                  className="input mono"
                  value={portInput}
                  onChange={e => setPortInput(e.target.value)}
                  placeholder="3848"
                />
              </div>
              <div className="col grow" style={{ gap: 4, minWidth: 0 }}>
                <label className="mcp-label" htmlFor="mcp-token-input">
                  Optional Bearer token
                </label>
                <div className="row" style={{ gap: 6 }}>
                  <input
                    id="mcp-token-input"
                    className="input mono grow"
                    value={tokenInput}
                    onChange={e => setTokenInput(e.target.value)}
                    placeholder="Leave empty for passwordless 127.0.0.1 access"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    icon={<KeyRound size={12} />}
                    title="Generate random token"
                    onClick={() => setTokenInput(`neemo_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`)}
                  >
                    Generate
                  </Button>
                </div>
              </div>
              <div style={{ alignSelf: 'flex-end' }}>
                <Button type="submit" size="sm" variant="secondary" icon={<RefreshCw size={12} />} loading={saving}>
                  Apply
                </Button>
              </div>
            </div>

            {status?.url && (
              <div className="mcp-url-bar">
                <span className="mcp-url-bar__label">Endpoint</span>
                <code className="mcp-url-bar__val">{status.url}</code>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  icon={copiedKey === 'url' ? <Check size={12} /> : <Copy size={12} />}
                  onClick={() => void copyText('url', status.url, 'MCP URL')}
                >
                  {copiedKey === 'url' ? 'Copied' : 'Copy URL'}
                </Button>
              </div>
            )}
          </form>
        </div>

        <div className="dialog__footer">
          <Button variant="primary" onClick={() => setConnectModalOpen(false)}>
            Done
          </Button>
        </div>
      </div>
    </div>
  );
};
