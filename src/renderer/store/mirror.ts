import { useEffect, useSyncExternalStore } from 'react';
import type {
  LiveSnapshotRequest,
  LogcatEntry,
  MirrorDeviceInfo,
  MirrorSessionConfigInput,
  StreamMetrics,
  StreamSessionState,
  VideoCodec
} from '../../shared/mirror-types';
import type { MobileDevice } from '../../shared/types';

export interface StreamProfile {
  readonly maxSize: number; // 0 = native
  readonly codec: VideoCodec;
  readonly targetFps: number;
  readonly bitrateMbps: number; // 0 = auto
  readonly audioEnabled: boolean;
}

export interface MirrorStoreState {
  readonly selectedDeviceId: string | null;
  readonly sessionsByDevice: Record<string, StreamSessionState>;
  readonly metricsByDevice: Record<string, StreamMetrics>;
  readonly detailsByDevice: Record<string, MirrorDeviceInfo>;
  readonly logcatByDevice: Record<string, readonly LogcatEntry[]>;
  readonly shellOutputByDevice: Record<string, readonly string[]>;
  readonly profile: StreamProfile;
  readonly startingDeviceId: string | null;
  /** Devices whose mirror is shown in its own window. */
  readonly poppedOutDeviceIds: readonly string[];
}

const PROFILE_KEY = 'neemo.mirror.stream-profile';
const SELECTED_DEVICE_KEY = 'neemo.mirror.selected-device';

const DEFAULT_PROFILE: StreamProfile = {
  maxSize: 0,
  codec: 'h264',
  targetFps: 60,
  bitrateMbps: 0,
  audioEnabled: false
};

function loadProfile(): StreamProfile {
  try {
    const raw = globalThis.localStorage?.getItem(PROFILE_KEY);
    if (!raw) return DEFAULT_PROFILE;
    const parsed = JSON.parse(raw) as Partial<StreamProfile>;
    return {
      maxSize: typeof parsed.maxSize === 'number' ? parsed.maxSize : DEFAULT_PROFILE.maxSize,
      codec: parsed.codec === 'h264' || parsed.codec === 'h265' || parsed.codec === 'av1' ? parsed.codec : DEFAULT_PROFILE.codec,
      targetFps: typeof parsed.targetFps === 'number' ? parsed.targetFps : DEFAULT_PROFILE.targetFps,
      bitrateMbps: typeof parsed.bitrateMbps === 'number' ? parsed.bitrateMbps : DEFAULT_PROFILE.bitrateMbps,
      audioEnabled: typeof parsed.audioEnabled === 'boolean' ? parsed.audioEnabled : DEFAULT_PROFILE.audioEnabled
    };
  } catch {
    return DEFAULT_PROFILE;
  }
}

function loadSelectedDeviceId(): string | null {
  try {
    return globalThis.localStorage?.getItem(SELECTED_DEVICE_KEY) || null;
  } catch {
    return null;
  }
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

let state: MirrorStoreState = {
  selectedDeviceId: loadSelectedDeviceId(),
  sessionsByDevice: {},
  metricsByDevice: {},
  detailsByDevice: {},
  logcatByDevice: {},
  shellOutputByDevice: {},
  profile: loadProfile(),
  startingDeviceId: null,
  poppedOutDeviceIds: []
};

const listeners = new Set<() => void>();
const framePortListeners = new Map<string, (port: MessagePort) => void>();
const pendingPorts = new Map<string, MessagePort>();
const snapshotProviders = new Map<
  string,
  (req: LiveSnapshotRequest) => Promise<{
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
    widthPx: number;
    heightPx: number;
    buffer: ArrayBuffer | null;
  }>
>();

let wired = false;
const activeLogcatDevices = new Set<string>();

function updateState(patch: Partial<MirrorStoreState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export function ensureMirrorListeners(): void {
  if (wired || typeof window === 'undefined') return;
  wired = true;

  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as { __neemoMirrorFramePort?: boolean; deviceId?: string } | null;
    if (data?.__neemoMirrorFramePort && data.deviceId && event.ports[0]) {
      const port = event.ports[0];
      const cb = framePortListeners.get(data.deviceId);
      if (cb) {
        cb(port);
      } else {
        const old = pendingPorts.get(data.deviceId);
        old?.close();
        pendingPorts.set(data.deviceId, port);
      }
    }
  });

  const api = window.projectHubAPI;
  if (!api) return;

  api.onMirrorState(s => {
    updateState({
      sessionsByDevice: { ...state.sessionsByDevice, [s.deviceId]: s }
    });
  });

  api.onMirrorMetrics(m => {
    updateState({
      metricsByDevice: { ...state.metricsByDevice, [m.deviceId]: m }
    });
  });

  api.onMirrorLogcat(({ deviceId, entry }) => {
    const prev = state.logcatByDevice[deviceId] ?? [];
    const next = [...prev, entry].slice(-400);
    updateState({
      logcatByDevice: { ...state.logcatByDevice, [deviceId]: next }
    });
  });

  api.onMirrorSnapshotRequest(async req => {
    const provider = snapshotProviders.get(req.deviceId);
    if (!provider) {
      api.mirrorReplySnapshot({
        requestId: req.requestId,
        mimeType: 'image/jpeg',
        widthPx: 0,
        heightPx: 0,
        dataBase64: null
      });
      return;
    }
    try {
      const snap = await provider(req);
      api.mirrorReplySnapshot({
        requestId: req.requestId,
        mimeType: snap.mimeType,
        widthPx: snap.widthPx,
        heightPx: snap.heightPx,
        dataBase64: snap.buffer ? arrayBufferToBase64(snap.buffer) : null
      });
    } catch {
      api.mirrorReplySnapshot({
        requestId: req.requestId,
        mimeType: 'image/jpeg',
        widthPx: 0,
        heightPx: 0,
        dataBase64: null
      });
    }
  });

  api.onMirrorPopOuts(ids => updateState({ poppedOutDeviceIds: ids }));
  void api.mirrorGetPopOuts().then(ids => updateState({ poppedOutDeviceIds: ids })).catch(() => undefined);

  void api.mirrorGetSessions().then(sessions => {
    const next: Record<string, StreamSessionState> = {};
    for (const s of sessions) next[s.deviceId] = s;
    if (sessions.length > 0) {
      updateState({ sessionsByDevice: { ...state.sessionsByDevice, ...next } });
    }
  }).catch(() => undefined);
}

export function subscribeMirror(cb: () => void): () => void {
  ensureMirrorListeners();
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getMirrorSnapshot(): MirrorStoreState {
  return state;
}

export function useMirrorState(): MirrorStoreState {
  useEffect(() => {
    ensureMirrorListeners();
  }, []);
  return useSyncExternalStore(subscribeMirror, getMirrorSnapshot, getMirrorSnapshot);
}

export function selectMirrorDevice(deviceId: string | null): void {
  if (state.selectedDeviceId === deviceId) return;
  try {
    if (deviceId) globalThis.localStorage?.setItem(SELECTED_DEVICE_KEY, deviceId);
    else globalThis.localStorage?.removeItem(SELECTED_DEVICE_KEY);
  } catch {
    /* ignore */
  }
  updateState({ selectedDeviceId: deviceId });
  if (deviceId) void refreshDeviceDetails(deviceId);
}

export function updateStreamProfile(patch: Partial<StreamProfile>): void {
  const next = { ...state.profile, ...patch };
  try {
    globalThis.localStorage?.setItem(PROFILE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  updateState({ profile: next });
}

export function isDeviceMirroring(store: MirrorStoreState, deviceId: string | null): boolean {
  if (!deviceId) return false;
  const sess = store.sessionsByDevice[deviceId];
  return Boolean(sess && (sess.status === 'active' || sess.status === 'starting'));
}

export function buildMirrorConfig(deviceId: string, connectionType?: MobileDevice['connection']): MirrorSessionConfigInput {
  const p = state.profile;
  const autoMbps = connectionType === 'wifi' ? 8 : 16;
  return {
    deviceId,
    maxSize: p.maxSize,
    targetFps: p.targetFps,
    bitrateMbps: p.bitrateMbps > 0 ? p.bitrateMbps : autoMbps,
    codec: p.codec,
    audioEnabled: p.audioEnabled,
    audioVolume: 1.0,
    showTouches: false
  };
}

export async function startMirroring(deviceId: string, connectionType?: MobileDevice['connection']): Promise<StreamSessionState> {
  ensureMirrorListeners();
  updateState({ startingDeviceId: deviceId });
  try {
    const cfg = buildMirrorConfig(deviceId, connectionType);
    const session = await window.projectHubAPI.mirrorStart(cfg);
    updateState({
      sessionsByDevice: { ...state.sessionsByDevice, [deviceId]: session },
      startingDeviceId: state.startingDeviceId === deviceId ? null : state.startingDeviceId
    });
    void refreshDeviceDetails(deviceId);
    return session;
  } catch (err) {
    updateState({
      startingDeviceId: state.startingDeviceId === deviceId ? null : state.startingDeviceId
    });
    throw err;
  }
}

export async function stopMirroring(deviceId: string): Promise<void> {
  await window.projectHubAPI.mirrorStop(deviceId);
  const curr = state.sessionsByDevice[deviceId];
  if (curr) {
    updateState({
      sessionsByDevice: {
        ...state.sessionsByDevice,
        [deviceId]: { ...curr, status: 'stopped' }
      }
    });
  }
}

export async function refreshDeviceDetails(deviceId: string): Promise<MirrorDeviceInfo | null> {
  try {
    const details = await window.projectHubAPI.mirrorGetDeviceDetails(deviceId);
    updateState({
      detailsByDevice: { ...state.detailsByDevice, [deviceId]: details }
    });
    return details;
  } catch {
    return null;
  }
}

export function registerFramePortListener(deviceId: string, cb: (port: MessagePort) => void): () => void {
  ensureMirrorListeners();
  framePortListeners.set(deviceId, cb);
  const queued = pendingPorts.get(deviceId);
  if (queued) {
    pendingPorts.delete(deviceId);
    cb(queued);
  }
  return () => {
    if (framePortListeners.get(deviceId) === cb) {
      framePortListeners.delete(deviceId);
    }
  };
}

export function registerSnapshotProvider(
  deviceId: string,
  fn: (req: LiveSnapshotRequest) => Promise<{
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
    widthPx: number;
    heightPx: number;
    buffer: ArrayBuffer | null;
  }>
): () => void {
  snapshotProviders.set(deviceId, fn);
  return () => {
    if (snapshotProviders.get(deviceId) === fn) {
      snapshotProviders.delete(deviceId);
    }
  };
}

export async function startLogcat(deviceId: string): Promise<void> {
  if (activeLogcatDevices.has(deviceId)) return;
  activeLogcatDevices.add(deviceId);
  const existing = await window.projectHubAPI.mirrorReadLogcat(deviceId, { limit: 120 }).catch(() => []);
  if (existing.length > 0) {
    updateState({ logcatByDevice: { ...state.logcatByDevice, [deviceId]: existing } });
  }
  await window.projectHubAPI.mirrorStartLogcat(deviceId);
}

export async function stopLogcat(deviceId: string): Promise<void> {
  if (!activeLogcatDevices.has(deviceId)) return;
  activeLogcatDevices.delete(deviceId);
  await window.projectHubAPI.mirrorStopLogcat(deviceId);
}

export function clearLogcat(deviceId: string): void {
  updateState({ logcatByDevice: { ...state.logcatByDevice, [deviceId]: [] } });
}

export async function runDeviceShellCommand(deviceId: string, command: string): Promise<void> {
  const prev = state.shellOutputByDevice[deviceId] ?? [];
  const next = [...prev, `$ ${command}`].slice(-80);
  updateState({ shellOutputByDevice: { ...state.shellOutputByDevice, [deviceId]: next } });
  try {
    const out = await window.projectHubAPI.mirrorShell(deviceId, command);
    const after = [...(state.shellOutputByDevice[deviceId] ?? []), out.trim() || '(ok)'].slice(-80);
    updateState({ shellOutputByDevice: { ...state.shellOutputByDevice, [deviceId]: after } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const after = [...(state.shellOutputByDevice[deviceId] ?? []), `Error: ${msg}`].slice(-80);
    updateState({ shellOutputByDevice: { ...state.shellOutputByDevice, [deviceId]: after } });
  }
}
