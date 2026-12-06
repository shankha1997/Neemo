import { useSyncExternalStore } from 'react';
import { REVERSE_TETHER_LIMITS } from '../../shared/constants';
import type { ReverseTetherActionResult, ReverseTetherStatus } from '../../shared/types';

type Listener = () => void;

const EMPTY_STATUS: ReverseTetherStatus = {
  running: false,
  host: '127.0.0.1',
  port: null,
  activeConnections: 0,
  totalConnections: 0,
  bytesUp: 0,
  bytesDown: 0,
  totalBytes: 0,
  activeDevices: [],
  pendingRecovery: [],
  limits: REVERSE_TETHER_LIMITS
};

let status: ReverseTetherStatus = EMPTY_STATUS;
let subscribed = false;
const listeners = new Set<Listener>();

function setStatus(next: ReverseTetherStatus): void {
  status = next;
  for (const l of listeners) l();
}

function ensureSubscribed(): void {
  if (subscribed || !window.projectHubAPI) return;
  subscribed = true;
  window.projectHubAPI.onReverseTetherStatus(setStatus);
  window.projectHubAPI.getReverseTetherStatus().then(setStatus).catch(() => undefined);
}

function subscribe(listener: Listener): () => void {
  ensureSubscribed();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useReverseTetherStatus(): ReverseTetherStatus {
  return useSyncExternalStore(subscribe, () => status, () => EMPTY_STATUS);
}

export async function refreshReverseTetherStatus(deviceId?: string): Promise<ReverseTetherStatus> {
  const next = await window.projectHubAPI.getReverseTetherStatus(deviceId);
  if (!deviceId) setStatus(next);
  return next;
}

export async function startReverseTether(deviceId: string, port?: number): Promise<ReverseTetherActionResult> {
  const res = await window.projectHubAPI.startReverseTether(deviceId, port);
  await window.projectHubAPI.getReverseTetherStatus().then(setStatus).catch(() => undefined);
  return res;
}

export async function stopReverseTether(deviceId: string): Promise<ReverseTetherActionResult> {
  const res = await window.projectHubAPI.stopReverseTether(deviceId);
  await window.projectHubAPI.getReverseTetherStatus().then(setStatus).catch(() => undefined);
  return res;
}
