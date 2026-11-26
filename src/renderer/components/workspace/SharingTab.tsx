import React, { useCallback, useEffect, useState } from 'react';
import { CircleCheck, CircleX, ExternalLink, Github, Globe, Laptop, RefreshCw, Send, Wifi, LoaderCircle } from 'lucide-react';
import { tunnelActions, useTunnelStatus } from '../../store/tunnel';
import { connectivity, useOfflineRetry, useOnline } from '../../store/connectivity';
import { OfflineIllustration } from '../offline/OfflineIllustration';
import { HttpPingResult, PortConnectionInfo, ProjectMetadata } from '../../../shared/types';
import { useProjectHub } from '../../context/ProjectHubContext';
import { formatMs, projectPort, projectUrl } from '../../lib/format';
import { Badge, Button, CopyButton, EmptyState, IconButton } from '../ui';
import { isLive } from '../projects/projectActions';

const ShareUrl: React.FC<{ label: string; url: string }> = ({ label, url }) => {
  const { openExternal } = useProjectHub();
  return (
    <div className="col" style={{ gap: 4 }}>
      <span className="field__label">{label}</span>
      <div className="share-url">
        <span className="grow truncate selectable">{url}</span>
        <CopyButton size="sm" text={url} label="Copy link" />
        <IconButton label="Open" size="sm" onClick={() => openExternal(url)}>
          <ExternalLink size={14} />
        </IconButton>
      </div>
    </div>
  );
};

/** The Public link card while there is no internet: Neemo the pup and a way to check again. */
const PublicLinkOffline: React.FC = () => {
  const { checking, failed, retry } = useOfflineRetry();
  return (
    <div className="share-option share-option--offline" data-testid="public-link-offline">
      <OfflineIllustration className="share-option__art" />
      <span className="share-option__title row" style={{ gap: 8 }}>
        Public link <Badge tone="warning">Offline</Badge>
      </span>
      <span className="share-option__desc">
        {failed
          ? 'Still no connection. Check your Wi-Fi or network cable.'
          : 'You’re offline. Public links need the internet — sharing on your local network still works.'}
      </span>
      <Button size="sm" icon={<RefreshCw size={13} />} loading={checking} onClick={retry}>
        Try again
      </Button>
    </div>
  );
};

/** GitHub account used by the bundled dev tunnel, with sign-in / sign-out. */
const TunnelAccount: React.FC = () => {
  const status = useTunnelStatus(true);
  const { toast } = useProjectHub();
  const [busy, setBusy] = useState(false);

  const signIn = async () => {
    if (!connectivity.isOnline()) {
      connectivity.showOffline();
      return;
    }
    setBusy(true);
    try {
      const res = await tunnelActions.signIn();
      if (res.success) toast('Signed in to GitHub — public links are ready', 'success');
      else if (res.offline) {
        connectivity.reportFailure();
        connectivity.showOffline();
      } else if (res.error && !/cancel/i.test(res.error)) toast(res.error, 'error');
    } finally {
      setBusy(false);
    }
  };
  const signOut = async () => {
    setBusy(true);
    try {
      await tunnelActions.signOut();
    } finally {
      setBusy(false);
    }
  };

  if (!status.available) {
    return (
      <div className="tunnel-account text-danger">
        <CircleX size={13} /> Dev tunnel CLI missing (bin\code-tunnel.exe)
      </div>
    );
  }
  const signedIn = status.state === 'signed-in' || status.state === 'connected';
  return (
    <div className="tunnel-account" data-testid="tunnel-account">
      {status.state === 'checking' || status.state === 'unknown' ? (
        <>
          <LoaderCircle size={13} className="spin" /> Checking GitHub sign-in…
        </>
      ) : status.state === 'connecting' ? (
        <>
          <LoaderCircle size={13} className="spin" /> Connecting the dev tunnel…
        </>
      ) : status.state === 'signing-in' ? (
        <>
          <LoaderCircle size={13} className="spin" /> Waiting for GitHub sign-in…
        </>
      ) : signedIn ? (
        <>
          <CircleCheck size={13} className="text-success" /> Signed in{status.account ? ` (${status.account})` : ''}
          <Button size="xs" variant="ghost" loading={busy} onClick={signOut}>
            Sign out
          </Button>
        </>
      ) : (
        <>
          <Github size={13} />{' '}
          <span className="tunnel-account__text" title={status.state === 'error' ? status.error : undefined}>
            {status.state === 'error' && status.error
              ? status.offline
                ? 'Could not reach the dev tunnel service'
                : status.error
              : 'Not signed in to GitHub'}
          </span>
          <Button size="xs" variant="ghost" loading={busy} onClick={signIn}>
            Sign in with GitHub
          </Button>
        </>
      )}
    </div>
  );
};

export const SharingTab = React.memo(function SharingTab({ project }: { project: ProjectMetadata }) {
  const { portForwards, startPortForward, stopPortForward } = useProjectHub();
  const forward = portForwards.find(f => f.projectId === project.id && f.isActive);
  const live = isLive(project.status);
  const port = projectPort(project);
  const [busy, setBusy] = useState<string | null>(null);
  const tunnel = useTunnelStatus(true);
  const online = useOnline();

  // Back online: drop the network error the tunnel was left with.
  useEffect(() => {
    if (online && tunnel.offline) void tunnelActions.refresh().catch(() => undefined);
  }, [online, tunnel.offline]);

  const [connections, setConnections] = useState<PortConnectionInfo[]>([]);
  const [loadingConn, setLoadingConn] = useState(false);
  const [testUrl, setTestUrl] = useState(projectUrl(project));
  const [ping, setPing] = useState<HttpPingResult | null>(null);
  const [pinging, setPinging] = useState(false);

  const refresh = useCallback(async () => {
    setLoadingConn(true);
    try {
      setConnections(await window.projectHubAPI.getPortConnections(port));
    } catch {
      setConnections([]);
    } finally {
      setLoadingConn(false);
    }
  }, [port]);

  useEffect(() => {
    refresh();
    const id = window.setInterval(refresh, 5000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const share = async (mode: 'localhost' | 'lan' | 'public') => {
    setBusy(mode);
    try {
      await startPortForward(project.id, mode);
    } finally {
      setBusy(null);
    }
  };

  const runPing = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinging(true);
    setPing(null);
    try {
      setPing(await window.projectHubAPI.pingHttp(testUrl.trim()));
    } finally {
      setPinging(false);
    }
  };

  const listening = connections.some(c => c.state.toUpperCase() === 'LISTENING');
  const established = connections.filter(c => c.state.toUpperCase() === 'ESTABLISHED').length;

  return (
    <div className="workspace__scroll">
      <div className="col" style={{ gap: 18, maxWidth: 980 }}>
        <section>
          <div className="section__header">
            <h2 className="section__title">Share this app</h2>
            <span className="section__hint">Let other devices or teammates open your dev server</span>
          </div>
          {forward ? (
            <div className="share-active">
              <div className="row">
                <CircleCheck size={16} className="text-success" />
                <strong>
                  {forward.mode === 'public' ? 'Shared publicly through a dev tunnel' : forward.mode === 'lan' ? 'Shared on your local network' : 'Forwarded on this computer'}
                </strong>
                <span className="spacer" />
                <Button size="sm" variant="danger" onClick={() => stopPortForward(project.id)}>
                  Stop sharing
                </Button>
              </div>
              {forward.publicUrl && <ShareUrl label="Public link" url={forward.publicUrl} />}
              {forward.networkUrl && <ShareUrl label="Network link (same Wi-Fi / LAN)" url={forward.networkUrl} />}
              {!forward.publicUrl && <ShareUrl label="Forwarded address" url={forward.localUrl} />}
              <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                Forwarding :{forward.forwardedPort} → :{forward.targetPort}. Sharing stops automatically when the project stops.
              </span>
            </div>
          ) : (
            <>
              {!live && (
                <div className="callout callout--info" style={{ marginBottom: 12 }}>
                  <Globe size={15} />
                  <span>Start the project to share it. Only running dev servers can be shared.</span>
                </div>
              )}
              <div className="grid grid--3">
                <div className="share-option">
                  <span className="share-option__icon">
                    <Wifi size={16} />
                  </span>
                  <span className="share-option__title">Local network</span>
                  <span className="share-option__desc">Open the app from your phone or another computer on the same Wi-Fi. Great for mobile testing.</span>
                  <Button size="sm" variant="primary" disabled={!live} loading={busy === 'lan'} onClick={() => share('lan')}>
                    Share on LAN
                  </Button>
                </div>
                {online ? (
                  <div className="share-option">
                    <span className="share-option__icon">
                      <Globe size={16} />
                    </span>
                    <span className="share-option__title">Public link</span>
                    <span className="share-option__desc">A temporary HTTPS link through Neemo's built-in dev tunnel. Requires signing in with GitHub once.</span>
                    <TunnelAccount />
                    <Button size="sm" disabled={!live || !tunnel.available} loading={busy === 'public'} onClick={() => share('public')}>
                      Create public link
                    </Button>
                  </div>
                ) : (
                  <PublicLinkOffline />
                )}
                <div className="share-option">
                  <span className="share-option__icon">
                    <Laptop size={16} />
                  </span>
                  <span className="share-option__title">Second local port</span>
                  <span className="share-option__desc">Mirror the app on another localhost port — useful when a tool expects a fixed address.</span>
                  <Button size="sm" disabled={!live} loading={busy === 'localhost'} onClick={() => share('localhost')}>
                    Forward locally
                  </Button>
                </div>
              </div>
            </>
          )}
        </section>

        <section className="card">
          <div className="card__header">
            <span className="card__title">Port {port}</span>
            {listening ? <Badge tone="success">Listening</Badge> : <Badge>Not listening</Badge>}
            {established > 0 && <Badge tone="info">{established} open connections</Badge>}
            <span className="spacer" />
            <IconButton label="Refresh connections" size="sm" onClick={refresh}>
              <RefreshCw size={14} className={loadingConn ? 'spin' : undefined} />
            </IconButton>
          </div>
          <div className="card__body">
            <dl className="kv" style={{ marginBottom: 14 }}>
              <dt>Preferred port</dt>
              <dd className="mono">{project.preferredPort || project.configuredPort}</dd>
              <dt>In use now</dt>
              <dd className="mono">{project.allocatedPort || '—'}</dd>
              <dt>Fallback ports</dt>
              <dd className="mono">{project.fallbackPorts?.length ? project.fallbackPorts.join(', ') : 'automatic (+100, +200, …)'}</dd>
            </dl>
            {connections.length === 0 ? (
              <EmptyState title="No connections on this port" text={live ? 'Waiting for the dev server to listen…' : 'The port is free.'} />
            ) : (
              <div className="table-wrap" style={{ maxHeight: 320, border: '1px solid var(--border)' }}>
                <table className="table table--compact">
                  <thead>
                    <tr>
                      <th>Protocol</th>
                      <th>Local address</th>
                      <th>Remote address</th>
                      <th>State</th>
                      <th>PID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {connections.map((c, i) => (
                      <tr key={i}>
                        <td className="subtle">{c.protocol}</td>
                        <td className="mono">{c.localAddress}</td>
                        <td className="mono subtle">{c.foreignAddress}</td>
                        <td>
                          <Badge tone={c.state.toUpperCase() === 'LISTENING' ? 'success' : c.state.toUpperCase() === 'ESTABLISHED' ? 'info' : 'neutral'}>
                            {c.state}
                          </Badge>
                        </td>
                        <td className="mono subtle">{c.pid}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        <section className="card">
          <div className="card__header">
            <span className="card__title">Request tester</span>
            <span className="card__subtitle">Send a GET from Neemo to check an endpoint responds</span>
          </div>
          <div className="card__body">
            <form className="row" onSubmit={runPing}>
              <input className="input input--mono grow" value={testUrl} onChange={e => setTestUrl(e.target.value)} placeholder="http://localhost:4200/api/health" spellCheck={false} />
              <Button type="submit" variant="primary" icon={<Send size={14} />} loading={pinging}>
                Send
              </Button>
            </form>
            {pinging && (
              <div className="row subtle" style={{ marginTop: 12, fontSize: 'var(--text-sm)' }}>
                <LoaderCircle size={14} className="spin" /> Waiting for a response…
              </div>
            )}
            {ping && (
              <div className="col" style={{ marginTop: 14, gap: 10 }}>
                <div className="row">
                  {ping.statusCode ? (
                    ping.statusCode < 400 ? (
                      <CircleCheck size={16} className="text-success" />
                    ) : (
                      <CircleX size={16} className="text-danger" />
                    )
                  ) : (
                    <CircleX size={16} className="text-danger" />
                  )}
                  <strong>{ping.statusCode ? `${ping.statusCode} ${ping.statusText || ''}` : ping.error || 'No response'}</strong>
                  <span className="spacer" />
                  <span className="subtle tnum">{formatMs(ping.timeMs)}</span>
                </div>
                {ping.headers && (
                  <pre className="code-block" style={{ maxHeight: 160, overflow: 'auto' }}>
                    {Object.entries(ping.headers)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join('\n')}
                  </pre>
                )}
                {ping.bodySnippet && (
                  <pre className="code-block" style={{ maxHeight: 240, overflow: 'auto' }}>
                    {ping.bodySnippet}
                  </pre>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
});
