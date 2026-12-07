import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Plug, Power, RefreshCw, Share2 } from 'lucide-react';
import { useProjectHub } from '../../context/ProjectHubContext';
import { FrameworkIcon } from '../../assets/FrameworkIcons';
import { projectName, projectPort } from '../../lib/format';
import { ProjectMetadata } from '../../../shared/types';
import { Badge, Button, CopyButton, Dialog, EmptyState, IconButton, SearchInput, StatusPill, Switch } from '../ui';
import { RunButton } from '../projects/projectActions';
import { ShareSheet } from '../workspace/ShareSheet';
import { isSystemProcess, processLabel } from './portInspector';

type Listener = { port: number; pid: number; command: string; self: boolean };
const REFRESH_MS = 4000;

export const PortsView: React.FC = () => {
  const { projects, portForwards, openExternal, openProject, toast } = useProjectHub();
  const [listeners, setListeners] = useState<Listener[] | null>(null);
  const [query, setQuery] = useState('');
  const [showSystem, setShowSystem] = useState(false);
  const [shareId, setShareId] = useState<string | null>(null);
  const [confirmKill, setConfirmKill] = useState<{ port: number; pid?: number; name?: string } | null>(null);
  const [killing, setKilling] = useState(false);

  const refresh = async () => setListeners(await window.projectHubAPI.listListeningPorts());
  // Live while the page is shown: netstat every few seconds, skipped while the window is hidden.
  useEffect(() => {
    refresh();
    const t = setInterval(() => document.visibilityState === 'visible' && refresh(), REFRESH_MS);
    return () => clearInterval(t);
  }, []);

  const live = useMemo(() => projects.filter(p => p.status === 'running' || p.status === 'starting' || p.status === 'stopping'), [projects]);
  const sortedAll = useMemo(() => [...projects].sort((a, b) => projectPort(a) - projectPort(b)), [projects]);
  const portOwners = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const p of projects) {
      const port = p.preferredPort || p.configuredPort;
      map.set(port, [...(map.get(port) || []), projectName(p)]);
    }
    return map;
  }, [projects]);

  const q = query.trim().toLowerCase();
  const rows = useMemo(
    () =>
      (listeners ?? [])
        .map(l => ({ ...l, name: l.self ? 'Neemo' : processLabel(l.command, l.pid), project: live.find(p => projectPort(p) === l.port) }))
        .filter(r => showSystem || r.project || !isSystemProcess(r.command, r.pid))
        .filter(r => !q || String(r.port).startsWith(q) || r.name.toLowerCase().includes(q) || (r.project && projectName(r.project).toLowerCase().includes(q)))
        .sort((a, b) => Number(!!b.project) - Number(!!a.project) || a.port - b.port),
    [listeners, live, showSystem, q]
  );
  const askedPort = /^\d{1,5}$/.test(q) && Number(q) <= 65535 ? Number(q) : null;
  const askedFree = askedPort !== null && listeners !== null && !listeners.some(l => l.port === askedPort);
  const shareProject = shareId ? projects.find(p => p.id === shareId) : undefined;

  const kill = async () => {
    if (!confirmKill) return;
    setKilling(true);
    const res = await window.projectHubAPI.killPortProcess(confirmKill.port);
    setKilling(false);
    setConfirmKill(null);
    if (res.success) toast(`Port ${confirmKill.port} is free now`, 'success');
    else toast(res.error || `Could not free port ${confirmKill.port}`, 'error');
    refresh();
  };

  const shareCell = (p: ProjectMetadata) => {
    const fwd = portForwards.find(f => f.projectId === p.id && f.isActive);
    const url = fwd ? fwd.publicUrl || fwd.networkUrl || fwd.localUrl : '';
    return fwd ? (
      <span className="row" style={{ gap: 6 }}>
        <Badge tone="success">{fwd.mode === 'public' ? 'Public' : fwd.mode === 'lan' ? 'LAN' : 'Local'}</Badge>
        <span className="mono truncate" style={{ maxWidth: 150, fontSize: 'var(--text-xs)' }} title={url}>
          {url}
        </span>
        <CopyButton size="xs" text={url} label="Copy link" />
        <IconButton label="Open shared link" size="sm" onClick={() => openExternal(url)}>
          <ExternalLink size={14} />
        </IconButton>
      </span>
    ) : (
      <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
        Not shared
      </span>
    );
  };

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <h1 className="page__title">Port inspector</h1>
          <p className="page__subtitle">Every port listening on this PC, which program holds it, and which project it belongs to.</p>
        </div>
      </div>

      <section>
        <div className="section__header">
          <h2 className="section__title">Listening now</h2>
          <span className="section__hint">{listeners ? `${rows.length} shown · updates every few seconds` : 'Reading ports…'}</span>
          <div className="row section__end" style={{ gap: 10 }}>
            <SearchInput size="sm" value={query} onChange={setQuery} placeholder="Port, program or project" />
            <Switch size="sm" checked={showSystem} onChange={setShowSystem} label="Windows services" />
            <IconButton label="Refresh now" size="sm" onClick={refresh}>
              <RefreshCw size={14} />
            </IconButton>
          </div>
        </div>
        {askedFree && (
          <div className="callout" style={{ marginBottom: 10 }}>
            <Plug size={15} className="text-success" />
            <span>
              Port <strong className="mono">{askedPort}</strong> is free.
              {portOwners.get(askedPort!) && ` It is the port of ${portOwners.get(askedPort!)!.join(', ')}.`}
            </span>
          </div>
        )}
        <div className="card table-wrap">
          {listeners && rows.length === 0 ? (
            <EmptyState icon={<Plug size={22} />} title={q ? 'No matching ports' : 'Nothing listening'} text={q ? 'Try another port, program or project name.' : 'No dev servers or other programs are listening right now.'} />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Port</th>
                  <th>Program</th>
                  <th>Project</th>
                  <th>Sharing</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const p = r.project;
                  const wanted = !p ? portOwners.get(r.port) : undefined;
                  return (
                    <tr key={r.port}>
                      <td>
                        <span className={`port-chip${p ? ' port-chip--live' : ''}`}>:{r.port}</span>
                      </td>
                      <td title={r.command || undefined}>
                        <span style={{ fontWeight: 500 }}>{r.name}</span>
                        <span className="subtle mono" style={{ marginLeft: 8, fontSize: 'var(--text-2xs)' }}>
                          PID {r.pid}
                        </span>
                      </td>
                      <td>
                        {p ? (
                          <button type="button" className="row" style={{ gap: 8 }} onClick={() => openProject(p.id)}>
                            <span className="fw-tile fw-tile--sm">
                              <FrameworkIcon framework={p.framework} size={15} />
                            </span>
                            <span className="truncate" style={{ fontWeight: 600, maxWidth: 180 }} title={projectName(p)}>
                              {projectName(p)}
                            </span>
                            <StatusPill status={p.status} />
                          </button>
                        ) : wanted ? (
                          <Badge tone="warning" title="A project wants this port but something else holds it">
                            blocks {wanted.join(', ')}
                          </Badge>
                        ) : (
                          <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                            —
                          </span>
                        )}
                      </td>
                      <td>{p ? shareCell(p) : null}</td>
                      <td>
                        <div className="table__actions">
                          {p ? (
                            <>
                              <Button size="sm" variant="secondary" icon={<Share2 size={13} />} onClick={() => setShareId(p.id)}>
                                Share
                              </Button>
                              <RunButton project={p} variant="quiet" />
                            </>
                          ) : r.self ? null : (
                            <Button size="sm" variant="ghost" icon={<Power size={13} />} onClick={() => setConfirmKill({ port: r.port, pid: r.pid, name: r.name })}>
                              Free
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section className="section">
        <div className="section__header">
          <h2 className="section__title">Project ports</h2>
          <span className="section__hint">The port each project starts on</span>
        </div>
        <div className="card table-wrap">
          {sortedAll.length === 0 ? (
            <EmptyState title="No projects yet" />
          ) : (
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>Port</th>
                  <th>Project</th>
                  <th>Fallbacks</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {sortedAll.map(p => {
                  const port = p.preferredPort || p.configuredPort;
                  const shared = (portOwners.get(port) || []).length > 1;
                  return (
                    <tr key={p.id} style={{ cursor: 'pointer' }} onClick={() => openProject(p.id, 'settings')}>
                      <td>
                        <span className={`port-chip${p.status === 'running' ? ' port-chip--live' : ''}`}>:{port}</span>
                        {shared && (
                          <Badge tone="warning" className="" title="Several projects use this port — only one can run at a time">
                            shared
                          </Badge>
                        )}
                      </td>
                      <td>
                        <span className="row" style={{ gap: 8 }}>
                          <FrameworkIcon framework={p.framework} size={14} />
                          {projectName(p)}
                        </span>
                      </td>
                      <td className="mono subtle" style={{ fontSize: 'var(--text-xs)' }}>
                        {p.fallbackPorts?.length ? p.fallbackPorts.slice(0, 4).join(', ') : 'auto'}
                      </td>
                      <td>
                        <StatusPill status={p.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {shareProject && <ShareSheet project={shareProject} onClose={() => setShareId(null)} />}

      <Dialog
        open={!!confirmKill}
        onClose={() => setConfirmKill(null)}
        tone="danger"
        icon={<Power size={20} />}
        title={`Free port ${confirmKill?.port}?`}
        description={
          <>
            This force-stops {confirmKill?.name ? <strong>{confirmKill.name}</strong> : 'the process'}
            {confirmKill?.pid ? ` (PID ${confirmKill.pid})` : ''} and everything it started. Unsaved work in that program is lost.
          </>
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmKill(null)}>
              Cancel
            </Button>
            <Button variant="danger-solid" loading={killing} onClick={kill}>
              Stop process
            </Button>
          </>
        }
      />
    </div>
  );
};
