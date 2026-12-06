import { useSyncExternalStore } from 'react';
import type { PortForwardEntry, ProjectMetadata } from '../../shared/types';

/** What happened to a project this session, newest first. Not persisted. */
export interface ActivityEvent {
  id: number;
  projectId: string;
  at: number;
  kind: 'started' | 'found' | 'stopped' | 'crashed' | 'shared' | 'unshared';
  text: string;
}

const MAX_EVENTS = 50;
const MODE_LABEL: Record<PortForwardEntry['mode'], string> = { localhost: 'on localhost', lan: 'on your network', public: 'with a public link' };

let events: ActivityEvent[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

/** The event a status change means, or null. Needs the previous status: the first status seen at startup is not news. */
export function statusEvent(prev: ProjectMetadata['status'] | undefined, next: ProjectMetadata): Omit<ActivityEvent, 'id' | 'at'> | null {
  if (!prev || prev === next.status) return null;
  const port = next.allocatedPort ?? next.configuredPort;
  const base = { projectId: next.id };
  if (next.status === 'running')
    return prev === 'starting'
      ? { ...base, kind: 'started', text: `started on :${port}` }
      : { ...base, kind: 'found', text: `found running on :${port}` };
  if (next.status === 'error') return { ...base, kind: 'crashed', text: 'stopped unexpectedly' };
  if (next.status === 'stopped' && (prev === 'running' || prev === 'stopping' || prev === 'starting')) return { ...base, kind: 'stopped', text: 'stopped' };
  return null;
}

export function forwardEvent(entry: PortForwardEntry): Omit<ActivityEvent, 'id' | 'at'> {
  return entry.isActive
    ? { projectId: entry.projectId, kind: 'shared', text: `shared ${MODE_LABEL[entry.mode]}` }
    : { projectId: entry.projectId, kind: 'unshared', text: 'stopped sharing' };
}

export function recordActivity(event: Omit<ActivityEvent, 'id' | 'at'> | null): void {
  if (!event) return;
  // A forward is pushed again when its details change (e.g. the public URL arrives): one line per change of state.
  const last = events.find(e => e.projectId === event.projectId);
  if (last && last.kind === event.kind && last.text === event.text) return;
  events = [{ ...event, id: nextId++, at: Date.now() }, ...events].slice(0, MAX_EVENTS);
  listeners.forEach(l => l());
}

export function useActivity(): ActivityEvent[] {
  return useSyncExternalStore(
    cb => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => events
  );
}
