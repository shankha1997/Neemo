import { ConsoleEntry } from '../../shared/types';

export type ConsoleBatchCallback = (entries: ConsoleEntry[]) => void;

/**
 * Browser console messages (console.*, uncaught exceptions, network and
 * browser warnings) captured from each project's Neemo browser via CDP.
 */
export class ConsoleService {
  private static MAX_PER_PROJECT = 3000;
  private static FLUSH_INTERVAL_MS = 100;

  private static byProject = new Map<string, ConsoleEntry[]>();
  private static pending: ConsoleEntry[] = [];
  private static flushTimer: ReturnType<typeof setTimeout> | null = null;
  private static listeners = new Set<ConsoleBatchCallback>();
  private static clearListeners = new Set<(projectId?: string) => void>();

  public static onBatch(cb: ConsoleBatchCallback): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  public static onCleared(cb: (projectId?: string) => void): () => void {
    this.clearListeners.add(cb);
    return () => this.clearListeners.delete(cb);
  }

  public static add(entry: ConsoleEntry): void {
    let list = this.byProject.get(entry.projectId);
    if (!list) {
      list = [];
      this.byProject.set(entry.projectId, list);
    }
    list.push(entry);
    if (list.length > this.MAX_PER_PROJECT) list.splice(0, list.length - this.MAX_PER_PROJECT);
    this.pending.push(entry);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), this.FLUSH_INTERVAL_MS);
  }

  public static get(projectId: string): ConsoleEntry[] {
    return (this.byProject.get(projectId) || []).slice();
  }

  public static counts(projectId: string, loadId?: number): { errors: number; warnings: number } {
    let errors = 0;
    let warnings = 0;
    for (const e of this.byProject.get(projectId) || []) {
      if (loadId !== undefined && e.loadId !== loadId) continue;
      if (e.level === 'error') errors++;
      else if (e.level === 'warning') warnings++;
    }
    return { errors, warnings };
  }

  public static clear(projectId?: string): void {
    if (projectId) {
      this.byProject.delete(projectId);
      this.pending = this.pending.filter(e => e.projectId !== projectId);
    } else {
      this.byProject.clear();
      this.pending = [];
    }
    for (const l of this.clearListeners) {
      try {
        l(projectId);
      } catch {
        /* ignore */
      }
    }
  }

  public static flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pending.length === 0) return;
    const batch = this.pending;
    this.pending = [];
    for (const l of this.listeners) {
      try {
        l(batch);
      } catch (err) {
        console.error('[Neemo] console batch listener failed', err);
      }
    }
  }
}
