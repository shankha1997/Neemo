import { PortConnectionInfo } from '../../../shared/types';

const LOCAL_HOSTS = new Set(['127.0.0.1', '::1', '0.0.0.0', '::', '*', '']);

/** Other machines with an open connection to the port, grouped by address (netstat's foreign address, IPv4 or [IPv6]:port). */
export function remoteClients(connections: PortConnectionInfo[]): Array<{ host: string; count: number }> {
  const counts = new Map<string, number>();
  for (const c of connections) {
    if (c.state.toUpperCase() !== 'ESTABLISHED') continue;
    const m = /^\[?(.*?)\]?:\d+$/.exec(c.foreignAddress.trim());
    const host = (m ? m[1] : c.foreignAddress.trim()).replace(/^::ffff:/i, '');
    if (LOCAL_HOSTS.has(host)) continue;
    counts.set(host, (counts.get(host) || 0) + 1);
  }
  return [...counts].map(([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
}
