import net from 'net';

/**
 * "Is the internet reachable?" — asked by the offline screen's Try again and when
 * Windows reports the network came back. `navigator.onLine` / Electron's
 * `net.isOnline()` only know whether an adapter is connected (a router without
 * internet still counts), so this opens a real TCP connection.
 *
 * No Electron imports: unit-tested.
 */

export interface ProbeTarget {
  host: string;
  port: number;
}

/** The hosts public links depend on: GitHub (sign-in) and the dev tunnel service. */
const DEFAULT_TARGETS: ProbeTarget[] = [
  { host: 'github.com', port: 443 },
  { host: 'global.rel.tunnels.api.visualstudio.com', port: 443 }
];

/** `NEEMO_NET_PROBE=host:port,host:port` replaces the hosts (tests). */
export function probeTargets(): ProbeTarget[] {
  const raw = process.env.NEEMO_NET_PROBE;
  if (!raw) return DEFAULT_TARGETS;
  const list: ProbeTarget[] = [];
  for (const part of raw.split(',')) {
    const m = part.trim().match(/^(.+):(\d+)$/);
    if (m) list.push({ host: m[1], port: Number(m[2]) });
  }
  return list.length ? list : DEFAULT_TARGETS;
}

/** Resolves true once a TCP connection to host:port opens, false on error or timeout. */
export function canReach(host: string, port: number, timeoutMs = 4000): Promise<boolean> {
  return new Promise(resolve => {
    let done = false;
    const socket = net.connect({ host, port, autoSelectFamily: true });
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/** True as soon as any target answers; false when none does. */
export function checkInternet(targets: ProbeTarget[] = probeTargets(), timeoutMs = 4000): Promise<boolean> {
  if (!targets.length) return Promise.resolve(false);
  return new Promise(resolve => {
    let pending = targets.length;
    for (const t of targets) {
      void canReach(t.host, t.port, timeoutMs).then(ok => {
        if (ok) resolve(true);
        else if (--pending === 0) resolve(false);
      });
    }
  });
}
