import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { ConsoleEntry, LogEntry, NetworkRequestEntry, PageLoadInfo } from '../../shared/types';

/**
 * High-frequency data (terminal output, network requests, console messages)
 * lives outside React context in small external stores. Incoming batches are
 * coalesced and only the components that read a project's feed re-render.
 */

type Listener = () => void;
const EMPTY: never[] = [];

interface Keyed {
  id: string;
  projectId: string;
}

/** How long a project's feed stays in memory after the last view showing it closes (quick tab switches keep it). */
const EVICT_AFTER_MS = 60_000;

/**
 * Per-project data is only kept for projects a mounted view shows ("tracked":
 * retained, or released less than EVICT_AFTER_MS ago). Items for other
 * projects are dropped — the main process keeps the full history and a view
 * loads it when it starts showing the project. `watch` tells the main process
 * which projects to push live batches for at all.
 */
export class ProjectFeed<T extends Keyed> {
  private data = new Map<string, Map<string, T>>();
  private snapshots = new Map<string, T[]>();
  private all: T[] = [];
  private listeners = new Set<Listener>();
  private loaded = new Set<string>();
  private queue: T[] = [];
  private timer: number | null = null;
  private retained = new Map<string, number>();
  private evictTimers = new Map<string, number>();
  private generations = new Map<string, number>();
  private watched = new Set<string>();

  constructor(
    private readonly maxPerProject: number,
    private readonly maxAll = 0,
    private readonly watch?: (projectIds: string[]) => void,
    /** Optional size budget on top of the item caps (e.g. log text: one entry can be a 60 kB stdout chunk). */
    private readonly budget?: { weigh: (item: T) => number; perProject: number; all: number }
  ) {}

  private isTracked(projectId: string): boolean {
    return this.retained.has(projectId) || this.evictTimers.has(projectId);
  }

  /** A view starts showing this project's feed. Returns the release function. */
  retain(projectId: string): () => void {
    const pendingEvict = this.evictTimers.get(projectId);
    if (pendingEvict !== undefined) {
      window.clearTimeout(pendingEvict);
      this.evictTimers.delete(projectId);
    }
    this.retained.set(projectId, (this.retained.get(projectId) || 0) + 1);
    if (this.watch && !this.watched.has(projectId)) {
      this.watched.add(projectId);
      this.watch(Array.from(this.watched));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release(projectId);
    };
  }

  private release(projectId: string): void {
    const n = (this.retained.get(projectId) || 1) - 1;
    if (n > 0) {
      this.retained.set(projectId, n);
      return;
    }
    this.retained.delete(projectId);
    this.evictTimers.set(
      projectId,
      window.setTimeout(() => this.evict(projectId), EVICT_AFTER_MS)
    );
  }

  private evict(projectId: string): void {
    this.evictTimers.delete(projectId);
    if (this.retained.has(projectId)) return;
    this.data.delete(projectId);
    this.snapshots.delete(projectId);
    this.loaded.delete(projectId);
    // A history load still in flight for this project must not land later.
    this.generations.set(projectId, (this.generations.get(projectId) || 0) + 1);
    if (this.watch && this.watched.delete(projectId)) this.watch(Array.from(this.watched));
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (projectId: string): T[] => {
    let snap = this.snapshots.get(projectId);
    if (!snap) {
      const map = this.data.get(projectId);
      if (!map || map.size === 0) return EMPTY;
      snap = Array.from(map.values());
      this.snapshots.set(projectId, snap);
    }
    return snap;
  };

  getAll = (): T[] => this.all;

  push(items: T[]): void {
    if (!items.length) return;
    this.queue.push(...items);
    if (this.timer === null) this.timer = window.setTimeout(() => this.flush(), 50);
  }

  flush(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.queue.length) return;
    const items = this.queue;
    this.queue = [];
    this.apply(items);
  }

  private apply(items: T[], prepend = false): void {
    const touched = new Set<string>();
    if (prepend) {
      // History goes first; versions that streamed in meanwhile are newer and win.
      const byProject = new Map<string, T[]>();
      for (const item of items) {
        const list = byProject.get(item.projectId) || [];
        list.push(item);
        byProject.set(item.projectId, list);
      }
      for (const [projectId, list] of byProject) {
        const existing = this.data.get(projectId) || new Map<string, T>();
        const merged = new Map<string, T>();
        for (const item of list) merged.set(item.id, existing.get(item.id) ?? item);
        for (const [id, v] of existing) if (!merged.has(id)) merged.set(id, v);
        this.data.set(projectId, merged);
        touched.add(projectId);
      }
    } else {
      for (const item of items) {
        if (!this.isTracked(item.projectId)) continue;
        let map = this.data.get(item.projectId);
        if (!map) {
          map = new Map();
          this.data.set(item.projectId, map);
        }
        map.set(item.id, item);
        touched.add(item.projectId);
      }
    }
    for (const projectId of touched) {
      const current = this.data.get(projectId)!;
      while (current.size > this.maxPerProject) {
        current.delete(current.keys().next().value as string);
      }
      if (this.budget) {
        const { weigh, perProject } = this.budget;
        let weight = 0;
        for (const v of current.values()) weight += weigh(v);
        for (const [id, v] of current) {
          if (weight <= perProject || current.size <= 1) break;
          current.delete(id);
          weight -= weigh(v);
        }
      }
      this.snapshots.delete(projectId);
    }
    if (this.maxAll > 0 && !prepend) {
      const next = this.all.concat(items);
      this.all = this.trimAll(next.length > this.maxAll ? next.slice(next.length - this.maxAll) : next);
    }
    this.emit();
  }

  /** Oldest-first trim of the cross-project list to the size budget (keeps the newest item). */
  private trimAll(list: T[]): T[] {
    if (!this.budget) return list;
    const { weigh, all } = this.budget;
    let weight = 0;
    for (const v of list) weight += weigh(v);
    let drop = 0;
    while (weight > all && drop < list.length - 1) weight -= weigh(list[drop++]);
    return drop ? list.slice(drop) : list;
  }

  /** Load history from the main process once per project (again after it was evicted). */
  ensureLoaded(projectId: string, loader: () => Promise<T[]>): void {
    if (this.loaded.has(projectId)) return;
    this.loaded.add(projectId);
    // Show what the cross-project list already has right away; the full history merges in when it arrives.
    if (this.maxAll && !this.data.get(projectId)?.size) {
      const known = this.all.filter(i => i.projectId === projectId);
      if (known.length) this.apply(known, true);
    }
    const generation = this.generations.get(projectId) || 0;
    const current = () => (this.generations.get(projectId) || 0) === generation && this.isTracked(projectId);
    loader()
      .then(items => {
        if (current() && items && items.length) this.apply(items, true);
      })
      .catch(() => {
        if (current()) this.loaded.delete(projectId);
      });
  }

  /** The cross-project list (Output view). Per-project lists load when a view shows the project. */
  seedAll(items: T[]): void {
    if (!items.length || !this.maxAll) return;
    this.all = this.trimAll(items.slice(-this.maxAll));
    this.emit();
  }

  clear(projectId?: string | null): void {
    if (projectId) {
      this.data.delete(projectId);
      this.snapshots.delete(projectId);
      this.queue = this.queue.filter(i => i.projectId !== projectId);
      if (this.maxAll) this.all = this.all.filter(i => i.projectId !== projectId);
    } else {
      this.data.clear();
      this.snapshots.clear();
      this.queue = [];
      this.all = [];
    }
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

// Log text is budgeted like the main process does (4M characters per project, 8M across projects).
export const logsFeed = new ProjectFeed<LogEntry>(2500, 4000, undefined, {
  weigh: l => l.text.length,
  perProject: 4 * 1024 * 1024,
  all: 8 * 1024 * 1024
});
export const networkFeed = new ProjectFeed<NetworkRequestEntry>(1500, 0, ids => window.projectHubAPI?.watchFeeds({ network: ids }));
export const consoleFeed = new ProjectFeed<ConsoleEntry>(3000, 0, ids => window.projectHubAPI?.watchFeeds({ console: ids }));

// Page load timings (small; plain store)
const pageLoads = new Map<string, PageLoadInfo[]>();
const pageLoadListeners = new Set<Listener>();
export const pageLoadStore = {
  subscribe(l: Listener) {
    pageLoadListeners.add(l);
    return () => pageLoadListeners.delete(l);
  },
  get(projectId: string): PageLoadInfo[] {
    return pageLoads.get(projectId) || EMPTY;
  },
  upsert(info: PageLoadInfo) {
    const list = (pageLoads.get(info.projectId) || []).slice();
    const i = list.findIndex(l => l.loadId === info.loadId);
    if (i >= 0) list[i] = info;
    else list.push(info);
    pageLoads.set(info.projectId, list.slice(-30));
    pageLoadListeners.forEach(l => l());
  },
  seed(projectId: string, list: PageLoadInfo[]) {
    if (!list.length || pageLoads.has(projectId)) return;
    pageLoads.set(projectId, list);
    pageLoadListeners.forEach(l => l());
  }
};

// ----------------------------------------------------------------- hooks

const api = () => window.projectHubAPI;

// Each hook retains its project's feed while mounted (retain first: it registers
// the live push with the main process before the history request goes out).

export function useProjectLogs(projectId: string): LogEntry[] {
  useEffect(() => {
    const release = logsFeed.retain(projectId);
    logsFeed.ensureLoaded(projectId, () => api()?.getLogs(projectId) ?? Promise.resolve([]));
    return release;
  }, [projectId]);
  return useSyncExternalStore(logsFeed.subscribe, () => logsFeed.get(projectId));
}

export function useAllLogs(): LogEntry[] {
  return useSyncExternalStore(logsFeed.subscribe, logsFeed.getAll);
}

export function useNetwork(projectId: string): NetworkRequestEntry[] {
  useEffect(() => {
    const release = networkFeed.retain(projectId);
    networkFeed.ensureLoaded(projectId, () => api()?.getNetworkRequests(projectId) ?? Promise.resolve([]));
    api()
      ?.getPageLoads(projectId)
      .then(list => pageLoadStore.seed(projectId, list))
      .catch(() => undefined);
    return release;
  }, [projectId]);
  return useSyncExternalStore(networkFeed.subscribe, () => networkFeed.get(projectId));
}

export function useConsole(projectId: string): ConsoleEntry[] {
  useEffect(() => {
    const release = consoleFeed.retain(projectId);
    consoleFeed.ensureLoaded(projectId, () => api()?.getConsole(projectId) ?? Promise.resolve([]));
    return release;
  }, [projectId]);
  return useSyncExternalStore(consoleFeed.subscribe, () => consoleFeed.get(projectId));
}

export function usePageLoads(projectId: string): PageLoadInfo[] {
  return useSyncExternalStore(pageLoadStore.subscribe, () => pageLoadStore.get(projectId));
}

/** Console error/warning counts for the latest page load. */
export function useConsoleCounts(projectId: string): { errors: number; warnings: number } {
  const entries = useConsole(projectId);
  return useMemo(() => {
    let latest = 0;
    for (const e of entries) if ((e.loadId || 0) > latest) latest = e.loadId || 0;
    let errors = 0;
    let warnings = 0;
    for (const e of entries) {
      if ((e.loadId || 0) !== latest) continue;
      if (e.level === 'error') errors++;
      else if (e.level === 'warning') warnings++;
    }
    return { errors, warnings };
  }, [entries]);
}

export function latestLoadId(items: Array<{ loadId?: number }>): number {
  let latest = 0;
  for (const i of items) if ((i.loadId || 0) > latest) latest = i.loadId || 0;
  return latest;
}
