import React, { useEffect, useMemo, useState } from 'react';
import { CircleCheck, CircleX, LoaderCircle, RotateCw, Save } from 'lucide-react';
import { ProjectMetadata, ProjectOverrideConfig } from '../../../shared/types';
import { useProjectHub } from '../../context/ProjectHubContext';
import { Button, Switch } from '../ui';
import { isLive } from '../projects/projectActions';
import { isMobileProject } from '../../../shared/mobile';

function envToText(env?: Record<string, string>): string {
  return Object.entries(env || {})
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function parseEnv(text: string): { env: Record<string, string>; error?: string } {
  const env: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) return { env, error: `Line ${i + 1}: use KEY=value` };
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return { env, error: `Line ${i + 1}: "${key}" is not a valid variable name` };
    env[key] = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return { env };
}

interface FormState {
  displayName: string;
  port: string;
  fallbacks: string;
  script: string;
  command: string;
  deviceCommand: string;
  androidPackage: string;
  mcpAllowedTools: string;
  mcpAllowSensitiveData: boolean;
  env: string;
}

function initialForm(p: ProjectMetadata): FormState {
  return {
    displayName: p.customDisplayName || '',
    port: String(p.preferredPort || p.configuredPort || ''),
    fallbacks: (p.fallbackPorts || []).join(', '),
    script: p.defaultScript || '',
    command: p.customCommand || '',
    deviceCommand: p.deviceRunCommand || '',
    androidPackage: p.androidPackage || '',
    mcpAllowedTools: (p.mcpAllowedTools || []).join(', '),
    mcpAllowSensitiveData: Boolean(p.mcpAllowSensitiveData),
    env: envToText(p.env)
  };
}

export const ProjectSettingsTab = React.memo(function ProjectSettingsTab({ project }: { project: ProjectMetadata }) {
  const { updateProjectConfig, restartProject, toast } = useProjectHub();
  const [form, setForm] = useState<FormState>(() => initialForm(project));
  const [saved, setSaved] = useState<FormState>(() => initialForm(project));
  const [saving, setSaving] = useState(false);
  const [portCheck, setPortCheck] = useState<{ state: 'idle' | 'checking' | 'free' | 'busy'; detail?: string }>({ state: 'idle' });

  // Pick up external changes (e.g. after a rescan) when the form is clean.
  useEffect(() => {
    const next = initialForm(project);
    if (JSON.stringify(form) === JSON.stringify(saved)) {
      setForm(next);
    }
    setSaved(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    project.customDisplayName,
    project.preferredPort,
    project.fallbackPorts,
    project.defaultScript,
    project.customCommand,
    project.deviceRunCommand,
    project.androidPackage,
    project.mcpAllowedTools,
    project.mcpAllowSensitiveData,
    project.env
  ]);

  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm(f => ({ ...f, [k]: e.target.value }));

  const portNum = Number(form.port);
  const portError = !form.port || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535 ? 'Enter a port between 1 and 65535' : undefined;
  const fallbackList = form.fallbacks
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number);
  const fallbackError = fallbackList.some(n => !Number.isInteger(n) || n < 1 || n > 65535) ? 'Use port numbers separated by commas' : undefined;
  const envParsed = useMemo(() => parseEnv(form.env), [form.env]);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const invalid = !!(portError || fallbackError || envParsed.error);
  const scripts = Object.keys(project.availableScripts || {});

  useEffect(() => setPortCheck({ state: 'idle' }), [form.port]);

  const checkPort = async () => {
    if (portError) return;
    setPortCheck({ state: 'checking' });
    const free = await window.projectHubAPI.checkPortAvailability(portNum);
    if (free) {
      setPortCheck({ state: 'free' });
      return;
    }
    const proc = await window.projectHubAPI.findPortProcess(portNum);
    const isSelf = project.allocatedPort === portNum && isLive(project.status);
    setPortCheck({ state: 'busy', detail: isSelf ? 'used by this project' : proc ? `used by ${proc.processName} (PID ${proc.pid})` : 'in use' });
  };

  const save = async () => {
    if (invalid) return;
    setSaving(true);
    const allowedToolTokens = form.mcpAllowedTools
      .split(/[,\s]+/)
      .map(s => s.trim())
      .filter(Boolean);
    const config: ProjectOverrideConfig = {
      // Empty strings clear an override.
      customDisplayName: form.displayName.trim(),
      preferredPort: portNum,
      fallbackPorts: fallbackList,
      defaultScript: form.script || project.defaultScript,
      customCommand: form.command.trim(),
      ...(isMobileProject(project) ? { deviceRunCommand: form.deviceCommand.trim() } : {}),
      androidPackage: form.androidPackage.trim(),
      mcpAllowedTools: allowedToolTokens,
      mcpAllowSensitiveData: form.mcpAllowSensitiveData,
      env: envParsed.env
    };
    const ok = await updateProjectConfig(project.id, config);
    setSaving(false);
    if (ok) {
      setSaved(form);
      if (isLive(project.status)) {
        toast('Saved. Restart the project to apply the changes.', 'success', { label: 'Restart now', onClick: () => restartProject(project.id) });
      } else {
        toast('Project settings saved', 'success');
      }
    } else {
      toast('Could not save the settings', 'error');
    }
  };

  return (
    <div className="workspace__scroll">
      <div style={{ maxWidth: 860 }}>
        <div className="card">
          <div className="card__body">
            <div className="form-row">
              <div>
                <div className="form-row__label">Display name</div>
                <div className="form-row__desc">Shown throughout Neemo. Leave empty to use the folder name.</div>
              </div>
              <input className="input" value={form.displayName} placeholder={project.name} onChange={set('displayName')} />
            </div>

            <div className="form-row">
              <div>
                <div className="form-row__label">Port</div>
                <div className="form-row__desc">Neemo always starts the project on this port and asks before using another one.</div>
              </div>
              <div className="col" style={{ gap: 6 }}>
                <div className="row">
                  <input className="input input--mono" style={{ width: 140 }} inputMode="numeric" value={form.port} onChange={set('port')} aria-invalid={!!portError} />
                  <Button size="sm" onClick={checkPort} disabled={!!portError} loading={portCheck.state === 'checking'}>
                    Check availability
                  </Button>
                  {portCheck.state === 'free' && (
                    <span className="row text-success" style={{ gap: 5, fontSize: 'var(--text-xs)' }}>
                      <CircleCheck size={14} /> Free
                    </span>
                  )}
                  {portCheck.state === 'busy' && (
                    <span className="row text-warning" style={{ gap: 5, fontSize: 'var(--text-xs)' }}>
                      <CircleX size={14} /> In use — {portCheck.detail}
                    </span>
                  )}
                </div>
                {portError && <span className="field__error">{portError}</span>}
              </div>
            </div>

            <div className="form-row">
              <div>
                <div className="form-row__label">Fallback ports</div>
                <div className="form-row__desc">Offered when the port is busy, and used on restart. Leave empty for automatic.</div>
              </div>
              <div className="col" style={{ gap: 6 }}>
                <input className="input input--mono" value={form.fallbacks} placeholder="e.g. 4300, 4400" onChange={set('fallbacks')} aria-invalid={!!fallbackError} />
                {fallbackError && <span className="field__error">{fallbackError}</span>}
              </div>
            </div>

            <div className="form-row">
              <div>
                <div className="form-row__label">Start script</div>
                <div className="form-row__desc">The package script Neemo runs. The port flag is added automatically.</div>
              </div>
              {scripts.length > 0 ? (
                <select className="select" value={form.script} onChange={set('script')}>
                  {scripts.map(s => (
                    <option key={s} value={s}>
                      {s} — {project.availableScripts[s]}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="subtle" style={{ fontSize: 'var(--text-sm)', paddingTop: 7 }}>
                  No package scripts detected — Neemo uses the framework's default command.
                </span>
              )}
            </div>

            <div className="form-row">
              <div>
                <div className="form-row__label">Custom command</div>
                <div className="form-row__desc">
                  Overrides the start script. Use <code className="mono">{'{port}'}</code> where the port should go.
                </div>
              </div>
              <input
                className="input input--mono"
                value={form.command}
                placeholder="e.g. npx ng serve --configuration dev --port {port}"
                onChange={set('command')}
              />
            </div>

            {isMobileProject(project) && (
              <div className="form-row">
                <div>
                  <div className="form-row__label">Run on device command</div>
                  <div className="form-row__desc">
                    Builds and installs the app from the Devices tab. Use <code className="mono">{'{device}'}</code> for the device and{' '}
                    <code className="mono">{'{port}'}</code> for the Metro port. Leave empty to pick it automatically.
                  </div>
                </div>
                <input
                  className="input input--mono"
                  value={form.deviceCommand}
                  placeholder="e.g. npx react-native run-android --mode debug --device {device} --no-packager --port {port}"
                  onChange={set('deviceCommand')}
                />
              </div>
            )}

            <div className="form-row">
              <div>
                <div className="form-row__label">Environment variables</div>
                <div className="form-row__desc">One KEY=value per line. Added on top of your system environment.</div>
              </div>
              <div className="col" style={{ gap: 6 }}>
                <textarea
                  className="textarea env-editor"
                  rows={5}
                  value={form.env}
                  placeholder={'NODE_OPTIONS=--max-old-space-size=4096\nAPI_URL=http://localhost:5000'}
                  onChange={set('env')}
                  aria-invalid={!!envParsed.error}
                  spellCheck={false}
                />
                {envParsed.error && <span className="field__error">{envParsed.error}</span>}
              </div>
            </div>

            <div className="form-row">
              <div>
                <div className="form-row__label">Android package ID (MCP &amp; WebView)</div>
                <div className="form-row__desc">
                  Links this project to its Android app package (e.g. <code>com.example.app</code>) for WebView inspection and MCP allow rules.
                </div>
              </div>
              <input
                className="input input--mono"
                value={form.androidPackage}
                placeholder="e.g. com.example.app"
                onChange={set('androidPackage')}
              />
            </div>

            <div className="form-row">
              <div>
                <div className="form-row__label">MCP tool permissions</div>
                <div className="form-row__desc">
                  Comma-separated MCP tools always allowed without approval for this project (e.g.{' '}
                  <code>manage_app:launch, manage_app:force_stop, webview_eval</code>).
                </div>
              </div>
              <div className="col" style={{ gap: 8 }}>
                <input
                  className="input input--mono"
                  value={form.mcpAllowedTools}
                  placeholder="e.g. manage_app:launch, manage_app:force_stop, webview_eval"
                  onChange={set('mcpAllowedTools')}
                />
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {['manage_app:launch', 'manage_app:force_stop', 'webview_eval', 'webview_navigate'].map(tok => (
                    <Button
                      key={tok}
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        const existing = form.mcpAllowedTools
                          .split(/[,\s]+/)
                          .map(s => s.trim())
                          .filter(Boolean);
                        if (!existing.includes(tok)) {
                          setForm(f => ({ ...f, mcpAllowedTools: [...existing, tok].join(', ') }));
                        }
                      }}
                    >
                      + {tok}
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            <div className="form-row">
              <div>
                <div className="form-row__label">Allow sensitive browser data in MCP</div>
                <div className="form-row__desc">
                  Off by default. When enabled, MCP tools may return <code>document.cookie</code>, <code>localStorage</code>, and{' '}
                  <code>Authorization</code> / <code>Cookie</code> / <code>Set-Cookie</code> headers for this project.
                </div>
              </div>
              <div style={{ paddingTop: 4 }}>
                <Switch
                  checked={form.mcpAllowSensitiveData}
                  onChange={v => setForm(f => ({ ...f, mcpAllowSensitiveData: v }))}
                  label={form.mcpAllowSensitiveData ? 'Allowed' : 'Redacted'}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="sticky-actions">
          <Button variant="primary" icon={<Save size={14} />} disabled={!dirty || invalid} loading={saving} onClick={save}>
            Save changes
          </Button>
          <Button variant="ghost" disabled={!dirty || saving} onClick={() => setForm(saved)}>
            Discard
          </Button>
          <span className="spacer" />
          {dirty ? (
            <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
              Unsaved changes
            </span>
          ) : isLive(project.status) ? (
            <Button variant="ghost" size="sm" icon={<RotateCw size={13} />} onClick={() => restartProject(project.id)}>
              Restart project
            </Button>
          ) : null}
          {saving && <LoaderCircle size={14} className="spin subtle" />}
        </div>
      </div>
    </div>
  );
});
