import {
  NetworkEntryDetails,
  NetworkRequestEntry,
  NetworkResourceType,
  PageLoadInfo,
  WebSocketFrame
} from '../../shared/types';
import { requestDisplayName } from './cdp-recorder';

export type NetworkBatchCallback = (entries: NetworkRequestEntry[]) => void;
export type BodyFetcher = (requestId: string) => Promise<{ body: string; base64Encoded: boolean }>;

/**
 * Best-effort type classification for a URL/content-type pair. The Neemo
 * browser reports the real Chromium resource type, so this is only used as a
 * fallback (e.g. for requests recorded by older callers).
 */
export function classifyResourceType(url: string, contentType: string = ''): NetworkResourceType {
  const lowerUrl = url.toLowerCase().split('?')[0];
  const lowerCt = contentType.toLowerCase();
  if (lowerUrl.startsWith('ws://') || lowerUrl.startsWith('wss://') || lowerCt.includes('websocket')) return 'socket';
  if (/\.(m?js|ts)$/.test(lowerUrl) || lowerUrl.includes('/@vite/client') || lowerCt.includes('javascript')) return 'js';
  if (lowerUrl.endsWith('.css') || lowerCt.includes('text/css')) return 'css';
  if (/\.(ttf|woff2?|eot|otf)$/.test(lowerUrl) || lowerCt.includes('font/')) return 'font';
  if (/\.(png|jpe?g|gif|svg|webp|ico|avif)$/.test(lowerUrl) || lowerCt.includes('image/')) return 'img';
  if (/\.(mp4|webm|mp3|wav|ogg)$/.test(lowerUrl) || lowerCt.includes('video/') || lowerCt.includes('audio/')) return 'media';
  if (lowerUrl.endsWith('.webmanifest') || lowerCt.includes('manifest+json')) return 'manifest';
  if (lowerUrl.endsWith('.wasm') || lowerCt.includes('wasm')) return 'wasm';
  if (lowerCt.includes('text/html')) return 'doc';
  if (lowerCt.includes('json') || lowerCt.includes('xml') || lowerCt.includes('text/plain')) return 'fetch';
  return 'other';
}

export const extractNameFromUrl = requestDisplayName;

const NO_SESSION_MESSAGE =
  'Open this project in the Neemo browser to load response bodies — they are read directly from Chromium.';
const DROPPED_MESSAGE =
  'Neemo released this older response body to save memory. Open the project in the Neemo browser and reload the page to capture it again.';
const EVICTED_MESSAGE =
  'Chromium no longer has this response body (the page navigated or its buffer was full). Reload the page to capture it again.';

function canHaveBody(entry: NetworkRequestEntry): boolean {
  if (!entry.finished || entry.failed) return false;
  if (entry.type === 'socket') return false;
  if (entry.status === 204 || entry.status === 205) return false;
  if (entry.status >= 300 && entry.status < 400 && entry.status !== 304) return false;
  return true;
}

/**
 * In-memory store of the network traffic captured from every project's
 * Neemo browser. Updates are coalesced and pushed to listeners in batches so
 * the UI stays smooth even when a page fires hundreds of requests.
 */
export class NetworkTracker {
  private static MAX_REQUESTS_PER_PROJECT = 1500;
  private static FLUSH_INTERVAL_MS = 120;

  private static byProject = new Map<string, Map<string, NetworkRequestEntry>>();
  private static details = new Map<string, Map<string, Omit<NetworkEntryDetails, 'id'>>>();
  private static pageLoads = new Map<string, PageLoadInfo[]>();
  private static bodyFetchers = new Map<string, BodyFetcher>();

  /**
   * Response bodies kept in memory per project (characters). Bodies are read
   * eagerly for fetch/XHR/documents (up to 10 MB each), so a busy app could
   * otherwise pile up gigabytes. Past the budget the oldest bodies are dropped;
   * opening such a request reads the body from Chromium again when it still
   * has it (the same lazy path scripts and images use).
   */
  private static BODY_BUDGET_CHARS = 32 * 1024 * 1024;
  private static bodySizes = new Map<string, Map<string, number>>();
  private static bodyTotals = new Map<string, number>();
  /** Requests whose body was released by the budget (for an accurate message when it cannot be re-read). */
  private static droppedBodies = new Map<string, Set<string>>();

  private static dirty = new Map<string, NetworkRequestEntry>();
  private static flushTimer: ReturnType<typeof setTimeout> | null = null;

  private static batchListeners = new Set<NetworkBatchCallback>();
  private static clearListeners = new Set<(projectId?: string) => void>();
  private static pageLoadListeners = new Set<(info: PageLoadInfo) => void>();

  // ------------------------------------------------------------ subscriptions

  public static onBatch(callback: NetworkBatchCallback): () => void {
    this.batchListeners.add(callback);
    return () => this.batchListeners.delete(callback);
  }

  /** Per-entry listener (kept for backwards compatibility). */
  public static onNetworkRequest(callback: (entry: NetworkRequestEntry) => void): () => void {
    return this.onBatch(entries => entries.forEach(callback));
  }

  public static onCleared(callback: (projectId?: string) => void): () => void {
    this.clearListeners.add(callback);
    return () => this.clearListeners.delete(callback);
  }

  public static onPageLoad(callback: (info: PageLoadInfo) => void): () => void {
    this.pageLoadListeners.add(callback);
    return () => this.pageLoadListeners.delete(callback);
  }

  // ------------------------------------------------------------------ writes

  public static upsert(entry: NetworkRequestEntry): void {
    let list = this.byProject.get(entry.projectId);
    if (!list) {
      list = new Map();
      this.byProject.set(entry.projectId, list);
    }
    list.set(entry.id, entry);

    while (list.size > this.MAX_REQUESTS_PER_PROJECT) {
      const oldest = list.keys().next().value as string;
      list.delete(oldest);
      this.details.get(entry.projectId)?.delete(oldest);
      this.forgetBody(entry.projectId, oldest);
    }

    this.dirty.set(entry.id, entry);
    this.scheduleFlush();
  }

  /** Alias of upsert used by older callers and tests. */
  public static addRequest(entry: NetworkRequestEntry): void {
    this.upsert(entry);
  }

  public static setDetails(projectId: string, id: string, patch: Partial<NetworkEntryDetails>): void {
    let map = this.details.get(projectId);
    if (!map) {
      map = new Map();
      this.details.set(projectId, map);
    }
    const { id: _ignored, ...rest } = patch as NetworkEntryDetails;
    map.set(id, { ...(map.get(id) || {}), ...rest });
    if (typeof rest.responseBody === 'string') this.trackBody(projectId, id, rest.responseBody.length);
  }

  private static trackBody(projectId: string, id: string, size: number): void {
    this.droppedBodies.get(projectId)?.delete(id);
    let sizes = this.bodySizes.get(projectId);
    if (!sizes) {
      sizes = new Map();
      this.bodySizes.set(projectId, sizes);
    }
    let total = (this.bodyTotals.get(projectId) || 0) - (sizes.get(id) || 0) + size;
    // Re-insert so the map stays ordered oldest → newest.
    sizes.delete(id);
    sizes.set(id, size);
    for (const [oldId, oldSize] of sizes) {
      if (total <= this.BODY_BUDGET_CHARS || oldId === id) break;
      sizes.delete(oldId);
      total -= oldSize;
      const stored = this.details.get(projectId)?.get(oldId);
      if (stored) {
        let dropped = this.droppedBodies.get(projectId);
        if (!dropped) this.droppedBodies.set(projectId, (dropped = new Set()));
        dropped.add(oldId);
        const { responseBody: _b, responseBase64: _e, ...keep } = stored;
        this.details.get(projectId)!.set(oldId, keep);
      }
    }
    this.bodyTotals.set(projectId, total);
  }

  private static forgetBody(projectId: string, id: string): void {
    this.droppedBodies.get(projectId)?.delete(id);
    const sizes = this.bodySizes.get(projectId);
    const size = sizes?.get(id);
    if (size === undefined) return;
    sizes!.delete(id);
    this.bodyTotals.set(projectId, (this.bodyTotals.get(projectId) || 0) - size);
  }

  public static appendFrame(projectId: string, id: string, frame: WebSocketFrame): void {
    let map = this.details.get(projectId);
    if (!map) {
      map = new Map();
      this.details.set(projectId, map);
    }
    const current = map.get(id) || {};
    const frames = current.frames ? current.frames.slice(-499) : [];
    frames.push(frame);
    map.set(id, { ...current, frames });
  }

  public static recordPageLoad(info: PageLoadInfo): void {
    const list = this.pageLoads.get(info.projectId) || [];
    const idx = list.findIndex(l => l.loadId === info.loadId);
    if (idx >= 0) list[idx] = info;
    else list.push(info);
    this.pageLoads.set(info.projectId, list.slice(-30));
    for (const l of this.pageLoadListeners) {
      try {
        l(info);
      } catch (err) {
        console.error('[Neemo] page load listener failed', err);
      }
    }
  }

  public static setBodyFetcher(projectId: string, fetcher: BodyFetcher | null): void {
    if (fetcher) this.bodyFetchers.set(projectId, fetcher);
    else this.bodyFetchers.delete(projectId);
  }

  public static clearRequests(projectId?: string): void {
    if (projectId) {
      this.byProject.set(projectId, new Map());
      this.details.delete(projectId);
      this.bodySizes.delete(projectId);
      this.bodyTotals.delete(projectId);
      this.droppedBodies.delete(projectId);
      for (const [id, e] of this.dirty) if (e.projectId === projectId) this.dirty.delete(id);
    } else {
      this.byProject.clear();
      this.details.clear();
      this.bodySizes.clear();
      this.bodyTotals.clear();
      this.droppedBodies.clear();
      this.dirty.clear();
    }
    for (const l of this.clearListeners) {
      try {
        l(projectId);
      } catch {
        /* ignore */
      }
    }
  }

  // ------------------------------------------------------------------- reads

  public static getRequests(projectId: string): NetworkRequestEntry[] {
    return Array.from(this.byProject.get(projectId)?.values() || []);
  }

/** Request / failed counts for one page load (or all), without copying the list. */
  public static countRequests(projectId: string, loadId?: number): { requests: number; failed: number } {
    let requests = 0;
    let failed = 0;
    for (const r of this.byProject.get(projectId)?.values() || []) {
      if (loadId !== undefined && r.loadId !== loadId) continue;
      requests++;
      if (r.failed || r.status >= 400) failed++;
    }
    return { requests, failed };
  }

  public static getEntry(projectId: string, id: string): NetworkRequestEntry | undefined {
    return this.byProject.get(projectId)?.get(id);
  }

  public static getPageLoads(projectId: string): PageLoadInfo[] {
    return this.pageLoads.get(projectId) || [];
  }

  /**
   * Full request/response payloads for one entry. Response bodies that were
   * not captured eagerly (scripts, styles, images…) are read from Chromium on
   * demand while the browser session is alive.
   */
  public static async getDetails(projectId: string, id: string): Promise<NetworkEntryDetails> {
    const entry = this.getEntry(projectId, id);
    const stored = this.details.get(projectId)?.get(id) || {};
    if (!entry) return { id, ...stored, responseBodyError: stored.responseBodyError || 'This request is no longer in the log.' };

    const needsBody = stored.responseBody === undefined && !stored.responseBodyError && canHaveBody(entry);
    if (needsBody && entry.requestId) {
      const fetcher = this.bodyFetchers.get(projectId);
      const dropped = !!this.droppedBodies.get(projectId)?.has(id);
      if (!fetcher) return { id, ...stored, responseBodyError: dropped ? DROPPED_MESSAGE : NO_SESSION_MESSAGE };
      try {
        const res = await fetcher(entry.requestId);
        const patch = { responseBody: res?.body ?? '', responseBase64: !!res?.base64Encoded };
        this.setDetails(projectId, id, patch);
        return { id, ...stored, ...patch };
      } catch {
        return { id, ...stored, responseBodyError: dropped ? DROPPED_MESSAGE : EVICTED_MESSAGE };
      }
    }

    if (!canHaveBody(entry) && stored.responseBody === undefined && !stored.responseBodyError) {
      const reason = entry.failed
        ? `The request failed${entry.errorText ? ` (${entry.errorText})` : ''} — there is no response body.`
        : !entry.finished
          ? 'The request is still in progress.'
          : 'This response has no body.';
      return { id, ...stored, responseBodyError: reason };
    }
    return { id, ...stored };
  }

  // ---------------------------------------------------------------- batching

  private static scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), this.FLUSH_INTERVAL_MS);
  }

  public static flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.dirty.size === 0) return;
    // Entries are already snapshots (the recorder upserts a fresh copy each time): no second copy.
    const batch = Array.from(this.dirty.values());
    this.dirty.clear();
    for (const listener of this.batchListeners) {
      try {
        listener(batch);
      } catch (err) {
        console.error('[Neemo] network batch listener failed', err);
      }
    }
  }
}
