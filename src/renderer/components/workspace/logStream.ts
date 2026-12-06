// Pure helpers for the project Logs tab (no React, unit-tested in test/log-stream.test.ts).
import { ConsoleEntry, LogEntry, NetworkRequestEntry } from '../../../shared/types';

export type LogSource = 'all' | 'server' | 'console' | 'network' | 'neemo';
type Kind = Exclude<LogSource, 'all'>;

export interface LogItem {
  id: string;
  time: number;
  kind: Kind;
  level: 'error' | 'warning' | 'info';
  text: string;
  stack?: string;
  where?: string;
}

export const TAG: Record<Kind, string> = { server: 'SERVER', console: 'CONSOLE', network: 'NETWORK', neemo: 'NEEMO' };

function fileLabel(url?: string, line?: number): string | undefined {
  if (!url) return undefined;
  let name = url;
  try {
    const segs = new URL(url).pathname.split('/').filter(Boolean);
    name = segs[segs.length - 1] || new URL(url).host;
  } catch {
    /* keep raw */
  }
  return line ? `${name}:${line}` : name;
}

export function fromLog(l: LogEntry): LogItem {
  return {
    id: `s${l.id}`,
    time: l.timestamp,
    kind: l.stream === 'system' ? 'neemo' : 'server',
    level: l.isError ? 'error' : l.stream === 'stderr' ? 'warning' : 'info',
    text: l.text.replace(/\n$/, '')
  };
}

/** null for messages the stream leaves out (navigation markers, and failed loads the network feed already reports with more detail). */
export function fromConsole(e: ConsoleEntry): LogItem | null {
  if (e.source === 'navigation' || e.source === 'network') return null;
  return {
    id: `c${e.id}`,
    time: e.timestamp,
    kind: 'console',
    level: e.level === 'error' ? 'error' : e.level === 'warning' ? 'warning' : 'info',
    text: e.text,
    stack: e.stack,
    where: fileLabel(e.url, e.lineNumber)
  };
}

/** Only problems: a failed request or an HTTP error. Everything else stays in the Network tab. */
export function fromNetwork(r: NetworkRequestEntry): LogItem | null {
  const failed = r.failed && !(r.canceled && r.status);
  if (!failed && r.status < 400) return null;
  const result = failed ? `failed · ${r.errorText || 'no response'}` : `${r.status}${r.statusText ? ` ${r.statusText}` : ''}`;
  return {
    id: `n${r.id}`,
    time: r.timestamp,
    kind: 'network',
    level: failed || r.status >= 500 ? 'error' : 'warning',
    text: `${r.method} ${r.url} → ${result}${r.timeMs > 0 ? ` · ${Math.round(r.timeMs)} ms` : ''}`
  };
}

/** Merges lists that are each already in time order (the feeds append as things happen). */
export function mergeByTime(lists: LogItem[][]): LogItem[] {
  const out: LogItem[] = [];
  const idx = lists.map(() => 0);
  for (;;) {
    let best = -1;
    for (let i = 0; i < lists.length; i++) {
      const item = lists[i][idx[i]];
      if (item && (best < 0 || item.time < lists[best][idx[best]].time)) best = i;
    }
    if (best < 0) return out;
    out.push(lists[best][idx[best]++]);
  }
}

