import React, { useMemo, useState } from 'react';
import { CircleCheck, CircleX, ExternalLink, Globe, Laptop, Power, Search, Share2, Wifi } from 'lucide-react';
import { useProjectHub } from '../../context/ProjectHubContext';
import { FrameworkIcon } from '../../assets/FrameworkIcons';
import { projectName, projectPort } from '../../lib/format';
import { Badge, Button, CopyButton, Dialog, Dropdown, EmptyState, IconButton, StatusPill } from '../ui';
import { RunButton } from '../projects/projectActions';

type Lookup = { state: 'idle' } | { state: 'checking' } | { state: 'free'; port: number } | { state: 'busy'; port: number; pid?: number; name?: string; projectName?: string };

export const PortsView: React.FC = () => {
  const { projects, portForwards, startPortForward, stopPortForward, openExternal, openProject, toast } = useProjectHub();
  const live = useMemo(() => projects.filter(p => p.status === 'running' || p.status === 'starting'), [projects]);
  const [portInput, setPortInput] = useState('');
  const [lookup, setLookup] = useState<Lookup>({ state: 'idle' });
  const [confirmKill, setConfirmKill] = useState<{ port: number; pid?: number; name?: string } | null>(null);
  const [killing, setKilling] = useState(false);

  const sortedAll = useMemo(() => [...projects].sort((a, b) => projectPort(a) - projectPort(b)), [projects]);
  const portOwners = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const p of projects) {
      const port = p.preferredPort || p.configuredPort;
      map.set(port, [...(map.get(port) || []), projectName(p)]);
    }
    return map;
  }, [projects]);

  const runLookup = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const port = Number(portInput);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      toast('Enter a port between 1 and 65535', 'info');
      return;
    }
    setLookup({ state: 'checking' });
    const free = await window.projectHubAPI.checkPortAvailability(port);
    if (free) {
      setLookup({ state: 'free', port });
      return;
    }
    const proc = await window.projectHubAPI.findPortProcess(port);
    const owner = live.find(p => projectPort(p) === port);
    setLookup({ state: 'busy', port, pid: proc?.pid, name: proc?.processName, projectName: owner ? projectName(owner) : undefined });
  };

  const kill = async () => {
    if (!confirmKill) return;
    setKilling(true);
    const res = await window.projectHubAPI.killPortProcess(confirmKill.port);
    setKilling(false);
    setConfirmKill(null);
    if (res.success) {
      toast(`Port ${confirmKill.port} is free now`, 'success');
      setLookup({ state: 'free', port: confirmKill.port });
    } else {
      toast(res.error || `Could not free port ${confirmKill.port}`, 'error');
    }
  };

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <h1 className="page__title">Ports & Sharing</h1>
          <p className="page__subtitle">See what is listening, share dev servers with other devices and free stuck ports.</p>
        </div>
      </div>

      <section>
        <div className="section__header">
          <h2 className="section__title">Running dev servers</h2>
          <span className="section__hint">{live.length ? `${live.length} listening` : 'none running'}</span>
        </div>
        <div className="card" style={{ overflow: 'hidden' }}>
          {live.length === 0 ? (
            <EmptyState icon={<Share2 size={22} />} title="No dev servers running" text="Start a project to share it on your network or through a public dev tunnel." />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Port</th>
                  <th>Status</th>
                  <th>Sharing</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {live.map(p => {
                  const fwd = portForwards.find(f => f.projectId === p.id && f.isActive);
                  const shareUrl = fwd ? fwd.publicUrl || fwd.networkUrl || fwd.localUrl : '';
                  return (
                    <tr key={p.id}>
                      <td>
                        <button type="button" className="row" style={{ gap: 10 }} onClick={() => openProject(p.id, 'sharing')}>
                          <span className="fw-tile fw-tile--sm">
                            <FrameworkIcon framework={p.framework} size={15} />
                          </span>
                          <span style={{ fontWeight: 600 }}>{projectName(p)}</span>
                        </button>
                      </td>
                      <td>
                        <span className="port-chip port-chip--live">:{projectPort(p)}</span>
                        {p.pid && <span className="subtle mono" style={{ marginLeft: 8, fontSize: 'var(--text-2xs)' }}>PID {p.pid}</span>}
                      </td>
                      <td>
                        <StatusPill status={p.status} />
                      </td>
                      <td>
                        {fwd ? (
                          <span className="row" style={{ gap: 6 }}>
                            <Badge tone="success">{fwd.mode === 'public' ? 'Public' : fwd.mode === 'lan' ? 'LAN' : 'Local'}</Badge>
                            <span className="mono truncate" style={{ maxWidth: 260, fontSize: 'var(--text-xs)' }} title={shareUrl}>
                              {shareUrl}
                            </span>
                            <CopyButton size="xs" text={shareUrl} label="Copy link" />
                          </span>
                        ) : (
                          <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                            Not shared
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="table__actions">
                          {fwd ? (
                            <>
                              <IconButton label="Open shared link" size="sm" onClick={() => openExternal(shareUrl)}>
                                <ExternalLink size={14} />
                              </IconButton>
                              <Button size="sm" variant="ghost" onClick={() => stopPortForward(p.id)}>
                                Stop sharing
                              </Button>
                            </>
                          ) : (
                            <Dropdown
                              items={[
                                { key: 'lan', label: 'Share on local network', description: 'Phones and laptops on the same Wi-Fi', icon: <Wifi size={15} />, onSelect: () => startPortForward(p.id, 'lan') },
                                { key: 'public', label: 'Create public link', description: 'Built-in dev tunnel (GitHub sign-in)', icon: <Globe size={15} />, onSelect: () => startPortForward(p.id, 'public') },
                                { key: 'local', label: 'Forward to another local port', icon: <Laptop size={15} />, onSelect: () => startPortForward(p.id, 'localhost') }
                              ]}
                            >
                              {props => (
                                <Button size="sm" variant="secondary" icon={<Share2 size={13} />} {...props}>
                                  Share
                                </Button>
                              )}
                            </Dropdown>
                          )}
                          <RunButton project={p} variant="quiet" />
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
          <h2 className="section__title">Port lookup</h2>
          <span className="section__hint">Find out what is holding a port — and free it</span>
        </div>
        <div className="card">
          <div className="card__body">
            <form className="row" onSubmit={runLookup}>
              <div className="search" style={{ width: 220 }}>
                <Search size={14} className="search__icon" />
                <input className="input input--mono" inputMode="numeric" placeholder="e.g. 4200" value={portInput} onChange={e => setPortInput(e.target.value.replace(/[^0-9]/g, ''))} />
              </div>
              <Button type="submit" variant="primary" loading={lookup.state === 'checking'}>
                Check port
              </Button>
              <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                Common: 3000 · 4200 · 5173 · 5000 · 8080
              </span>
            </form>
            {lookup.state === 'free' && (
              <div className="callout" style={{ marginTop: 14 }}>
                <CircleCheck size={15} className="text-success" />
                <span>
                  Port <strong className="mono">{lookup.port}</strong> is free.
                  {portOwners.get(lookup.port) && ` It is the preferred port of ${portOwners.get(lookup.port)!.join(', ')}.`}
                </span>
              </div>
            )}
            {lookup.state === 'busy' && (
              <div className="callout callout--warning" style={{ marginTop: 14, alignItems: 'center' }}>
                <CircleX size={15} />
                <span className="grow">
                  Port <strong className="mono">{lookup.port}</strong> is in use
                  {lookup.projectName ? ` by ${lookup.projectName}` : lookup.name ? ` by ${lookup.name}` : ''}
                  {lookup.pid ? ` (PID ${lookup.pid})` : ''}.
                </span>
                <Button size="sm" variant="danger" icon={<Power size={13} />} onClick={() => setConfirmKill({ port: lookup.port, pid: lookup.pid, name: lookup.name })}>
                  Free this port
                </Button>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section__header">
          <h2 className="section__title">Project ports</h2>
          <span className="section__hint">The port each project starts on</span>
        </div>
        <div className="card" style={{ overflow: 'hidden' }}>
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
