import { useEffect, useState, useSyncExternalStore } from 'react';

/**
 * Is the internet reachable? Only public links and the GitHub sign-in need it —
 * everything else in Neemo is local — so this decides when their place shows
 * the offline screen instead of a raw network error.
 *
 * Two signals:
 *  - `navigator.onLine` and the window's online / offline events: the network
 *    adapter. Instant, but "online" there only means a router answered.
 *  - `unreachable`: an internet call just failed with a network error although
 *    the adapter is up. Cleared when main's real probe (`checkOnline`) succeeds.
 */

type Listener = () => void;
const listeners = new Set<Listener>();

let adapterOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
let unreachable = false;
/** The offline screen is open as a dialog. */
let prompting = false;
let checking: Promise<boolean> | null = null;
let bound = false;

const emit = () => {
  for (const l of listeners) l();
};
const isOnline = () => adapterOnline && !unreachable;

function setState(next: { adapterOnline?: boolean; unreachable?: boolean; prompting?: boolean }): void {
  const before = `${adapterOnline}${unreachable}${prompting}`;
  if (next.adapterOnline !== undefined) adapterOnline = next.adapterOnline;
  if (next.unreachable !== undefined) unreachable = next.unreachable;
  if (next.prompting !== undefined) prompting = next.prompting;
  // Nothing left to show once the connection is back.
  if (isOnline()) prompting = false;
  if (before !== `${adapterOnline}${unreachable}${prompting}`) emit();
}

function bind(): void {
  if (bound || typeof window === 'undefined') return;
  bound = true;
  window.addEventListener('offline', () => setState({ adapterOnline: false }));
  window.addEventListener('online', () => {
    // The adapter is back; that alone doesn't prove the internet is.
    setState({ adapterOnline: true, unreachable: true });
    void connectivity.recheck();
  });
}

function subscribe(listener: Listener): () => void {
  bind();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const connectivity = {
  isOnline,
  /** An internet call just failed with a network error. */
  reportFailure(): void {
    setState({ unreachable: true });
  },
  /** Opens the offline screen (the user asked for something that needs the internet). */
  showOffline(): void {
    if (!isOnline()) setState({ prompting: true });
  },
  dismiss(): void {
    setState({ prompting: false });
  },
  /** Really tries to reach the internet and updates the state. Concurrent calls share one probe. */
  recheck(): Promise<boolean> {
    if (checking) return checking;
    checking = (async () => {
      try {
        if (!navigator.onLine) {
          setState({ adapterOnline: false });
          return false;
        }
        const ok = (await window.projectHubAPI?.checkOnline()) !== false;
        setState({ adapterOnline: true, unreachable: !ok });
        return ok;
      } catch {
        return isOnline();
      } finally {
        checking = null;
      }
    })();
    return checking;
  }
};

export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, isOnline);
}

export function useOfflinePrompt(): boolean {
  return useSyncExternalStore(subscribe, () => prompting);
}

/**
 * For a visible offline screen: `retry` runs the probe (and keeps the button
 * busy long enough to read as an attempt); meanwhile the probe repeats quietly
 * every 10 s while the window is visible, so the screen clears by itself.
 */
export function useOfflineRetry(): { checking: boolean; failed: boolean; retry: () => Promise<boolean> } {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const probe = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void connectivity.recheck();
    };
    const id = window.setInterval(probe, 10_000);
    // Coming back to a window that sat hidden or unfocused: check at once.
    document.addEventListener('visibilitychange', probe);
    window.addEventListener('focus', probe);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', probe);
      window.removeEventListener('focus', probe);
    };
  }, []);

  useEffect(() => {
    if (!failed) return;
    const id = window.setTimeout(() => setFailed(false), 2600);
    return () => window.clearTimeout(id);
  }, [failed]);

  const retry = async () => {
    setBusy(true);
    setFailed(false);
    const [ok] = await Promise.all([connectivity.recheck(), new Promise(r => window.setTimeout(r, 700))]);
    setBusy(false);
    setFailed(!ok);
    return ok;
  };

  return { checking: busy, failed, retry };
}
