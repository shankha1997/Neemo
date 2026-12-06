import { useEffect, useSyncExternalStore } from 'react';
import type { ProjectResourceSample, ResourceSnapshot } from '../../shared/types';

/** 10 minutes at one sample per 2 s. Kept for the session, so leaving the view keeps the history. */
const MAX_POINTS = 300;

export interface ResourcePoint extends ProjectResourceSample {
  at: number;
}

interface State {
  latest: ResourceSnapshot | null;
  history: Record<string, ResourcePoint[]>;
}

let state: State = { latest: null, history: {} };
const listeners = new Set<() => void>();
let subscribed = false;
let watchers = 0;

function ingest(snap: ResourceSnapshot): void {
  const history = { ...state.history };
  for (const [id, sample] of Object.entries(snap.projects)) {
    const list = (history[id] ?? []).concat({ ...sample, at: snap.at });
    history[id] = list.length > MAX_POINTS ? list.slice(list.length - MAX_POINTS) : list;
  }
  state = { latest: snap, history };
  listeners.forEach(l => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  if (!subscribed && window.projectHubAPI) {
    subscribed = true;
    window.projectHubAPI.onResourceSample(ingest);
  }
  return () => listeners.delete(cb);
}

/** Keeps sampling on while mounted (and enabled); main stops when the last watcher goes. */
export function useResourceWatch(enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    if (watchers++ === 0) window.projectHubAPI?.watchResources(true);
    return () => {
      if (--watchers === 0) window.projectHubAPI?.watchResources(false);
    };
  }, [enabled]);
}

/** Samples are taken only while some component uses this hook. */
export function useResources(): State {
  useResourceWatch();
  return useSyncExternalStore(subscribe, () => state);
}

/** One project's history; re-renders only when that project gets a sample. */
export function useProjectResources(projectId: string): ResourcePoint[] | undefined {
  useResourceWatch();
  return useSyncExternalStore(subscribe, () => state.history[projectId]);
}
