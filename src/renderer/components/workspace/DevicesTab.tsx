import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  CircleCheck,
  CircleX,
  ExternalLink,
  Info,
  KeyRound,
  Link2,
  LoaderCircle,
  MonitorPlay,
  MonitorSmartphone,
  Play,
  QrCode,
  RefreshCw,
  ScrollText,
  Smartphone,
  Square,
  TriangleAlert,
  Unplug,
  Usb,
  Wifi
} from 'lucide-react';
import { REVERSE_TETHER_LIMITS } from '../../../shared/constants';
import {
  DeviceActionResult,
  DiscoveredDevice,
  EmulatorInfo,
  MobileDevice,
  ProjectMetadata,
  QrPairingStatus,
  ReverseTetherDeviceSession,
  ReverseTetherStatus
} from '../../../shared/types';
import { useHubActions } from '../../context/ProjectHubContext';
import { dismissDeviceRun, refreshDevices, runProjectOnDevice, useDeviceRun, useDevices } from '../../store/devices';
import { isDeviceMirroring, selectMirrorDevice, startMirroring, stopMirroring, useMirrorState } from '../../store/mirror';
import { startReverseTether, stopReverseTether, useReverseTetherStatus } from '../../store/reverse-tether';
import { formatBytes, projectPort } from '../../lib/format';
import { Badge, Button, EmptyState, IconButton, Segmented, Switch } from '../ui';
import { DeviceMirrorPanel } from './mirror/DeviceMirrorPanel';
import { isLive } from '../projects/projectActions';

const PLATFORM_TOOLS_URL = 'https://developer.android.com/tools/releases/platform-tools';
const WIRELESS_DOCS_URL = 'https://developer.android.com/tools/adb#connect-to-a-device-over-wi-fi';

type ConnectMode = 'qr' | 'code' | 'address';

export function stateLabel(state: string): string {
  switch (state) {
    case 'unauthorized':
      return 'Allow USB debugging on the phone';
    case 'offline':
      return 'Offline';
    case 'authorizing':
      return 'Authorizing…';
    case 'connecting':
      return 'Connecting…';
    case 'no permissions':
      return 'No permission';
    default:
      return state;
  }
}

export const DeviceIcon: React.FC<{ device: MobileDevice }> = ({ device }) =>
  device.connection === 'emulator' ? <MonitorSmartphone size={18} /> : <Smartphone size={18} />;

export function connectionLabel(d: MobileDevice): React.ReactNode {
  if (d.connection === 'emulator') return 'Emulator';
  if (d.connection === 'wifi')
    return (
      <span className="row" style={{ gap: 4 }}>
        <Wifi size={12} /> Wi-Fi
      </span>
    );
  return (
    <span className="row" style={{ gap: 4 }}>
      <Usb size={12} /> USB
    </span>
  );
}

// ------------------------------------------------------------------ device row

const DeviceRow = React.memo(function DeviceRow({
  device,
  selected,
  mirroring,
  mirrorStarting,
  canRun,
  building,
  tetherSession,
  tetherPendingRecovery,
  tetherBusy,
  tetherStatus,
  onSelect,
  onToggleMirror,
  onToggleTether,
  onRun,
  onAction
}: {
  device: MobileDevice;
  selected: boolean;
  mirroring: boolean;
  mirrorStarting: boolean;
  canRun: boolean;
  building: boolean;
  tetherSession?: ReverseTetherDeviceSession;
  tetherPendingRecovery: boolean;
  tetherBusy: boolean;
  tetherStatus: ReverseTetherStatus;
  onSelect: (d: MobileDevice) => void;
  onToggleMirror: (d: MobileDevice) => void;
  onToggleTether: (d: MobileDevice) => void;
  /** Absent when no project is chosen to run (Devices page) */
  onRun?: (d: MobileDevice) => void;
  onAction: (kind: 'wifi' | 'disconnect', d: MobileDevice) => Promise<void>;
}) {
  const [busy, setBusy] = useState<'wifi' | 'disconnect' | null>(null);
  const ready = device.state === 'device';
  const isUsb = device.connection === 'usb';
  const tetherDisabled = !isUsb || !ready;
  const tetherTooltip = !isUsb
    ? `USB connection required (unavailable on ${device.connection === 'wifi' ? 'Wi-Fi' : 'emulator'})`
    : !ready
      ? 'Allow USB debugging on the device first'
      : tetherSession
        ? 'Stop sharing PC internet over USB and restore previous phone proxy'
        : 'Share PC internet over USB via 127.0.0.1 HTTP/HTTPS proxy + adb reverse';

  const act = async (kind: 'wifi' | 'disconnect') => {
    setBusy(kind);
    try {
      await onAction(kind, device);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div
      className={`device-row device-row--stack${selected ? ' is-selected' : ''}`}
      data-testid="device-row"
      onClick={() => onSelect(device)}
    >
      <div className="device-row__top">
        <span className={`device-row__icon${ready ? ' is-ready' : ''}`}>
          <DeviceIcon device={device} />
        </span>
        <div className="device-row__main">
          <div className="device-row__name truncate">{device.name}</div>
          <div className="device-row__meta">
            {device.androidVersion && <span>Android {device.androidVersion}</span>}
            <span>{connectionLabel(device)}</span>
            <span className="mono truncate" title={device.serial}>
              {device.serial}
            </span>
          </div>
        </div>
        {!ready && <Badge tone={device.state === 'unauthorized' ? 'warning' : 'neutral'}>{stateLabel(device.state)}</Badge>}
        <div className="device-row__actions" onClick={e => e.stopPropagation()}>
          {isUsb && ready && (
            <Button size="sm" variant="ghost" icon={<Wifi size={13} />} loading={busy === 'wifi'} onClick={() => act('wifi')} title="Switch this phone to Wi-Fi debugging, then unplug the cable">
              Use Wi-Fi
            </Button>
          )}
          {device.connection === 'wifi' && (
            <Button size="sm" variant="ghost" icon={<Unplug size={13} />} loading={busy === 'disconnect'} onClick={() => act('disconnect')}>
              Disconnect
            </Button>
          )}
          {ready && (
            <Button
              size="sm"
              variant={mirroring ? 'danger' : 'secondary'}
              icon={mirroring ? <Square size={11} /> : <MonitorPlay size={13} />}
              loading={mirrorStarting}
              onClick={() => onToggleMirror(device)}
              title={mirroring ? 'Stop mirroring this device' : 'Mirror device screen in right pane'}
            >
              {mirroring ? 'Stop' : 'Mirror'}
            </Button>
          )}
          {onRun && (
            <Button size="sm" variant="tonal" icon={<Play size={13} />} disabled={!ready || !canRun} loading={building} onClick={() => onRun(device)}>
              Run app
            </Button>
          )}
        </div>
      </div>

      <div className="device-row__tether" onClick={e => e.stopPropagation()}>
        <Switch
          size="sm"
          checked={Boolean(tetherSession)}
          disabled={tetherDisabled || tetherBusy}
          onChange={() => onToggleTether(device)}
          label="Share PC internet (USB)"
          title={tetherTooltip}
        />
        {tetherBusy && <LoaderCircle size={12} className="spin subtle" />}
        {tetherSession ? (
          <div className="device-row__tether-meta" data-testid="reverse-tether-status">
            <Badge tone="success">Active</Badge>
            <span className="mono">127.0.0.1:{tetherSession.port}</span>
            <span className="tnum">
              {tetherStatus.activeConnections} {tetherStatus.activeConnections === 1 ? 'conn' : 'conns'}
            </span>
            {tetherStatus.totalBytes > 0 && <span className="tnum">{formatBytes(tetherStatus.totalBytes)}</span>}
          </div>
        ) : tetherPendingRecovery ? (
          <Badge tone="warning" title="Disconnected mid-session; previous proxy will be restored automatically on reconnect">
            Restoring proxy on reconnect
          </Badge>
        ) : !isUsb ? (
          <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
            USB only ({device.connection === 'wifi' ? 'Wi-Fi' : 'Emulator'})
          </span>
        ) : !ready ? (
          <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
            Allow USB debugging first
          </span>
        ) : null}
      </div>
    </div>
  );
});

// ------------------------------------------------------------------ QR pairing

const QrPairing: React.FC<{ onConnected: (serial?: string) => void }> = ({ onConnected }) => {
  const [qr, setQr] = useState<{ id: string; image: string } | null>(null);
  const [status, setStatus] = useState<QrPairingStatus | null>(null);
  const sessionId = useRef<string | null>(null);
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;

  const start = useCallback(async () => {
    setStatus(null);
    setQr(null);
    const session = await window.projectHubAPI.startQrPairing();
    sessionId.current = session.id;
    const image = await QRCode.toDataURL(session.qrText, { margin: 1, width: 220, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
    if (sessionId.current === session.id) setQr({ id: session.id, image });
  }, []);

  useEffect(() => {
    const off = window.projectHubAPI.onDevicePairing(s => {
      if (s.id !== sessionId.current) return;
      setStatus(s);
      if (s.state === 'connected') onConnectedRef.current(s.serial);
    });
    void start();
    return () => {
      off();
      if (sessionId.current) void window.projectHubAPI.cancelQrPairing(sessionId.current);
      sessionId.current = null;
    };
  }, [start]);

  const state = status?.state || 'waiting';
  const done = state === 'connected' || state === 'failed' || state === 'expired';
  return (
    <div className="qr-pair">
      <div className={`qr-pair__code${done ? ' is-done' : ''}`}>
        {qr ? <img src={qr.image} alt="Wireless debugging pairing QR code" width={180} height={180} /> : <LoaderCircle size={22} className="spin subtle" />}
        {state === 'connected' && (
          <span className="qr-pair__overlay text-success">
            <CircleCheck size={40} />
          </span>
        )}
      </div>
      <div className="col" style={{ gap: 12 }}>
        <ol className="steps">
          <li>Connect the phone to the same Wi-Fi as this PC.</li>
          <li>
            On the phone open <strong>Settings › Developer options › Wireless debugging</strong> and turn it on.
          </li>
          <li>
            Tap <strong>Pair device with QR code</strong> and scan this code.
          </li>
        </ol>
        <div className={`pair-status pair-status--${state}`} data-testid="qr-status">
          {state === 'connected' ? (
            <CircleCheck size={14} />
          ) : state === 'failed' || state === 'expired' ? (
            <CircleX size={14} />
          ) : (
            <LoaderCircle size={14} className="spin" />
          )}
          <span>{status?.message || 'Waiting for the phone to scan the code…'}</span>
        </div>
        {done && (
          <div>
            <Button size="sm" icon={<RefreshCw size={13} />} onClick={start}>
              {state === 'connected' ? 'Pair another device' : 'Try again'}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ code / address

const CodePairing: React.FC<{ discovered: DiscoveredDevice[]; onResult: (r: DeviceActionResult) => void }> = ({ discovered, onResult }) => {
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [connectAddress, setConnectAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [needsConnect, setNeedsConnect] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pairing = discovered.filter(d => d.kind === 'pairing');

  const pair = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await window.projectHubAPI.pairDevice(address, code);
      if (!res.success) setError(res.error || 'Pairing failed');
      else {
        setCode('');
        if (res.needsConnectAddress) {
          setNeedsConnect(true);
          setConnectAddress(address.replace(/:\d+$/, ':'));
        }
        onResult(res);
      }
    } finally {
      setBusy(false);
    }
  };

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await window.projectHubAPI.connectDevice(connectAddress);
      if (!res.success) setError(res.error || 'Could not connect');
      else {
        setNeedsConnect(false);
        onResult(res);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="col" style={{ gap: 12 }}>
      <ol className="steps">
        <li>
          On the phone open <strong>Developer options › Wireless debugging</strong> and tap <strong>Pair device with pairing code</strong>.
        </li>
        <li>Enter the IP address &amp; port and the six-digit code it shows.</li>
      </ol>
      {pairing.length > 0 && (
        <div className="row row--wrap" style={{ gap: 6 }}>
          <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
            Found on your network:
          </span>
          {pairing.map(p => (
            <button key={p.name + p.address} type="button" className="chip" onClick={() => setAddress(p.address)}>
              {p.address}
            </button>
          ))}
        </div>
      )}
      {!needsConnect ? (
        <form className="row row--wrap" style={{ gap: 8 }} onSubmit={pair}>
          <input className="input input--mono" style={{ width: 220 }} placeholder="192.168.1.23:41567" value={address} onChange={e => setAddress(e.target.value)} spellCheck={false} aria-label="Pairing IP address and port" />
          <input
            className="input input--mono"
            style={{ width: 120 }}
            placeholder="123456"
            inputMode="numeric"
            maxLength={7}
            value={code}
            onChange={e => setCode(e.target.value.replace(/[^\d ]/g, ''))}
            aria-label="Pairing code"
          />
          <Button type="submit" variant="primary" icon={<KeyRound size={14} />} loading={busy} disabled={!address.trim() || code.replace(/\s/g, '').length !== 6}>
            Pair
          </Button>
        </form>
      ) : (
        <form className="col" style={{ gap: 8 }} onSubmit={connect}>
          <span style={{ fontSize: 'var(--text-sm)' }}>
            Paired. Enter the <strong>IP address &amp; Port</strong> shown at the top of the Wireless debugging screen (not the pairing port).
          </span>
          <div className="row" style={{ gap: 8 }}>
            <input className="input input--mono" style={{ width: 220 }} placeholder="192.168.1.23:37291" value={connectAddress} onChange={e => setConnectAddress(e.target.value)} spellCheck={false} autoFocus />
            <Button type="submit" variant="primary" icon={<Link2 size={14} />} loading={busy}>
              Connect
            </Button>
          </div>
        </form>
      )}
      {error && <span className="field__error">{error}</span>}
    </div>
  );
};

const AddressConnect: React.FC<{ discovered: DiscoveredDevice[]; onResult: (r: DeviceActionResult) => void }> = ({ discovered, onResult }) => {
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nearby = discovered.filter(d => d.kind === 'connect');

  const connect = async (target: string) => {
    setBusy(target);
    setError(null);
    try {
      const res = await window.projectHubAPI.connectDevice(target);
      if (!res.success) setError(res.error || 'Could not connect');
      else onResult(res);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="col" style={{ gap: 12 }}>
      <span className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
        For a phone that is already paired (use the <strong>IP address &amp; Port</strong> at the top of its Wireless debugging screen), or one switched to
        Wi-Fi with <span className="mono">adb tcpip</span> (port 5555).
      </span>
      <form
        className="row"
        style={{ gap: 8 }}
        onSubmit={e => {
          e.preventDefault();
          void connect(address);
        }}
      >
        <input className="input input--mono" style={{ width: 240 }} placeholder="192.168.1.23:37291" value={address} onChange={e => setAddress(e.target.value)} spellCheck={false} aria-label="Device IP address and port" />
        <Button type="submit" variant="primary" icon={<Link2 size={14} />} loading={busy === address} disabled={!address.trim()}>
          Connect
        </Button>
      </form>
      {nearby.length > 0 && (
        <div className="col" style={{ gap: 6 }}>
          <span className="field__label">Wireless debugging on your network</span>
          {nearby.map(d => (
            <div key={d.name + d.address} className="row" style={{ gap: 8 }}>
              <Wifi size={13} className="subtle" />
              <span className="mono" style={{ fontSize: 'var(--text-sm)' }}>
                {d.address}
              </span>
              <span className="subtle truncate" style={{ fontSize: 'var(--text-xs)' }}>
                {d.name}
              </span>
              <Button size="xs" variant="ghost" loading={busy === d.address} onClick={() => connect(d.address)}>
                Connect
              </Button>
            </div>
          ))}
        </div>
      )}
      {error && <span className="field__error">{error}</span>}
    </div>
  );
};

// ------------------------------------------------------------------ tab

export const DevicesTab = React.memo(function DevicesTab({ project }: { project?: ProjectMetadata }) {
  const { startProject, toast, openProject, openExternal } = useHubActions();
  const snap = useDevices();
  const mirror = useMirrorState();
  const reverseTether = useReverseTetherStatus();
  const run = useDeviceRun(project?.id ?? '');
  const [mode, setMode] = useState<ConnectMode>('qr');
  const [emulators, setEmulators] = useState<EmulatorInfo[] | null>(null);
  const [launching, setLaunching] = useState<string | null>(null);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [tetheringSerial, setTetheringSerial] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const lastTetherErrorRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (reverseTether.lastError && reverseTether.lastError !== lastTetherErrorRef.current) {
      lastTetherErrorRef.current = reverseTether.lastError;
      toast(reverseTether.lastError, 'error');
    } else if (!reverseTether.lastError) {
      lastTetherErrorRef.current = undefined;
    }
  }, [reverseTether.lastError, toast]);

  const tools = snap?.tools;
  const devices = snap?.devices || [];
  const discovered = snap?.discovered || [];
  const building = run?.state === 'running';
  const needsMetro = project?.framework === 'react-native';

  const activeSelectedSerial =
    mirror.selectedDeviceId && devices.some(d => d.serial === mirror.selectedDeviceId)
      ? mirror.selectedDeviceId
      : (devices.find(d => d.state === 'device') ?? devices[0])?.serial ?? null;

  const onSelectDevice = useCallback((d: MobileDevice) => {
    selectMirrorDevice(d.serial);
  }, []);

  const onToggleMirror = useCallback(
    async (d: MobileDevice) => {
      selectMirrorDevice(d.serial);
      if (isDeviceMirroring(mirror, d.serial)) {
        await stopMirroring(d.serial);
      } else {
        try {
          await startMirroring(d.serial, d.connection);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Failed to start Device Mirror', 'error');
        }
      }
    },
    [mirror, toast]
  );

  const onToggleTether = useCallback(
    async (d: MobileDevice) => {
      if (tetheringSerial) return;
      const isActive = reverseTether.activeDevices.some(s => s.deviceId === d.serial);
      setTetheringSerial(d.serial);
      try {
        if (isActive) {
          const res = await stopReverseTether(d.serial);
          if (res.success) {
            toast(
              res.pendingCleanup
                ? res.message || `Disconnected — will restore proxy on reconnect`
                : `Stopped sharing PC internet with ${d.name} (proxy restored to ${res.restoredProxy ?? ':0'})`,
              'info'
            );
          } else {
            toast(res.error || 'Could not stop USB internet sharing', 'error');
          }
        } else {
          const res = await startReverseTether(d.serial);
          if (res.success) {
            toast(`Sharing PC internet with ${d.name} on 127.0.0.1:${res.port}`, 'success');
          } else {
            toast(res.error || 'Could not start USB internet sharing', 'error');
          }
        }
      } catch (err) {
        toast(err instanceof Error ? err.message : 'USB internet sharing failed', 'error');
      } finally {
        setTetheringSerial(curr => (curr === d.serial ? null : curr));
      }
    },
    [reverseTether.activeDevices, tetheringSerial, toast]
  );

  useEffect(() => {
    if (!tools?.emulatorPath) return;
    window.projectHubAPI
      .listEmulators()
      .then(setEmulators)
      .catch(() => setEmulators([]));
  }, [tools?.emulatorPath]);

  const refresh = async () => {
    setRefreshing(true);
    await refreshDevices();
    setRefreshing(false);
  };

  const onResult = useCallback(
    (res: DeviceActionResult) => {
      if (res.message) toast(res.message, 'success');
      void refreshDevices();
    },
    [toast]
  );

  const onRun = useCallback(
    async (device: MobileDevice) => {
      if (!project) return;
      setPreparing(device.serial);
      try {
        await runProjectOnDevice(project, device.serial, startProject, toast);
      } finally {
        setPreparing(null);
      }
    },
    [project, startProject, toast]
  );

  const onAction = useCallback(
    async (kind: 'wifi' | 'disconnect', device: MobileDevice) => {
      const res = kind === 'wifi' ? await window.projectHubAPI.enableDeviceWifi(device.serial) : await window.projectHubAPI.disconnectDevice(device.serial);
      if (res.success) toast(res.message || 'Done', 'success');
      else toast(res.error || 'Something went wrong', 'error');
      void refreshDevices();
    },
    [toast]
  );

  const launch = async (name: string) => {
    setLaunching(name);
    try {
      const res = await window.projectHubAPI.launchEmulator(name);
      if (res.success) toast(`${res.message} It appears in the list once it has booted.`, 'info');
      else toast(res.error || 'Could not start the emulator', 'error');
    } finally {
      window.setTimeout(() => setLaunching(l => (l === name ? null : l)), 8000);
    }
  };

  const runningAvds = new Set(devices.filter(d => d.avd).map(d => d.avd!));

  return (
    <div className="devices-split">
      <div className="devices-split__left workspace__scroll">
        <div className="col" style={{ gap: 18 }}>
        {snap && !tools?.available && (
          <div className="callout callout--danger">
            <TriangleAlert size={15} />
            <div className="col" style={{ gap: 6 }}>
              <span>{tools?.error}</span>
              <div>
                <Button size="xs" variant="ghost" icon={<ExternalLink size={12} />} onClick={() => openExternal(PLATFORM_TOOLS_URL)}>
                  Get Android Platform-Tools
                </Button>
              </div>
            </div>
          </div>
        )}

        {run && project && (
          <div className={`run-banner run-banner--${run.state}`} data-testid="device-run">
            {run.state === 'running' ? (
              <LoaderCircle size={16} className="spin" />
            ) : run.state === 'succeeded' ? (
              <CircleCheck size={16} />
            ) : (
              <CircleX size={16} />
            )}
            <div className="col grow" style={{ gap: 2, minWidth: 0 }}>
              <strong>
                {run.state === 'running'
                  ? `Building and installing on ${run.deviceName}…`
                  : run.state === 'succeeded'
                    ? `Running on ${run.deviceName}`
                    : run.state === 'cancelled'
                      ? 'Install cancelled'
                      : `Couldn't run on ${run.deviceName}`}
              </strong>
              <span className="subtle truncate" style={{ fontSize: 'var(--text-xs)' }} title={run.error || run.command}>
                {run.error || run.command}
              </span>
            </div>
            <Button size="sm" variant="ghost" icon={<ScrollText size={13} />} onClick={() => openProject(project.id, 'logs')}>
              View output
            </Button>
            {run.state === 'running' ? (
              <Button size="sm" variant="danger" icon={<Square size={12} />} onClick={() => window.projectHubAPI.cancelDeviceRun(project.id)}>
                Cancel
              </Button>
            ) : (
              <IconButton label="Dismiss" size="sm" onClick={() => dismissDeviceRun(project.id)}>
                <CircleX size={14} />
              </IconButton>
            )}
          </div>
        )}

        <section className="card">
          <div className="card__header">
            <span className="card__title">Connected devices</span>
            {devices.length > 0 && <Badge tone="info">{devices.length}</Badge>}
            <span className="card__subtitle">
              {!project
                ? 'Choose a project above to run it on a device.'
                : needsMetro
                  ? `Run app builds the debug app, installs it and connects it to Metro on port ${projectPort(project)}.`
                  : 'Run app builds, installs and launches the app.'}
            </span>
            <span className="spacer" />
            <IconButton label="Refresh devices" size="sm" onClick={refresh}>
              <RefreshCw size={14} className={refreshing || !snap ? 'spin' : undefined} />
            </IconButton>
          </div>
          <div className="card__body" style={{ padding: devices.length ? 0 : undefined }}>
            {!snap ? (
              <div className="row subtle" style={{ gap: 8, fontSize: 'var(--text-sm)' }}>
                <LoaderCircle size={14} className="spin" /> Looking for devices…
              </div>
            ) : devices.length === 0 ? (
              <EmptyState
                icon={<Smartphone size={20} />}
                title="No devices connected"
                text="Plug in a phone with USB debugging turned on, pair one over Wi-Fi below, or start an emulator."
              />
            ) : (
              <div className="device-list">
                {devices.map(d => (
                  <DeviceRow
                    key={d.serial}
                    device={d}
                    selected={activeSelectedSerial === d.serial}
                    mirroring={isDeviceMirroring(mirror, d.serial)}
                    mirrorStarting={mirror.startingDeviceId === d.serial}
                    canRun={!building && !preparing}
                    building={(building && run?.serial === d.serial) || preparing === d.serial}
                    tetherSession={reverseTether.activeDevices.find(s => s.deviceId === d.serial)}
                    tetherPendingRecovery={reverseTether.pendingRecovery.some(p => p.deviceId === d.serial)}
                    tetherBusy={tetheringSerial === d.serial}
                    tetherStatus={reverseTether}
                    onSelect={onSelectDevice}
                    onToggleMirror={onToggleMirror}
                    onToggleTether={onToggleTether}
                    onRun={project ? onRun : undefined}
                    onAction={onAction}
                  />
                ))}
              </div>
            )}
          </div>
          {tools?.available !== false && (
            <div className="card__footer device-tether-limits" data-testid="reverse-tether-limits">
              <Info size={13} className="subtle" style={{ flex: 'none', marginTop: 2 }} />
              <div className="device-tether-limits__text">
                <strong>USB internet sharing limits:</strong> {REVERSE_TETHER_LIMITS.join(' ')}
              </div>
            </div>
          )}
        </section>

        {tools?.available !== false && (
          <section className="card">
            <div className="card__header">
              <span className="card__title">Connect a device over Wi-Fi</span>
              <span className="card__subtitle">Android 11 or newer</span>
              <span className="spacer" />
              <Segmented<ConnectMode>
                size="sm"
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'qr', label: 'QR code', icon: <QrCode size={13} /> },
                  { value: 'code', label: 'Pairing code', icon: <KeyRound size={13} /> },
                  { value: 'address', label: 'IP address', icon: <Link2 size={13} /> }
                ]}
              />
            </div>
            <div className="card__body">
              {mode === 'qr' && <QrPairing onConnected={() => onResult({ success: true, message: 'Device paired and connected over Wi-Fi' })} />}
              {mode === 'code' && <CodePairing discovered={discovered} onResult={onResult} />}
              {mode === 'address' && <AddressConnect discovered={discovered} onResult={onResult} />}
            </div>
            <div className="card__footer subtle" style={{ fontSize: 'var(--text-xs)' }}>
              Older phone? Connect it with USB once and press <strong>Use Wi-Fi</strong> on it above.
              <button type="button" className="link-btn" onClick={() => openExternal(WIRELESS_DOCS_URL)}>
                Help
              </button>
            </div>
          </section>
        )}

        {tools?.emulatorPath && emulators && emulators.length > 0 && (
          <section className="card">
            <div className="card__header">
              <span className="card__title">Emulators</span>
              <span className="card__subtitle">Android Virtual Devices from Android Studio</span>
            </div>
            <div className="card__body" style={{ padding: 0 }}>
              <div className="device-list">
                {emulators.map(e => {
                  const running = runningAvds.has(e.name);
                  return (
                    <div key={e.name} className="device-row">
                      <span className={`device-row__icon${running ? ' is-ready' : ''}`}>
                        <MonitorSmartphone size={18} />
                      </span>
                      <div className="device-row__main">
                        <div className="device-row__name truncate">{e.name.replace(/_/g, ' ')}</div>
                      </div>
                      <div className="device-row__actions">
                        {running ? (
                          <Badge tone="success">Running</Badge>
                        ) : (
                          <Button size="sm" variant="ghost" icon={<Play size={13} />} loading={launching === e.name} onClick={() => launch(e.name)}>
                            Launch
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        )}
      </div>
      </div>
      <div className="devices-split__right">
        <DeviceMirrorPanel devices={devices} />
      </div>
    </div>
  );
});
