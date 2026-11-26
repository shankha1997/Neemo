import { useEffect, useSyncExternalStore } from 'react';
import { TunnelStatus } from '../../shared/types';

/**
 * Status of Neemo's bundled dev tunnel CLI (public links) and its GitHub sign-in,
 * pushed from the main process on every change.
 */

type Listener = () => void;
let status: TunnelStatus = { available: true, state: 'unknown' };
let subscribed = false;
let checked = false;
const listeners = new Set<Listener>();

function set(next: TunnelStatus): void {
  status = next;
  for (const l of listeners) l();
}

function ensureSubscribed(): void {
  if (subscribed || !window.projectHubAPI) return;
  subscribed = true;
  window.projectHubAPI.onTunnelStatus(set);
  window.projectHubAPI.getTunnelStatus().then(set).catch(() => undefined);
}

function subscribe(listener: Listener): () => void {
  ensureSubscribed();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Current tunnel status. `checkAccount` asks the CLI once which GitHub account is signed in. */
export function useTunnelStatus(checkAccount = false): TunnelStatus {
  const value = useSyncExternalStore(subscribe, () => status);
  useEffect(() => {
    if (!checkAccount || checked || !window.projectHubAPI) return;
    checked = true;
    window.projectHubAPI.getTunnelStatus(true).then(set).catch(() => undefined);
  }, [checkAccount]);
  return value;
}

export const tunnelActions = {
  refresh: () => window.projectHubAPI.getTunnelStatus(true).then(set),
  signIn: () => window.projectHubAPI.signInTunnel(),
  cancelSignIn: () => window.projectHubAPI.cancelTunnelSignIn(),
  signOut: () => window.projectHubAPI.signOutTunnel()
};
