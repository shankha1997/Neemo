import React, { useEffect, useState } from 'react';
import { Bot, Check, Copy, FolderDown, Info, KeyRound, Plug, RefreshCw, X } from 'lucide-react';
import type { CursorGlobalInstallResult, SupportedIdeClient } from '../../../shared/mirror-types';
import { useHubActions, useProjectHub } from '../../context/ProjectHubContext';
import { installCursorGlobalConfig, setConnectModalOpen, updateMcpConfig, useMcpState } from '../../store/mcp';
import { Badge, Button, IconButton, Segmented } from '../ui';

type TransportMode = 'http' | 'stdio';

export const McpConnectDialog: React.FC = () => {
  const { toast } = useHubActions();
  const { settings } = useProjectHub();
  const mcp = useMcpState();

  const [selectedIde, setSelectedIde] = useState<SupportedIdeClient>('antigravity');
  const [transport, setTransport] = useState<TransportMode>('http');
  const [vscodeLegacy, setVscodeLegacy] = useState(false);
  const [portInput, setPortInput] = useState('3848');
  const [tokenInput, setTokenInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [installingCursor, setInstallingCursor] = useState(false);
  const [cursorInstallResult, setCursorInstallResult] = useState<CursorGlobalInstallResult | null>(null);

  useEffect(() => {
    if (!mcp.connectModalOpen) return;
    setPortInput(String(mcp.status?.port ?? settings?.mcpPort ?? 3848));
    setTokenInput(settings?.mcpBearerToken ?? '');
    setCursorInstallResult(null);
  }, [mcp.connectModalOpen, mcp.status?.port, settings?.mcpPort, settings?.mcpBearerToken]);

  if (!mcp.connectModalOpen) return null;

  const status = mcp.status;
  const spec = status?.configs.find(c => c.id === selectedIde) ?? status?.configs[0];
  const workspacePath =
    selectedIde === 'cursor'
      ? undefined
      : selectedIde === 'vscode' && vscodeLegacy && spec?.legacyWorkspacePath
        ? spec.legacyWorkspacePath
        : spec?.workspacePath;

  const snippet = (() => {
    if (!spec) return '';
    if (selectedIde === 'vscode' && vscodeLegacy) {
      return transport === 'http' ? spec.legacyHttpConfigJson || spec.httpConfigJson : spec.legacyStdioConfigJson || spec.stdioConfigJson;
    }
    return transport === 'http' ? spec.httpConfigJson : spec.stdioConfigJson;
  })();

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
      const next = await updateMcpConfig({
        enabled: true,
        port: parsedPort,
        bearerToken: tokenInput.trim()
      });
      if (next.running) toast(`MCP server listening on ${next.url}`, 'success');
      else toast(next.error || 'Could not start MCP server on that port', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleInstallCursorGlobal = async () => {
    if (installingCursor) return;
    setInstallingCursor(true);
    try {
      const res = await installCursorGlobalConfig(transport);
      setCursorInstallResult(res);
      if (!res.success) {
        toast(res.error || 'Could not update user-global Cursor mcp.json', 'error');
      } else if (res.status === 'already_present') {
        toast(res.message || 'Neemo is already configured in user-global mcp.json — left unchanged', 'info');
      } else {
        toast(res.message || 'Added Neemo to user-global Cursor mcp.json', 'success');
      }
    } finally {
      setInstallingCursor(false);
    }
  };

  return (
    <div className="dialog-backdrop" onMouseDown={e => e.target === e.currentTarget && setConnectModalOpen(false)}>
      <div className="dialog dialog--wide" role="dialog" aria-modal="true" aria-label="Connect external AI tools via MCP">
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
              Dual-protocol embedded MCP server (`2026-07-28` + `2025-03-26`) exposing {status?.toolCount ?? 0} device mirror and workspace tools on loopback only.
            </p>
          </div>
          <div className="dialog__close">
            <IconButton label="Close" size="sm" onClick={() => setConnectModalOpen(false)}>
              <X size={15} />
            </IconButton>
          </div>
        </div>

        <div className="dialog__body col" style={{ gap: 14 }}>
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

          {/* IDE Tabs */}
          <div className="col" style={{ gap: 10 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'space-between' }}>
              <Segmented<SupportedIdeClient>
                size="sm"
                value={selectedIde}
                onChange={setSelectedIde}
                options={[
                  { value: 'antigravity', label: 'Antigravity', icon: <Bot size={12} /> },
                  { value: 'claude-code', label: 'Claude Code' },
                  { value: 'cursor', label: 'Cursor' },
                  { value: 'vscode', label: 'VS Code' }
                ]}
              />

              <Segmented<TransportMode>
                size="sm"
                value={transport}
                onChange={setTransport}
                options={[
                  { value: 'http', label: 'Streamable HTTP' },
                  { value: 'stdio', label: 'Stdio Bridge' }
                ]}
              />
            </div>

            {spec && (
              <div className="mcp-config-card">
                {selectedIde === 'cursor' && (
                  <div className="callout callout--info" style={{ fontSize: 'var(--text-xs)' }}>
                    <Info size={14} style={{ flexShrink: 0 }} />
                    <span>
                      <strong>One-time install</strong> — add Neemo once to your user-global Cursor config and it works in every Cursor window.
                    </span>
                  </div>
                )}

                <div className="mcp-config-card__meta">
                  {selectedIde === 'cursor' ? (
                    <>
                      <span>
                        User-global (Windows): <code className="mono">{spec.windowsGlobalPath || '%USERPROFILE%\\.cursor\\mcp.json'}</code>
                      </span>
                      <span>
                        User-global (macOS &amp; Linux): <code className="mono">{spec.unixGlobalPath || '~/.cursor/mcp.json'}</code>
                      </span>
                    </>
                  ) : (
                    <>
                      <span>
                        Global: <code className="mono">{spec.globalPath}</code>
                      </span>
                      {workspacePath && (
                        <span>
                          Workspace: <code className="mono">{workspacePath}</code>
                        </span>
                      )}
                    </>
                  )}
                </div>

                {selectedIde === 'cursor' && (
                  <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      icon={cursorInstallResult?.success ? <Check size={13} /> : <FolderDown size={13} />}
                      loading={installingCursor}
                      onClick={() => void handleInstallCursorGlobal()}
                    >
                      {cursorInstallResult?.status === 'already_present'
                        ? 'Already in User-Global mcp.json'
                        : cursorInstallResult?.status === 'installed'
                          ? 'Installed in User-Global mcp.json'
                          : 'Install in User-Global mcp.json'}
                    </Button>
                    {cursorInstallResult && (
                      <span
                        className={cursorInstallResult.success ? 'subtle' : 'text-danger'}
                        style={{ fontSize: 'var(--text-xs)' }}
                      >
                        {cursorInstallResult.message || cursorInstallResult.error}
                      </span>
                    )}
                  </div>
                )}

                {spec.cliCommand && (
                  <div className="mcp-cli-box">
                    <code className="mono truncate">{spec.cliCommand}</code>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      icon={copiedKey === 'cli' ? <Check size={12} /> : <Copy size={12} />}
                      onClick={() => void copyText('cli', spec.cliCommand!, 'CLI command')}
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
                    onClick={() => void copyText('snippet', snippet, `${spec.displayName} config`)}
                  >
                    {copiedKey === 'snippet' ? 'Copied' : 'Copy JSON'}
                  </Button>
                </div>

                <div className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                  {spec.notes}
                </div>
              </div>
            )}
          </div>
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
