import { ProjectMetadata } from '../../shared/types';
import { FRAMEWORK_DISPLAY_NAMES } from '../../shared/constants';

export function formatBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} kB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatMs(ms: number | undefined): string {
  if (ms === undefined || ms === null || Number.isNaN(ms)) return '—';
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
  return `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
}

export function formatUptime(fromMs: number | null | undefined, now = Date.now()): string {
  if (!fromMs) return '—';
  const s = Math.max(0, Math.floor((now - fromMs) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export function timeAgo(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return 'never';
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 45) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${Math.max(1, m)} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} d ago`;
  return new Date(ms).toLocaleDateString();
}

// toLocaleTimeString builds a new Intl formatter on every call (tens of µs);
// the terminal formats thousands of timestamps, so reuse one formatter and the
// last few seconds it formatted (log lines arrive in bursts within a second).
let clockFormatter: Intl.DateTimeFormat | null = null;
const clockCache = new Map<number, string>();

export function clockTime(ms: number, withMs = false): string {
  const second = Math.floor(ms / 1000);
  let base = clockCache.get(second);
  if (base === undefined) {
    clockFormatter ??= new Intl.DateTimeFormat([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    base = clockFormatter.format(new Date(ms));
    if (clockCache.size >= 512) clockCache.delete(clockCache.keys().next().value as number);
    clockCache.set(second, base);
  }
  return withMs ? `${base}.${String(((ms % 1000) + 1000) % 1000 | 0).padStart(3, '0')}` : base;
}

export function projectName(p: Pick<ProjectMetadata, 'customDisplayName' | 'name'>): string {
  return (p.customDisplayName && p.customDisplayName.trim()) || p.name;
}

export function projectPort(p: ProjectMetadata): number {
  return p.allocatedPort || p.preferredPort || p.configuredPort;
}

export function projectUrl(p: ProjectMetadata): string {
  return `http://localhost:${projectPort(p)}/`;
}

export function frameworkLabel(p: ProjectMetadata): string {
  return FRAMEWORK_DISPLAY_NAMES[p.framework] || p.technology || 'Project';
}

export function shortPath(path: string, keep = 2): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  if (parts.length <= keep + 1) return path;
  return `…\\${parts.slice(-keep).join('\\')}`;
}

export function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'running':
      return 'Running';
    case 'starting':
      return 'Starting';
    case 'stopping':
      return 'Stopping';
    case 'error':
      return 'Crashed';
    default:
      return 'Stopped';
  }
}

export function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return 'Working late';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Case-insensitive "all words must match" filter used by search boxes. */
export function matchesQuery(haystack: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const h = haystack.toLowerCase();
  return q.split(/\s+/).every(word => h.includes(word));
}
