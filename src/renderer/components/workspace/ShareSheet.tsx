import React, { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Cable, CircleCheck, CircleX, ExternalLink, Github, Globe, Laptop, LoaderCircle, RefreshCw, Share2, Smartphone, Wifi } from 'lucide-react';
import { tunnelActions, useTunnelStatus } from '../../store/tunnel';
import { connectivity, useOfflineRetry, useOnline } from '../../store/connectivity';
import { OfflineIllustration } from '../offline/OfflineIllustration';
import { PortConnectionInfo, PortForwardEntry, ProjectMetadata } from '../../../shared/types';
import { useProjectHub } from '../../context/ProjectHubContext';
import { projectName, projectPort } from '../../lib/format';
import { remoteClients } from './shareClients';
import { Badge, Button, CopyButton, Dialog, IconButton } from '../ui';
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

type Mode = 'localhost' | 'lan' | 'public';

const MODE_LABEL: Record<Mode, string> = { lan: 'On your network', public: 'Public link', localhost: 'Extra local port' };

/** QR code of the network link, so a phone on the same Wi-Fi opens it with its camera. */
const LinkQr: React.FC<{ url: string }> = ({ url }) => {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(url, { margin: 1, width: 168, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } })
      .then(d => alive && setSrc(d))
      .catch(() => alive && setSrc(''));
    return () => {
      alive = false;
    };
  }, [url]);
  return src ? <img className="share-qr" src={src} width={84} height={84} alt={`QR code for ${url}`} /> : <span className="share-qr" />;
};

const ActiveLink: React.FC<{ forward: PortForwardEntry; onStop: () => void }> = ({ forward, onStop }) => (
  <div className="share-card share-card--active">
    {forward.networkUrl && <LinkQr url={forward.networkUrl} />}
    <div className="grow col" style={{ gap: 8, minWidth: 0 }}>
      <div className="row" style={{ gap: 8 }}>
        <strong>{MODE_LABEL[forward.mode as Mode] ?? 'Shared'}</strong>
        <Badge tone="success">live</Badge>
        <span className="spacer" />
        <Button size="xs" variant="ghost" onClick={onStop}>
          Stop
        </Button>
      </div>
      {forward.publicUrl && <ShareUrl label="Public link" url={forward.publicUrl} />}
      {forward.networkUrl && <ShareUrl label="Same Wi-Fi / LAN" url={forward.networkUrl} />}
      {!forward.publicUrl && !forward.networkUrl && <ShareUrl label="Forwarded address" url={forward.localUrl} />}
      <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
        :{forward.forwardedPort} → :{forward.targetPort} · stops when the project stops
      </span>
    </div>
  </div>
);

/**
 * Share sheet: every way to open the project from somewhere else, in one side panel.
 * A project has one link at a time; starting another replaces it (ForwardingService).
 */
export const ShareSheet: React.FC<{ project: ProjectMetadata; onClose: () => void }> = ({ project, onClose }) => {
  const { portForwards, startPortForward, stopPortForward, navigate } = useProjectHub();
  const forward = portForwards.find(f => f.projectId === project.id && f.isActive);
  const live = isLive(project.status);
  const port = projectPort(project);
  const [busy, setBusy] = useState<Mode | null>(null);
  const tunnel = useTunnelStatus(true);
  const online = useOnline();

  // Back online: drop the network error the tunnel was left with.
  useEffect(() => {
    if (online && tunnel.offline) void tunnelActions.refresh().catch(() => undefined);
  }, [online, tunnel.offline]);

  const [connections, setConnections] = useState<PortConnectionInfo[]>([]);
  const refresh = useCallback(async () => {
    try {
      setConnections(await window.projectHubAPI.getPortConnections(port));
    } catch {
      setConnections([]);
    }
  }, [port]);
  useEffect(() => {
    refresh();
    const id = window.setInterval(refresh, 5000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const listening = connections.some(c => c.state.toUpperCase() === 'LISTENING');
  const clients = useMemo(() => remoteClients(connections), [connections]);

  const share = async (mode: Mode) => {
    setBusy(mode);
    try {
      await startPortForward(project.id, mode);
    } finally {
      setBusy(null);
    }
  };
  const replaces = forward ? ' Replaces the current link.' : '';

  return (
    <Dialog side open onClose={onClose} icon={<Share2 size={20} />} title={`Share ${projectName(project)}`} description={`localhost:${port}`}>
      <div className="col" style={{ gap: 12 }}>
        {!live && (
          <div className="callout callout--info">
            <Globe size={15} />
            <span>Start the project to share it. Only running dev servers can be shared.</span>
          </div>
        )}

        {forward && (
          <>
            <div className="share-label">Active</div>
            <ActiveLink forward={forward} onStop={() => stopPortForward(project.id)} />
          </>
        )}

        <div className="share-label">{forward ? 'Switch to' : 'Add a link'}</div>
        {forward?.mode !== 'lan' && (
          <div className="share-card">
            <span className="share-option__icon">
              <Wifi size={16} />
            </span>
            <div className="grow">
              <div className="share-card__title">On your network</div>
              <div className="share-card__desc">Phones and computers on the same Wi-Fi, with a QR code.{replaces}</div>
            </div>
            <Button size="sm" variant="tonal" disabled={!live} loading={busy === 'lan'} onClick={() => share('lan')}>
              Share
            </Button>
          </div>
        )}
        {forward?.mode !== 'public' &&
          (online ? (
            <div className="share-card share-card--stack">
              <div className="row" style={{ gap: 12 }}>
                <span className="share-option__icon">
                  <Globe size={16} />
                </span>
                <div className="grow">
                  <div className="share-card__title">Public link</div>
                  <div className="share-card__desc">A temporary HTTPS link that works from anywhere, through Neemo's dev tunnel.{replaces}</div>
                </div>
                <Button size="sm" variant="tonal" disabled={!live || !tunnel.available} loading={busy === 'public'} onClick={() => share('public')}>
                  Create
                </Button>
              </div>
              <TunnelAccount />
            </div>
          ) : (
            <PublicLinkOffline />
          ))}
        {forward?.mode !== 'localhost' && (
          <div className="share-card">
            <span className="share-option__icon">
              <Laptop size={16} />
            </span>
            <div className="grow">
              <div className="share-card__title">Extra local port</div>
              <div className="share-card__desc">Mirror :{port} on another localhost port, for tools that expect a fixed address.{replaces}</div>
            </div>
            <Button size="sm" disabled={!live} loading={busy === 'localhost'} onClick={() => share('localhost')}>
              Add
            </Button>
          </div>
        )}

        <div className="share-label row">
          <span>Port {port}</span>
          {listening ? <Badge tone="success">Listening</Badge> : <Badge>Not listening</Badge>}
          <span className="spacer" />
          <IconButton label="Refresh connections" size="xs" onClick={refresh}>
            <RefreshCw size={13} />
          </IconButton>
        </div>
        <div className="share-card share-card--stack">
          {clients.length === 0 ? (
            <span className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
              {forward?.mode === 'lan' ? 'No other device has connected yet.' : 'Only this computer is connected.'}
            </span>
          ) : (
            clients.map(c => (
              <div key={c.host} className="row" style={{ gap: 8, fontSize: 'var(--text-sm)' }}>
                <Smartphone size={14} className="subtle" />
                <span className="grow mono">{c.host}</span>
                <span className="subtle">{c.count} {c.count === 1 ? 'connection' : 'connections'}</span>
              </div>
            ))
          )}
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              onClose();
              navigate({ name: 'ports' });
            }}
          >
            <Cable size={13} /> Inspect ports
          </button>
        </div>
      </div>
    </Dialog>
  );
};
