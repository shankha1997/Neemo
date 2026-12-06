import React, { useEffect, useState } from 'react';
import { Bot, Check, FolderOpen, Monitor, Moon, Plug, Plus, RefreshCw, Sun, Trash2, CircleCheck } from 'lucide-react';
import { useProjectHub } from '../../context/ProjectHubContext';
import { Badge, Button, IconButton, Kbd, Segmented, Switch } from '../ui';
import { folderName } from '../../lib/format';
import { ACCENTS, DEFAULT_ACCENT, accentGradient } from '../../../shared/accents';
import { useStartup } from '../../store/startup';
import {
  AI_CLIENT_ORDER,
  formatAllClientsInstallToast,
  installAllClientsGlobal,
  setConnectModalOpen,
  summarizeClientStatus,
  updateMcpConfig,
  updateMcpPolicySettings,
  useMcpState
} from '../../store/mcp';
import type { McpToolAllowRule } from '../../../shared/types';

const SHORTCUTS: Array<[string, string]> = [
  ['Ctrl K', 'Search projects and actions'],
  ['Ctrl ,', 'Open settings'],
  ['Alt ←', 'Go back'],
  ['F12', 'Toggle DevTools in the Neemo browser'],
  ['Ctrl R / Ctrl Shift R', 'Reload / hard reload the page in the Neemo browser'],
  ['Ctrl L', 'Focus the address bar in the Neemo browser'],
  ['Ctrl Shift J', 'Open the Console in the Neemo browser']
];

export const SettingsView: React.FC = () => {
  const { settings, saveSettings, selectDirectory, scanProjects, isScanning, projects, toast, navigate, resolvedTheme } = useProjectHub();
  const startup = useStartup();
  const mcp = useMcpState();
  const [depth, setDepth] = useState(settings?.maxScanDepth ?? 4);
  const [mcpPort, setMcpPort] = useState(String(settings?.mcpPort ?? 3848));
  const [mcpToken, setMcpToken] = useState(settings?.mcpBearerToken ?? '');
  const [ruleTool, setRuleTool] = useState('manage_app:launch');
  const [rulePackage, setRulePackage] = useState('');
  const [savedFlash, setSavedFlash] = useState(false);
  const [syncingClients, setSyncingClients] = useState(false);

  useEffect(() => {
    if (settings) {
      setDepth(settings.maxScanDepth);
      setMcpPort(String(settings.mcpPort ?? 3848));
      setMcpToken(settings.mcpBearerToken ?? '');
    }
  }, [settings?.maxScanDepth, settings?.mcpPort, settings?.mcpBearerToken]);

  if (!settings) return null;

  const flashSaved = () => {
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1400);
  };
  const save = async (partial: Parameters<typeof saveSettings>[0]) => {
    await saveSettings(partial, { silent: true });
    flashSaved();
  };
  const syncGlobalClients = async (flashOnSuccess = false) => {
    if (syncingClients) return;
    setSyncingClients(true);
    try {
      const res = await installAllClientsGlobal({ transport: 'stdio', mode: 'sync' });
      const msg = formatAllClientsInstallToast(res);
      toast(msg.text, msg.type);
      if (flashOnSuccess && res.errorCount === 0) flashSaved();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not sync global AI configs', 'error');
    } finally {
      setSyncingClients(false);
    }
  };

  const others = settings.rootDirectories.filter(d => d !== settings.activeRootDirectory);

  return (
    <div className="page page--narrow">
      <div className="page__header">
        <div>
          <h1 className="page__title">Settings</h1>
          <p className="page__subtitle">Changes are saved automatically.</p>
        </div>
        {savedFlash && (
          <span className="page__actions row text-success" style={{ fontSize: 'var(--text-sm)', gap: 6 }}>
            <CircleCheck size={15} /> Saved
          </span>
        )}
      </div>

      <div className="card">
        <div className="card__body">
          <div className="form-row">
            <div>
              <div className="form-row__label">Projects folder</div>
              <div className="form-row__desc">Neemo scans this folder for projects. {projects.length} found.</div>
            </div>
            <div className="col" style={{ gap: 10 }}>
              <div className="share-url" style={{ fontFamily: 'var(--font-sans)' }}>
                <FolderOpen size={15} className="subtle" />
                <span className="grow truncate selectable" title={settings.activeRootDirectory}>
                  {settings.activeRootDirectory || 'No folder selected'}
                </span>
              </div>
              <div className="row">
                <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => selectDirectory()}>
                  Choose folder
                </Button>
                <Button size="sm" variant="ghost" icon={<RefreshCw size={13} />} loading={isScanning} disabled={!settings.activeRootDirectory} onClick={() => scanProjects()}>
                  Rescan now
                </Button>
              </div>
              {others.length > 0 && (
                <div className="col" style={{ gap: 6, marginTop: 4 }}>
                  <span className="field__label">Recent folders</span>
                  {others.map(dir => (
                    <div key={dir} className="row" style={{ gap: 6 }}>
                      <span className="grow truncate subtle" style={{ fontSize: 'var(--text-sm)' }} title={dir}>
                        {folderName(dir)} <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>— {dir}</span>
                      </span>
                      <Button size="xs" onClick={() => scanProjects(dir)}>
                        Switch
                      </Button>
                      <IconButton label="Remove from recent folders" size="xs" onClick={() => save({ rootDirectories: settings.rootDirectories.filter(d => d !== dir) })}>
                        <Trash2 size={12} />
                      </IconButton>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="form-row">
            <div>
              <div className="form-row__label">Scan depth</div>
              <div className="form-row__desc">How many folder levels Neemo looks into. Increase it if nested projects are missing.</div>
            </div>
            <div className="row" style={{ gap: 14 }}>
              <input
                type="range"
                min={1}
                max={8}
                value={depth}
                style={{ width: 240, accentColor: 'var(--accent)' }}
                onChange={e => setDepth(Number(e.target.value))}
                onPointerUp={() => depth !== settings.maxScanDepth && save({ maxScanDepth: depth })}
                onKeyUp={() => depth !== settings.maxScanDepth && save({ maxScanDepth: depth })}
              />
              <span className="mono" style={{ minWidth: 70 }}>
                {depth} {depth === 1 ? 'level' : 'levels'}
              </span>
            </div>
          </div>

          <div className="form-row">
            <div>
              <div className="form-row__label">Scan on startup</div>
              <div className="form-row__desc">Refresh the project list every time Neemo opens.</div>
            </div>
            <div style={{ paddingTop: 4 }}>
              <Switch checked={settings.autoScanOnStartup} onChange={v => save({ autoScanOnStartup: v })} label={settings.autoScanOnStartup ? 'On' : 'Off'} />
            </div>
          </div>

          {startup.status?.supported && (
            <div className="form-row">
              <div>
                <div className="form-row__label">Start with Windows</div>
                <div className="form-row__desc">
                  Open Neemo automatically when you sign in to Windows. Switch it off here at any time, or in Windows Settings › Apps › Startup.
                </div>
              </div>
              <div style={{ paddingTop: 4 }}>
                <Switch
                  checked={startup.status.enabled}
                  onChange={async v => {
                    const next = await startup.setEnabled(v);
                    if (next?.enabled === v) flashSaved();
                    else toast('Windows did not accept the change. Check Settings › Apps › Startup.', 'error');
                  }}
                  label={startup.status.enabled ? 'On' : 'Off'}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="section__header" style={{ marginTop: 28 }}>
        <h2 className="section__title">Neemo browser</h2>
      </div>
      <div className="card">
        <div className="card__body">
          <div className="form-row">
            <div>
              <div className="form-row__label">Open automatically</div>
              <div className="form-row__desc">Open frontend projects in the Neemo browser as soon as their dev server is ready.</div>
            </div>
            <div style={{ paddingTop: 4 }}>
              <Switch
                checked={settings.openBrowserOnStart !== false}
                onChange={v => save({ openBrowserOnStart: v })}
                label={settings.openBrowserOnStart !== false ? 'On' : 'Off'}
              />
            </div>
          </div>
          <div className="form-row">
            <div>
              <div className="form-row__label">How capture works</div>
            </div>
            <p className="subtle" style={{ fontSize: 'var(--text-sm)', lineHeight: 1.6 }}>
              The Neemo browser is Chromium running your app exactly like Chrome — no scripts are injected. Chromium DevTools is docked inside it
              from the first request, and Neemo reads the same data through the Chrome DevTools Protocol: real request headers (including
              cookies), payloads, responses and timings. “Copy as cURL” therefore replays a request identically in Bruno, Postman or a terminal.
            </p>
          </div>
        </div>
      </div>

      <div className="section__header" style={{ marginTop: 28 }}>
        <h2 className="section__title">AI Tools &amp; MCP Server</h2>
      </div>
      <div className="card">
        <div className="card__body">
          <div className="form-row">
            <div>
              <div className="form-row__label">Embedded MCP server</div>
              <div className="form-row__desc">
                Allow AI tools (Google Antigravity, Claude Code, Cursor, Grok Build, VS Code Copilot) to inspect and control mirrored Android devices and Neemo workspaces.
              </div>
            </div>
            <div style={{ paddingTop: 4 }}>
              <Switch
                checked={settings.mcpEnabled !== false}
                onChange={v => {
                  save({ mcpEnabled: v });
                  void updateMcpConfig({ enabled: v });
                }}
                label={mcp.status?.running ? `Listening :${mcp.status.port}` : settings.mcpEnabled !== false ? 'Starting' : 'Off'}
              />
            </div>
          </div>

          <div className="form-row">
            <div>
              <div className="form-row__label">Auto-connect AI editors globally</div>
              <div className="form-row__desc">
                Automatically keep user-global MCP configs and Neemo instructions synced for Antigravity, Claude Code, Cursor, Grok Build, and VS Code so projects never need local scripts or <code>.mcp.json</code>.
              </div>
            </div>
            <div className="col" style={{ gap: 10 }}>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <Switch
                  checked={settings.mcpAutoConfigureClients !== false}
                  onChange={v => {
                    void save({ mcpAutoConfigureClients: v });
                    if (v) void syncGlobalClients(false);
                  }}
                  label={settings.mcpAutoConfigureClients !== false ? 'On' : 'Off'}
                />
                {mcp.clientsStatus.length > 0 && (() => {
                  const readyCount = AI_CLIENT_ORDER.filter(
                    c => summarizeClientStatus(mcp.clientsStatus.find(s => s.clientId === c.id)).kind === 'ready'
                  ).length;
                  return (
                    <Badge tone={readyCount === AI_CLIENT_ORDER.length ? 'success' : 'neutral'}>
                      {readyCount}/{AI_CLIENT_ORDER.length} ready
                    </Badge>
                  );
                })()}
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<RefreshCw size={13} />}
                  loading={syncingClients}
                  onClick={() => void syncGlobalClients(true)}
                >
                  Sync Global AI Configs
                </Button>
              </div>
            </div>
          </div>

          <div className="form-row">
            <div>
              <div className="form-row__label">Loopback port &amp; auth</div>
              <div className="form-row__desc">Bound strictly to 127.0.0.1 with DNS-rebinding Origin verification.</div>
            </div>
            <div className="col" style={{ gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                <input
                  className="input mono"
                  style={{ width: 96 }}
                  value={mcpPort}
                  onChange={e => setMcpPort(e.target.value)}
                  placeholder="3848"
                />
                <input
                  className="input mono grow"
                  value={mcpToken}
                  onChange={e => setMcpToken(e.target.value)}
                  placeholder="Optional Bearer token"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    const p = Number.parseInt(mcpPort.trim(), 10);
                    if (!Number.isFinite(p) || p < 1024 || p > 65535) {
                      toast('MCP port must be 1024–65535', 'error');
                      return;
                    }
                    // No `enabled` here: changing the port or token must not switch a stopped server back on.
                    void updateMcpConfig({ port: p, bearerToken: mcpToken.trim() }).then(s => {
                      if (!s.enabled) toast('Saved. The MCP server is off.', 'success');
                      else if (s.running) toast(`MCP listening on ${s.url}`, 'success');
                      else toast(s.error || 'Could not bind MCP port', 'error');
                    });
                  }}
                >
                  Apply
                </Button>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <Button size="sm" variant="primary" icon={<Plug size={13} />} onClick={() => setConnectModalOpen(true)}>
                  Connect AI Tool
                </Button>
                <Button size="sm" variant="ghost" icon={<Bot size={13} />} onClick={() => navigate({ name: 'mcp' })}>
                  Open AI Agents View
                </Button>
              </div>
            </div>
          </div>

          <div className="form-row">
            <div>
              <div className="form-row__label">Always allow read-only tools</div>
              <div className="form-row__desc">
                Read-only inspection tools (<code>list_*</code>, <code>get_*</code>, <code>webview_query</code>, <code>webview_ancestors</code>,{' '}
                <code>webview_matched_styles</code>, <code>webview_focus_state</code>, <code>webview_screenshot</code>, <code>webview_console</code>,{' '}
                <code>webview_network</code>) never prompt for approval.
              </div>
            </div>
            <div style={{ paddingTop: 4 }}>
              <Switch
                checked={settings.mcpAlwaysAllowReadOnly !== false}
                onChange={v => {
                  void updateMcpPolicySettings({ alwaysAllowReadOnly: v });
                  flashSaved();
                }}
                label={settings.mcpAlwaysAllowReadOnly !== false ? 'On' : 'Off'}
              />
            </div>
          </div>

          <div className="form-row">
            <div>
              <div className="form-row__label">Tool allow list</div>
              <div className="form-row__desc">
                Skip approval prompts for specific tools or apps (for example <code>manage_app:launch</code> / <code>manage_app:force_stop</code> for{' '}
                <code>com.example.app</code>, or <code>webview_eval</code>).
              </div>
            </div>
            <div className="col" style={{ gap: 8 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <select className="select" style={{ minWidth: 190 }} value={ruleTool} onChange={e => setRuleTool(e.target.value)}>
                  <option value="manage_app:launch">manage_app:launch</option>
                  <option value="manage_app:force_stop">manage_app:force_stop</option>
                  <option value="manage_app:clear_data">manage_app:clear_data</option>
                  <option value="manage_app:install_apk">manage_app:install_apk</option>
                  <option value="webview_eval">webview_eval</option>
                  <option value="webview_navigate">webview_navigate</option>
                  <option value="tap">tap</option>
                  <option value="swipe">swipe</option>
                  <option value="type_text">type_text</option>
                  <option value="open_url">open_url</option>
                  <option value="*">* (all mutating tools)</option>
                </select>
                <input
                  className="input input--mono grow"
                  style={{ minWidth: 180 }}
                  value={rulePackage}
                  onChange={e => setRulePackage(e.target.value)}
                  placeholder="Package (optional, e.g. com.example.app)"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Plus size={13} />}
                  onClick={() => {
                    const [tool, action] = ruleTool.split(':');
                    const pkg = rulePackage.trim();
                    const newRule: McpToolAllowRule = {
                      tool: tool || '*',
                      ...(action ? { action } : {}),
                      ...(pkg ? { packageName: pkg } : {})
                    };
                    const current = settings.mcpAllowRules ?? [];
                    void updateMcpPolicySettings({ allowRules: [...current, newRule] }).then(() => {
                      setRulePackage('');
                      flashSaved();
                    });
                  }}
                >
                  Add rule
                </Button>
              </div>
              {(settings.mcpAllowRules ?? []).length > 0 && (
                <div className="col" style={{ gap: 6 }}>
                  {(settings.mcpAllowRules ?? []).map((rule, idx) => {
                    const label = `${rule.tool}${rule.action ? `:${rule.action}` : ''}`;
                    return (
                      <div key={`${label}-${rule.packageName || '*'}-${rule.projectId || ''}-${idx}`} className="row" style={{ gap: 8 }}>
                        <code className="mono" style={{ fontSize: 'var(--text-xs)' }}>
                          {label}
                        </code>
                        <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                          {rule.packageName ? `for ${rule.packageName}` : rule.projectId ? `project ${rule.projectId}` : 'for any app'}
                        </span>
                        <span className="spacer" />
                        <IconButton
                          label="Remove allow rule"
                          size="xs"
                          onClick={() => {
                            const next = (settings.mcpAllowRules ?? []).filter((_, i) => i !== idx);
                            void updateMcpPolicySettings({ allowRules: next }).then(flashSaved);
                          }}
                        >
                          <Trash2 size={12} />
                        </IconButton>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="section__header" style={{ marginTop: 28 }}>
        <h2 className="section__title">Appearance</h2>
      </div>
      <div className="card">
        <div className="card__body">
          <div className="form-row">
            <div>
              <div className="form-row__label">Theme</div>
              <div className="form-row__desc">System follows your Windows setting.</div>
            </div>
            <div>
              <Segmented
                value={settings.theme}
                onChange={v => save({ theme: v })}
                options={[
                  { value: 'dark', label: 'Dark', icon: <Moon size={13} /> },
                  { value: 'light', label: 'Light', icon: <Sun size={13} /> },
                  { value: 'system', label: 'System', icon: <Monitor size={13} /> }
                ]}
              />
            </div>
          </div>
          <div className="form-row">
            <div>
              <div className="form-row__label">Accent colour</div>
              <div className="form-row__desc">Buttons, highlights and the glow behind the window take the gradient; links and borders its first colour. Each has its own shades for dark and light.</div>
            </div>
            <div className="accent-picker" role="radiogroup" aria-label="Accent colour">
              {ACCENTS.map(a => {
                const selected = (settings.accent || DEFAULT_ACCENT) === a.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={a.label}
                    title={a.label}
                    className="accent-swatch"
                    style={{ '--swatch': accentGradient(a, resolvedTheme === 'light' ? 'light' : 'dark'), '--swatch-solid': a[resolvedTheme === 'light' ? 'light' : 'dark'][0] } as React.CSSProperties}
                    onClick={() => save({ accent: a.id })}
                  >
                    {selected && <Check size={14} strokeWidth={3} />}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="form-row">
            <div>
              <div className="form-row__label">Reduce transparency</div>
              <div className="form-row__desc">Solid panels instead of glass. Easier to read, and a little lighter on the GPU.</div>
            </div>
            <div style={{ paddingTop: 4 }}>
              <Switch
                checked={!!settings.reduceTransparency}
                onChange={v => save({ reduceTransparency: v })}
                label={settings.reduceTransparency ? 'On' : 'Off'}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="section__header" style={{ marginTop: 28 }}>
        <h2 className="section__title">Keyboard shortcuts</h2>
      </div>
      <div className="card">
        <div className="card__body">
          <div className="kv" style={{ gridTemplateColumns: 'minmax(180px, max-content) 1fr' }}>
            {SHORTCUTS.map(([keys, desc]) => (
              <React.Fragment key={keys}>
                <dt>
                  <Kbd>{keys}</Kbd>
                </dt>
                <dd className="muted">{desc}</dd>
              </React.Fragment>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
