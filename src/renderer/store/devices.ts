import { useEffect, useSyncExternalStore } from 'react';
import { DeviceRunState, DeviceSnapshot, ProjectMetadata, StartProjectResult } from '../../shared/types';

/**
 * Android devices (adb) and device builds for mobile projects.
 * The device list is polled only while a component shows it (and the window
 * is visible); build progress is pushed by the main process.
 */

type Listener = () => void;
const POLL_MS = 2500;

let snapshot: DeviceSnapshot | null = null;
const snapshotListeners = new Set<Listener>();
let pollers = 0;
let timer: number | null = null;
let inFlight = false;

function setSnapshot(next: DeviceSnapshot): void {
  snapshot = next;
  for (const l of snapshotListeners) l();
}

export async function refreshDevices(): Promise<DeviceSnapshot | null> {
  if (!window.projectHubAPI || inFlight) return snapshot;
  inFlight = true;
  try {
    setSnapshot(await window.projectHubAPI.getDevices());
  } catch {
    /* adb hiccup: keep the last list */
  } finally {
    inFlight = false;
  }
  return snapshot;
}

function tick(): void {
  if (!document.hidden) void refreshDevices();
}

function onVisibility(): void {
  if (!document.hidden) tick();
}

function startPolling(): void {
  if (pollers++ > 0) return;
  // The first read always runs, so the list is there when the window is shown.
  void refreshDevices();
  timer = window.setInterval(tick, POLL_MS);
  document.addEventListener('visibilitychange', onVisibility);
}

function stopPolling(): void {
  if (--pollers > 0) return;
  if (timer !== null) window.clearInterval(timer);
  timer = null;
  document.removeEventListener('visibilitychange', onVisibility);
}

/** Connected devices, refreshed every few seconds while the calling component is mounted. */
export function useDevices(): DeviceSnapshot | null {
  const value = useSyncExternalStore(
    l => {
      snapshotListeners.add(l);
      return () => snapshotListeners.delete(l);
    },
    () => snapshot
  );
  useEffect(() => {
    startPolling();
    return stopPolling;
  }, []);
  return value;
}

// ------------------------------------------------------------------ builds

const runs = new Map<string, DeviceRunState>();
const runListeners = new Set<Listener>();
let runsSubscribed = false;

function setRun(state: DeviceRunState): void {
  runs.set(state.projectId, state);
  for (const l of runListeners) l();
}

function ensureRunsSubscribed(): void {
  if (runsSubscribed || !window.projectHubAPI) return;
  runsSubscribed = true;
  window.projectHubAPI.onDeviceRun(setRun);
  window.projectHubAPI
    .getDeviceRuns()
    .then(list => list.forEach(s => !runs.has(s.projectId) && setRun(s)))
    .catch(() => undefined);
}

/** The latest build + install of this project on a device (running or finished). */
export function useDeviceRun(projectId: string): DeviceRunState | undefined {
  return useSyncExternalStore(
    l => {
      ensureRunsSubscribed();
      runListeners.add(l);
      return () => runListeners.delete(l);
    },
    () => runs.get(projectId)
  );
}

// ------------------------------------------------------------------ "Run on device" picker

let pickerProjectId: string | null = null;
const pickerListeners = new Set<Listener>();

function setPicker(id: string | null): void {
  pickerProjectId = id;
  for (const l of pickerListeners) l();
}

/** Opens the device picker (mounted once in App) for a mobile project. */
export const openDevicePicker = (projectId: string): void => setPicker(projectId);
export const closeDevicePicker = (): void => setPicker(null);

export function useDevicePicker(): string | null {
  return useSyncExternalStore(
    l => {
      pickerListeners.add(l);
      return () => pickerListeners.delete(l);
    },
    () => pickerProjectId
  );
}

/** React Native loads its JavaScript from Metro, so start it first; then build + install on the device. */
export async function runProjectOnDevice(
  project: ProjectMetadata,
  serial: string,
  startProject: (id: string) => Promise<StartProjectResult>,
  toast: (msg: string, tone: 'error') => void
): Promise<void> {
  if (project.framework === 'react-native' && project.status !== 'running' && project.status !== 'starting') {
    const started = await startProject(project.id);
    if (!started.success) return;
  }
  const res = await window.projectHubAPI.runOnDevice(project.id, serial);
  if (!res.success) toast(res.error || 'Could not run on the device', 'error');
}

export function dismissDeviceRun(projectId: string): void {
  const s = runs.get(projectId);
  if (s && s.state !== 'running') {
    runs.delete(projectId);
    for (const l of runListeners) l();
  }
}
