/**
 * Chrome DevTools Protocol recorder.
 *
 * Consumes the raw CDP event stream of one page (the Neemo browser's guest
 * webContents) and turns it into exact NetworkRequestEntry / ConsoleEntry
 * records — the same source of truth Chrome DevTools itself uses.
 *
 * This module has no Electron dependency so it can be unit-tested by feeding
 * recorded CDP events into it.
 */
import {
  ConsoleEntry,
  ConsoleLevel,
  NetworkEntryDetails,
  NetworkRequestEntry,
  NetworkResourceType,
  NetworkTiming,
  PageLoadInfo,
  WebSocketFrame
} from '../../shared/types';

export type CdpSend = (method: string, params?: Record<string, unknown>) => Promise<any>;

export interface RecorderSink {
  upsertRequest(entry: NetworkRequestEntry): void;
  setDetails(projectId: string, id: string, patch: Partial<NetworkEntryDetails>): void;
  appendFrame(projectId: string, id: string, frame: WebSocketFrame): void;
  addConsole(entry: ConsoleEntry): void;
  pageLoad(info: PageLoadInfo): void;
}

export const STATUS_TEXT: Record<number, string> = {
  100: 'Continue', 101: 'Switching Protocols', 103: 'Early Hints',
  200: 'OK', 201: 'Created', 202: 'Accepted', 203: 'Non-Authoritative Information', 204: 'No Content',
  205: 'Reset Content', 206: 'Partial Content', 207: 'Multi-Status',
  301: 'Moved Permanently', 302: 'Found', 303: 'See Other', 304: 'Not Modified', 307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request', 401: 'Unauthorized', 402: 'Payment Required', 403: 'Forbidden', 404: 'Not Found',
  405: 'Method Not Allowed', 406: 'Not Acceptable', 407: 'Proxy Authentication Required', 408: 'Request Timeout',
  409: 'Conflict', 410: 'Gone', 411: 'Length Required', 412: 'Precondition Failed', 413: 'Payload Too Large',
  414: 'URI Too Long', 415: 'Unsupported Media Type', 416: 'Range Not Satisfiable', 417: 'Expectation Failed',
  418: "I'm a teapot", 422: 'Unprocessable Entity', 423: 'Locked', 425: 'Too Early', 426: 'Upgrade Required',
  428: 'Precondition Required', 429: 'Too Many Requests', 431: 'Request Header Fields Too Large',
  451: 'Unavailable For Legal Reasons',
  500: 'Internal Server Error', 501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable',
  504: 'Gateway Timeout', 505: 'HTTP Version Not Supported'
};

export function mapResourceType(cdpType: string | undefined, url: string, mimeType = ''): NetworkResourceType {
  switch (cdpType) {
    case 'XHR':
    case 'Fetch':
    case 'EventSource':
    case 'Preflight':
      return 'fetch';
    case 'Document':
      return 'doc';
    case 'Stylesheet':
      return 'css';
    case 'Script':
      return 'js';
    case 'Font':
      return 'font';
    case 'Image':
      return 'img';
    case 'Media':
      return 'media';
    case 'Manifest':
      return 'manifest';
    case 'WebSocket':
      return 'socket';
    default:
      if (/\.wasm(\?|#|$)/i.test(url) || /application\/wasm/i.test(mimeType)) return 'wasm';
      return 'other';
  }
}

export function requestDisplayName(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === 'data:') return url.slice(0, 40);
    const segments = u.pathname.split('/').filter(Boolean);
    const last = segments.length ? decodeURIComponent(segments[segments.length - 1]) : u.host;
    return `${last}${u.search}`;
  } catch {
    const parts = url.split('/');
    return parts[parts.length - 1] || url;
  }
}

function fileName(url?: string): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    const segs = u.pathname.split('/').filter(Boolean);
    return segs.length ? segs[segs.length - 1] : u.host;
  } catch {
    return url;
  }
}

function formatCallFrame(f: any): string {
  const fn = f.functionName || '(anonymous)';
  return `${fn} @ ${f.url || '<anonymous>'}:${(f.lineNumber ?? 0) + 1}:${(f.columnNumber ?? 0) + 1}`;
}

function collectFrames(stack: any): any[] {
  const frames: any[] = [];
  let cur = stack;
  let depth = 0;
  while (cur && depth < 6) {
    if (Array.isArray(cur.callFrames)) frames.push(...cur.callFrames);
    cur = cur.parent;
    depth++;
  }
  return frames;
}

export function describeInitiator(init: any): { text: string; url?: string; stack?: string[] } {
  if (!init) return { text: 'Other' };
  const frames = collectFrames(init.stack);
  if (init.type === 'script' && frames.length) {
    const top = frames.find(f => f.url) || frames[0];
    return {
      text: `${fileName(top.url) || '(script)'}:${(top.lineNumber ?? 0) + 1}`,
      url: top.url,
      stack: frames.slice(0, 20).map(formatCallFrame)
    };
  }
  switch (init.type) {
    case 'parser':
      return {
        text: init.url ? `${fileName(init.url)}${typeof init.lineNumber === 'number' ? `:${init.lineNumber + 1}` : ''}` : 'Parser',
        url: init.url
      };
    case 'preflight':
      return { text: 'Preflight', url: init.url };
    case 'redirect':
      return { text: 'Redirect', url: init.url };
    case 'preload':
      return { text: 'Preload', url: init.url };
    case 'SignedExchange':
      return { text: 'Signed Exchange', url: init.url };
    default:
      if (init.url) return { text: fileName(init.url), url: init.url };
      return { text: 'Other' };
  }
}

/** Convert a CDP ResourceTiming into DevTools-style timing phases (milliseconds). */
export function computeTiming(t: any, startTs: number, endTs?: number): NetworkTiming | undefined {
  if (!t || typeof t.requestTime !== 'number') return undefined;
  const pos = (v: number) => (typeof v === 'number' && v >= 0 ? v : -1);
  const dnsStart = pos(t.dnsStart);
  const connectStart = pos(t.connectStart);
  const sslStart = pos(t.sslStart);
  const sendStart = pos(t.sendStart);
  const sendEnd = pos(t.sendEnd);
  const headersStart = pos(t.receiveHeadersStart) >= 0 ? t.receiveHeadersStart : pos(t.receiveHeadersEnd);
  const headersEnd = pos(t.receiveHeadersEnd);

  const firstNetwork = [dnsStart, connectStart, sendStart].find(v => v >= 0);
  const round = (n: number) => Math.max(0, Math.round(n * 100) / 100);

  const timing: NetworkTiming = {
    queueing: round((t.requestTime - startTs) * 1000),
    stalled: round(firstNetwork ?? 0)
  };
  if (dnsStart >= 0) timing.dns = round(t.dnsEnd - t.dnsStart);
  if (connectStart >= 0) timing.initialConnection = round(t.connectEnd - t.connectStart);
  if (sslStart >= 0) timing.ssl = round(t.sslEnd - t.sslStart);
  if (sendStart >= 0 && sendEnd >= 0) timing.requestSent = round(sendEnd - sendStart);
  if (headersStart >= 0 && sendEnd >= 0) timing.waitingTTFB = round(headersStart - sendEnd);
  if (typeof endTs === 'number' && headersEnd >= 0) {
    timing.contentDownload = round(endTs * 1000 - (t.requestTime * 1000 + headersEnd));
  }
  return timing;
}

// ---------------------------------------------------------------------------
// Console formatting (RemoteObject -> text), mirroring DevTools' rendering
// ---------------------------------------------------------------------------

function firstLine(s?: string): string {
  return (s || '').split('\n')[0];
}

function previewValue(p: any): string {
  if (p.valuePreview) return formatObjectPreview(p.valuePreview);
  switch (p.type) {
    case 'string':
      return `'${p.value ?? ''}'`;
    case 'function':
      return 'ƒ';
    case 'undefined':
      return 'undefined';
    case 'object':
      return p.subtype === 'null' ? 'null' : p.value ?? 'Object';
    default:
      return p.value ?? '';
  }
}

export function formatObjectPreview(p: any): string {
  if (!p) return '';
  const props: any[] = Array.isArray(p.properties) ? p.properties : [];
  if (p.subtype === 'array' || p.subtype === 'typedarray') {
    const items = props.filter(x => /^\d+$/.test(x.name)).map(previewValue);
    const len = /\((\d+)\)/.exec(p.description || '')?.[1];
    return `${len ? `(${len}) ` : ''}[${items.join(', ')}${p.overflow ? ', …' : ''}]`;
  }
  if (p.subtype === 'map' || p.subtype === 'set') {
    const entries: any[] = Array.isArray(p.entries) ? p.entries : [];
    const body = entries
      .map(e => (e.key ? `${formatObjectPreview(e.key)} => ${formatObjectPreview(e.value)}` : formatObjectPreview(e.value)))
      .join(', ');
    return `${p.description || p.subtype} {${body}${p.overflow ? ', …' : ''}}`;
  }
  if (p.type !== 'object' || ['date', 'regexp', 'error', 'node', 'promise', 'proxy'].includes(p.subtype)) {
    return p.description || String(p.value ?? '');
  }
  const body = props.map(x => `${x.name}: ${previewValue(x)}`).join(', ');
  const prefix = p.description && p.description !== 'Object' ? `${p.description} ` : '';
  return `${prefix}{${body}${p.overflow ? ', …' : ''}}`;
}

export function formatRemoteObject(o: any): string {
  if (!o) return '';
  switch (o.type) {
    case 'string':
      return String(o.value ?? '');
    case 'number':
      return o.unserializableValue ?? String(o.value);
    case 'boolean':
      return String(o.value);
    case 'undefined':
      return 'undefined';
    case 'bigint':
      return o.unserializableValue ?? `${o.value}n`;
    case 'symbol':
      return o.description ?? 'Symbol()';
    case 'function':
      return firstLine(o.description) || 'ƒ ()';
    case 'object':
      if (o.subtype === 'null') return 'null';
      if (o.subtype === 'error') return o.description ?? 'Error';
      if (o.preview) return formatObjectPreview(o.preview);
      return o.description ?? o.className ?? 'Object';
    default:
      return o.description ?? String(o.value ?? '');
  }
}

/** Format console.log arguments, honouring %s %d %i %f %o %O %c substitutions. */
export function formatConsoleArgs(args: any[]): string {
  if (!Array.isArray(args) || args.length === 0) return '';
  const rest = args.slice();
  const out: string[] = [];
  const first = rest[0];
  if (first && first.type === 'string' && /%[sdifoOc%]/.test(String(first.value))) {
    rest.shift();
    out.push(
      String(first.value).replace(/%([sdifoOc%])/g, (match, ch: string) => {
        if (ch === '%') return '%';
        if (ch === 'c') {
          rest.shift();
          return '';
        }
        const arg = rest.shift();
        if (!arg) return match;
        if (ch === 'd' || ch === 'i') {
          const n = arg.type === 'number' ? Number(arg.value) : parseInt(formatRemoteObject(arg), 10);
          return Number.isFinite(n) ? String(Math.trunc(n)) : 'NaN';
        }
        if (ch === 'f') {
          const n = arg.type === 'number' ? Number(arg.value) : parseFloat(formatRemoteObject(arg));
          return String(n);
        }
        return formatRemoteObject(arg);
      })
    );
  }
  for (const a of rest) out.push(formatRemoteObject(a));
  return out.join(' ');
}

export function formatStackTrace(st: any): string | undefined {
  if (!st || !Array.isArray(st.callFrames) || st.callFrames.length === 0) return undefined;
  const lines: string[] = [];
  const fmt = (f: any) =>
    `    at ${f.functionName || '(anonymous)'} (${f.url || '<anonymous>'}:${(f.lineNumber ?? 0) + 1}:${(f.columnNumber ?? 0) + 1})`;
  lines.push(...st.callFrames.slice(0, 30).map(fmt));
  let parent = st.parent;
  let depth = 0;
  while (parent && depth < 4) {
    if (Array.isArray(parent.callFrames) && parent.callFrames.length) {
      lines.push(`    --- ${parent.description || 'async'} ---`);
      lines.push(...parent.callFrames.slice(0, 15).map(fmt));
    }
    parent = parent.parent;
    depth++;
  }
  return lines.join('\n');
}

function consoleApiLevel(type: string): ConsoleLevel {
  switch (type) {
    case 'error':
    case 'assert':
      return 'error';
    case 'warning':
      return 'warning';
    case 'debug':
      return 'verbose';
    default:
      return 'info';
  }
}

function logSource(source: string): ConsoleEntry['source'] {
  switch (source) {
    case 'network':
      return 'network';
    case 'violation':
      return 'violation';
    case 'security':
      return 'security';
    case 'javascript':
      return 'console';
    default:
      return 'browser';
  }
}

function formatRemoteAddress(ip?: string, port?: number): string | undefined {
  if (!ip) return undefined;
  const host = ip.includes(':') && !ip.startsWith('[') ? `[${ip}]` : ip;
  return typeof port === 'number' ? `${host}:${port}` : host;
}

function decodePostDataEntries(entries: any): string | undefined {
  if (!Array.isArray(entries) || entries.length === 0) return undefined;
  try {
    return entries.map(e => (e.bytes ? Buffer.from(e.bytes, 'base64').toString('utf8') : '')).join('');
  } catch {
    return undefined;
  }
}

const TEXTUAL_MIME = /json|text\/|xml|javascript|graphql|x-www-form-urlencoded|csv|yaml|event-stream/i;
const MAX_EAGER_BODY = 10 * 1024 * 1024;

interface Tracked {
  entry: NetworkRequestEntry;
  hop: number;
  startTs: number;
  dataLength: number;
  /** Bytes on the wire so far (from dataReceived); loadingFailed carries no total. */
  encodedLength: number;
  resourceTiming?: any;
  gotRequestExtra: boolean;
  gotResponseExtra: boolean;
  isNavigation: boolean;
}

export interface RecorderOptions {
  /**
   * Allocates page-load ids. Shared across recorders of the same project so
   * ids keep increasing when the protocol session is re-attached.
   */
  allocateLoadId?: () => number;
  /** Load id already in use when this recorder starts (after a re-attach). */
  initialLoadId?: number;
}

export class CdpSessionRecorder {
  private requests = new Map<string, Tracked>();
  private redirectPredecessor = new Map<string, Tracked>();
  private pendingRequestExtra = new Map<string, Record<string, string>>();
  private pendingResponseExtra = new Map<string, { headers: Record<string, string>; statusCode?: number }>();
  /** Main-frame document requests by loaderId (all redirect hops). */
  private navEntries = new Map<string, { entries: NetworkRequestEntry[]; timestamp: number; wallTime: number; url: string }>();
  private startedLoaders = new Set<string>();
  private mainFrameId: string | null = null;
  private loadId = 0;
  private loadStartTs = 0;
  private currentLoad: PageLoadInfo | null = null;
  private consoleSeq = 0;
  private disposed = false;
  /** Makes console ids unique even when a new recorder replaces an old one. */
  private readonly instance = Math.random().toString(36).slice(2, 8);
  private readonly allocateLoadId: () => number;

  constructor(
    private readonly projectId: string,
    private readonly send: CdpSend,
    private readonly sink: RecorderSink,
    options: RecorderOptions = {}
  ) {
    let counter = options.initialLoadId || 0;
    this.loadId = options.initialLoadId || 0;
    this.allocateLoadId = options.allocateLoadId || (() => ++counter);
  }

  private nextConsoleId(): string {
    return `${this.projectId}:${this.instance}:c${++this.consoleSeq}`;
  }

  private startLoad(timestamp: number, wallTime: number, url: string, loaderId?: string): void {
    this.loadId = this.allocateLoadId();
    this.loadStartTs = timestamp;
    if (loaderId) this.startedLoaders.add(loaderId);
    this.currentLoad = {
      projectId: this.projectId,
      loadId: this.loadId,
      url,
      startedAt: Math.round((wallTime || Date.now() / 1000) * 1000)
    };
    this.sink.pageLoad({ ...this.currentLoad });
  }

  public get currentLoadId(): number {
    return this.loadId;
  }

  public async enable(): Promise<void> {
    try {
      await this.send('Network.enable', {
        maxTotalBufferSize: 200 * 1024 * 1024,
        maxResourceBufferSize: 50 * 1024 * 1024,
        maxPostDataSize: 5 * 1024 * 1024
      });
    } catch {
      await this.send('Network.enable').catch(() => undefined);
    }
    await this.send('Page.enable').catch(() => undefined);
    await this.send('Runtime.enable').catch(() => undefined);
    await this.send('Log.enable').catch(() => undefined);
    try {
      const tree = await this.send('Page.getFrameTree');
      this.mainFrameId = tree?.frameTree?.frame?.id ?? null;
    } catch {
      /* ignore */
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.requests.clear();
    this.redirectPredecessor.clear();
    this.pendingRequestExtra.clear();
    this.pendingResponseExtra.clear();
  }

  /** Fetch a response body on demand (used for lazily loaded bodies). */
  public async fetchResponseBody(requestId: string): Promise<{ body: string; base64Encoded: boolean }> {
    return this.send('Network.getResponseBody', { requestId });
  }

  public handle(method: string, params: any): void {
    if (this.disposed || !params) return;
    try {
      switch (method) {
        case 'Network.requestWillBeSent':
          return this.onRequestWillBeSent(params);
        case 'Network.requestWillBeSentExtraInfo':
          return this.onRequestExtraInfo(params);
        case 'Network.requestServedFromCache':
          return this.patch(params.requestId, t => {
            t.entry.fromCache = 'memory';
          });
        case 'Network.responseReceived':
          return this.onResponseReceived(params);
        case 'Network.responseReceivedExtraInfo':
          return this.onResponseExtraInfo(params);
        case 'Network.dataReceived': {
          const t = this.requests.get(params.requestId);
          if (t) {
            t.dataLength += params.dataLength || 0;
            t.encodedLength += params.encodedDataLength || 0;
          }
          return;
        }
        case 'Network.loadingFinished':
          return this.onLoadingFinished(params);
        case 'Network.loadingFailed':
          return this.onLoadingFailed(params);
        case 'Network.webSocketCreated':
          return this.onWebSocketCreated(params);
        case 'Network.webSocketWillSendHandshakeRequest':
          return this.onWebSocketHandshakeRequest(params);
        case 'Network.webSocketHandshakeResponseReceived':
          return this.onWebSocketHandshakeResponse(params);
        case 'Network.webSocketFrameSent':
          return this.onWebSocketFrame(params, 'sent');
        case 'Network.webSocketFrameReceived':
          return this.onWebSocketFrame(params, 'received');
        case 'Network.webSocketFrameError':
          return this.onWebSocketFrameError(params);
        case 'Network.webSocketClosed':
          return this.onWebSocketClosed(params);
        case 'Page.frameNavigated':
          return this.onFrameNavigated(params);
        case 'Page.domContentEventFired':
          return this.onPageTiming('domContentLoadedMs', params.timestamp);
        case 'Page.loadEventFired':
          return this.onPageTiming('loadMs', params.timestamp);
        case 'Runtime.consoleAPICalled':
          return this.onConsoleApi(params);
        case 'Runtime.exceptionThrown':
          return this.onException(params);
        case 'Log.entryAdded':
          return this.onLogEntry(params);
        default:
          return;
      }
    } catch (err) {
      // Never let a malformed event break capture of the following ones.
      console.warn('[Neemo] CDP recorder failed to process', method, err);
    }
  }

  // ---------------------------------------------------------------- network

  private emit(t: Tracked): void {
    this.sink.upsertRequest({ ...t.entry });
  }

  private patch(requestId: string, fn: (t: Tracked) => void): void {
    const t = this.requests.get(requestId);
    if (!t) return;
    fn(t);
    this.emit(t);
  }

  private makeId(requestId: string, hop: number): string {
    return `${this.projectId}:${requestId}:${hop}`;
  }

  private onRequestWillBeSent(p: any): void {
    const existing = this.requests.get(p.requestId);
    let hop = 0;
    let redirectedFrom: string | undefined;

    if (existing && p.redirectResponse) {
      this.applyResponse(existing, p.redirectResponse);
      existing.entry.transferredBytes = p.redirectResponse.encodedDataLength || existing.entry.transferredBytes;
      this.finish(existing, p.timestamp);
      this.redirectPredecessor.set(p.requestId, existing);
      hop = existing.hop + 1;
      redirectedFrom = existing.entry.url;
    } else if (existing) {
      // Same requestId reused without a redirect: treat as a new hop.
      hop = existing.hop + 1;
    }

    // A document request whose id equals its loader id is a navigation.
    // When we know it is the main frame, start the page load right away;
    // otherwise Page.frameNavigated confirms it (frame ids can change when
    // Chromium swaps the renderer during a navigation).
    const isDocumentNav = p.type === 'Document' && p.requestId === p.loaderId;
    const isNavigation = isDocumentNav && (!this.mainFrameId || p.frameId === this.mainFrameId);

    if (isNavigation && !existing && !this.startedLoaders.has(p.loaderId)) {
      this.startLoad(p.timestamp, p.wallTime, p.request?.url || '', p.loaderId);
    }

    const req = p.request || {};
    const url: string = req.url || '';
    const initiator = redirectedFrom ? { text: 'Redirect', url: redirectedFrom } : describeInitiator(p.initiator);
    const id = this.makeId(p.requestId, hop);

    const entry: NetworkRequestEntry = {
      id,
      projectId: this.projectId,
      requestId: p.requestId,
      loadId: this.loadId,
      name: requestDisplayName(url),
      url,
      method: req.method || 'GET',
      status: 0,
      statusText: 'Pending',
      type: mapResourceType(p.type, url),
      resourceType: p.type || 'Other',
      sizeBytes: 0,
      transferredBytes: 0,
      timeMs: 0,
      startTimeOffsetMs: this.loadStartTs ? Math.max(0, Math.round((p.timestamp - this.loadStartTs) * 1000)) : 0,
      timestamp: Math.round((p.wallTime || Date.now() / 1000) * 1000),
      initiator: initiator.text,
      initiatorUrl: initiator.url,
      initiatorStack: (initiator as any).stack,
      referrerPolicy: req.referrerPolicy,
      headers: { ...(req.headers || {}) },
      hasRequestBody: !!(req.hasPostData || req.postData),
      requestBodySize: typeof req.postData === 'string' ? req.postData.length : undefined,
      finished: false
    };

    const tracked: Tracked = {
      entry,
      hop,
      startTs: p.timestamp,
      dataLength: 0,
      encodedLength: 0,
      gotRequestExtra: false,
      gotResponseExtra: false,
      isNavigation
    };

    const pendingExtra = this.pendingRequestExtra.get(p.requestId);
    if (pendingExtra) {
      entry.headers = { ...pendingExtra };
      tracked.gotRequestExtra = true;
      this.pendingRequestExtra.delete(p.requestId);
    }

    this.requests.set(p.requestId, tracked);
    this.emit(tracked);

    if (isDocumentNav) {
      const nav = this.navEntries.get(p.loaderId) || { entries: [] as NetworkRequestEntry[], timestamp: p.timestamp, wallTime: p.wallTime, url: req.url || '' };
      nav.entries.push(entry);
      this.navEntries.set(p.loaderId, nav);
      if (this.navEntries.size > 20) this.navEntries.delete(this.navEntries.keys().next().value as string);
    }

    // Request body — exactly as sent.
    if (typeof req.postData === 'string') {
      this.sink.setDetails(this.projectId, id, { requestBody: req.postData });
    } else {
      const fromEntries = decodePostDataEntries(req.postDataEntries);
      if (fromEntries !== undefined) {
        this.sink.setDetails(this.projectId, id, { requestBody: fromEntries });
        entry.requestBodySize = fromEntries.length;
      } else if (req.hasPostData) {
        this.send('Network.getRequestPostData', { requestId: p.requestId })
          .then(res => {
            if (res && typeof res.postData === 'string') {
              this.sink.setDetails(this.projectId, id, { requestBody: res.postData });
              const t = this.requests.get(p.requestId);
              if (t && t.entry.id === id) {
                t.entry.requestBodySize = res.postData.length;
                this.emit(t);
              }
            }
          })
          .catch(() => undefined);
      }
    }
  }

  private onRequestExtraInfo(p: any): void {
    const t = this.requests.get(p.requestId);
    if (t && !t.gotRequestExtra) {
      t.entry.headers = { ...(p.headers || {}) };
      t.gotRequestExtra = true;
      this.emit(t);
    } else {
      // Arrived before requestWillBeSent (or belongs to the next redirect hop).
      this.pendingRequestExtra.set(p.requestId, { ...(p.headers || {}) });
    }
  }

  private applyResponse(t: Tracked, r: any, cdpType?: string): void {
    const e = t.entry;
    e.status = r.status;
    e.statusText = r.statusText || STATUS_TEXT[r.status] || '';
    e.mimeType = r.mimeType;
    e.protocol = r.protocol;
    e.remoteAddress = formatRemoteAddress(r.remoteIPAddress, r.remotePort);
    if (!t.gotResponseExtra) e.responseHeaders = { ...(r.headers || {}) };
    if (r.fromDiskCache) e.fromCache = 'disk';
    if (r.fromServiceWorker) e.fromCache = 'service-worker';
    if (r.fromPrefetchCache) e.fromCache = 'prefetch';
    if (r.timing) t.resourceTiming = r.timing;
    if (cdpType && (!e.resourceType || e.resourceType === 'Other')) e.resourceType = cdpType;
    e.type = mapResourceType(e.resourceType, e.url, r.mimeType);

    const pending = this.pendingResponseExtra.get(e.requestId || '');
    if (pending) {
      e.responseHeaders = { ...pending.headers };
      t.gotResponseExtra = true;
      this.pendingResponseExtra.delete(e.requestId || '');
    }
  }

  private onResponseReceived(p: any): void {
    const t = this.requests.get(p.requestId);
    if (!t) return;
    this.applyResponse(t, p.response || {}, p.type);
    this.emit(t);
  }

  private onResponseExtraInfo(p: any): void {
    const headers = { ...(p.headers || {}) };
    const code: number | undefined = p.statusCode;
    const current = this.requests.get(p.requestId);
    const predecessor = this.redirectPredecessor.get(p.requestId);

    // Raw headers of a redirect response that arrived after the next hop started.
    if (
      predecessor &&
      !predecessor.gotResponseExtra &&
      typeof code === 'number' &&
      code >= 300 &&
      code < 400 &&
      predecessor.entry.status === code &&
      (!current || current.entry.status === 0)
    ) {
      predecessor.entry.responseHeaders = headers;
      predecessor.gotResponseExtra = true;
      this.emit(predecessor);
      return;
    }

    if (current && current.entry.status !== 0 && !current.gotResponseExtra) {
      current.entry.responseHeaders = headers;
      current.gotResponseExtra = true;
      this.emit(current);
      return;
    }

    this.pendingResponseExtra.set(p.requestId, { headers, statusCode: code });
  }

  private finish(t: Tracked, timestamp: number, encodedDataLength?: number): void {
    const e = t.entry;
    e.finished = true;
    if (typeof encodedDataLength === 'number') e.transferredBytes = encodedDataLength;
    if (t.dataLength > 0) e.sizeBytes = t.dataLength;
    e.timeMs = Math.max(0, Math.round((timestamp - t.startTs) * 100000) / 100);
    e.timing = computeTiming(t.resourceTiming, t.startTs, timestamp);
    this.emit(t);
  }

  private onLoadingFinished(p: any): void {
    const t = this.requests.get(p.requestId);
    if (!t) return;
    this.finish(t, p.timestamp, p.encodedDataLength);
    this.requests.delete(p.requestId);
    this.redirectPredecessor.delete(p.requestId);

    this.fetchBodyEagerly(p.requestId, t.entry);
  }

  /** Reads fetch/XHR/document bodies right away, while Chromium still holds them. */
  private fetchBodyEagerly(requestId: string, e: NetworkRequestEntry, unavailable?: string): void {
    const wantBody =
      e.type === 'fetch' ||
      e.type === 'doc' ||
      (TEXTUAL_MIME.test(e.mimeType || '') && e.type === 'other');
    if (!wantBody || e.status === 204 || e.sizeBytes > MAX_EAGER_BODY || e.method === 'OPTIONS') return;
    const id = e.id;
    this.send('Network.getResponseBody', { requestId })
      .then(res => {
        this.sink.setDetails(this.projectId, id, {
          responseBody: res?.body ?? '',
          responseBase64: !!res?.base64Encoded
        });
      })
      .catch(err => {
        this.sink.setDetails(this.projectId, id, {
          responseBodyError: unavailable || err?.message || 'Response body is not available.'
        });
      });
  }

  private onLoadingFailed(p: any): void {
    const t = this.requests.get(p.requestId);
    if (!t) return;
    const e = t.entry;
    const cors = p.corsErrorStatus?.corsError;

    // The page aborted the request after the response headers arrived — an
    // unsubscribe mid-body (Angular's HttpClient with withFetch() aborts in its
    // teardown; switchMap/takeUntil cancel the previous call). Chromium reports
    // "canceled", but the server answered, so the request did not fail. Chrome
    // DevTools shows the status code for these and only says "(canceled)" when
    // no response arrived; do the same.
    if (p.canceled && e.status > 0 && !cors && !p.blockedReason) {
      e.canceled = true;
      e.errorText = p.errorText;
      if (t.encodedLength > 0) e.transferredBytes = t.encodedLength;
      this.finish(t, p.timestamp);
      this.requests.delete(p.requestId);
      this.redirectPredecessor.delete(p.requestId);
      this.fetchBodyEagerly(p.requestId, e, 'The page canceled this request before its response finished, so Chromium kept no body.');
      return;
    }

    e.failed = true;
    e.canceled = !!p.canceled;
    e.errorText = p.errorText;
    e.blockedReason = p.blockedReason || cors;
    if (p.canceled) e.statusText = '(canceled)';
    else if (cors) e.statusText = 'CORS error';
    else if (p.blockedReason) e.statusText = `(blocked:${p.blockedReason})`;
    else if (!e.status) e.statusText = '(failed)';
    if (p.type && (!e.resourceType || e.resourceType === 'Other')) {
      e.resourceType = p.type;
      e.type = mapResourceType(p.type, e.url, e.mimeType);
    }
    this.finish(t, p.timestamp);
    this.requests.delete(p.requestId);
    this.redirectPredecessor.delete(p.requestId);
  }

  // ------------------------------------------------------------- websockets

  private onWebSocketCreated(p: any): void {
    const url: string = p.url || '';
    const initiator = describeInitiator(p.initiator);
    const id = this.makeId(p.requestId, 0);
    const tracked: Tracked = {
      entry: {
        id,
        projectId: this.projectId,
        requestId: p.requestId,
        loadId: this.loadId,
        name: requestDisplayName(url),
        url,
        method: 'GET',
        status: 0,
        statusText: 'Pending',
        type: 'socket',
        resourceType: 'WebSocket',
        sizeBytes: 0,
        transferredBytes: 0,
        timeMs: 0,
        startTimeOffsetMs: 0,
        timestamp: Date.now(),
        initiator: initiator.text,
        initiatorUrl: initiator.url,
        initiatorStack: initiator.stack,
        frameCount: 0,
        finished: false
      },
      hop: 0,
      startTs: 0,
      dataLength: 0,
      encodedLength: 0,
      gotRequestExtra: false,
      gotResponseExtra: false,
      isNavigation: false
    };
    this.requests.set(p.requestId, tracked);
    this.emit(tracked);
  }

  private onWebSocketHandshakeRequest(p: any): void {
    this.patch(p.requestId, t => {
      t.startTs = p.timestamp;
      t.entry.timestamp = Math.round((p.wallTime || Date.now() / 1000) * 1000);
      t.entry.startTimeOffsetMs = this.loadStartTs ? Math.max(0, Math.round((p.timestamp - this.loadStartTs) * 1000)) : 0;
      t.entry.headers = { ...(p.request?.headers || {}) };
    });
  }

  private onWebSocketHandshakeResponse(p: any): void {
    this.patch(p.requestId, t => {
      const r = p.response || {};
      t.entry.status = r.status;
      t.entry.statusText = r.statusText || STATUS_TEXT[r.status] || '';
      t.entry.responseHeaders = { ...(r.headers || {}) };
      if (r.requestHeaders && Object.keys(r.requestHeaders).length) t.entry.headers = { ...r.requestHeaders };
    });
  }

  private onWebSocketFrame(p: any, direction: 'sent' | 'received'): void {
    const t = this.requests.get(p.requestId);
    if (!t) return;
    const payload: string = p.response?.payloadData ?? '';
    const limit = 8 * 1024;
    t.entry.frameCount = (t.entry.frameCount || 0) + 1;
    t.entry.transferredBytes += payload.length;
    this.sink.appendFrame(this.projectId, t.entry.id, {
      direction,
      opcode: p.response?.opcode ?? 1,
      data: payload.length > limit ? payload.slice(0, limit) : payload,
      truncated: payload.length > limit,
      timestamp: Date.now()
    });
    this.emit(t);
  }

  private onWebSocketFrameError(p: any): void {
    const t = this.requests.get(p.requestId);
    if (!t) return;
    this.sink.appendFrame(this.projectId, t.entry.id, {
      direction: 'received',
      opcode: -1,
      data: p.errorMessage || 'WebSocket frame error',
      timestamp: Date.now()
    });
  }

  private onWebSocketClosed(p: any): void {
    const t = this.requests.get(p.requestId);
    if (!t) return;
    t.entry.finished = true;
    if (t.startTs) t.entry.timeMs = Math.max(0, Math.round((p.timestamp - t.startTs) * 1000));
    this.emit(t);
    this.requests.delete(p.requestId);
  }

  // ------------------------------------------------------------------- page

  private onFrameNavigated(p: any): void {
    const frame = p.frame;
    if (!frame || frame.parentId) return;
    this.mainFrameId = frame.id;
    if (!frame.url || frame.url === 'about:blank') return;

    // Confirm a main-frame navigation we could not attribute at request time.
    const loaderId: string | undefined = frame.loaderId;
    if (loaderId && !this.startedLoaders.has(loaderId)) {
      const nav = this.navEntries.get(loaderId);
      this.startLoad(nav?.timestamp ?? this.loadStartTs, nav?.wallTime ?? Date.now() / 1000, frame.url, loaderId);
      for (const e of nav?.entries || []) {
        e.loadId = this.loadId;
        e.startTimeOffsetMs = nav ? Math.max(0, Math.round((e.timestamp - nav.wallTime * 1000))) : 0;
        this.sink.upsertRequest({ ...e });
      }
    }

    this.sink.addConsole({
      id: this.nextConsoleId(),
      projectId: this.projectId,
      loadId: this.loadId,
      timestamp: Date.now(),
      level: 'info',
      source: 'navigation',
      text: `Navigated to ${frame.url}`,
      url: frame.url
    });
  }

  private onPageTiming(field: 'domContentLoadedMs' | 'loadMs', timestamp: number): void {
    if (!this.currentLoad || !this.loadStartTs || typeof timestamp !== 'number') return;
    this.currentLoad[field] = Math.max(0, Math.round((timestamp - this.loadStartTs) * 1000));
    this.sink.pageLoad({ ...this.currentLoad });
  }

  // ---------------------------------------------------------------- console

  private onConsoleApi(p: any): void {
    const kind: string = p.type || 'log';
    const level = consoleApiLevel(kind);
    let text = formatConsoleArgs(p.args || []);
    // Electron's own renderer warnings are not part of the inspected app.
    const origin: string = p.stackTrace?.callFrames?.[0]?.url || '';
    if (text.startsWith('Electron Security Warning') || /^(electron\/js2c|node:electron)|sandbox_bundle/.test(origin)) return;
    if (kind === 'assert') text = `Assertion failed${text ? `: ${text}` : ': console.assert'}`;
    if (kind === 'clear') text = 'console.clear() was called — Neemo keeps the log.';
    const top = p.stackTrace?.callFrames?.[0];
    this.sink.addConsole({
      id: this.nextConsoleId(),
      projectId: this.projectId,
      loadId: this.loadId,
      timestamp: Math.round(typeof p.timestamp === 'number' ? p.timestamp : Date.now()),
      level,
      kind,
      source: 'console',
      text,
      url: top?.url || undefined,
      lineNumber: top ? top.lineNumber + 1 : undefined,
      columnNumber: top ? top.columnNumber + 1 : undefined,
      stack: level === 'error' || kind === 'trace' ? formatStackTrace(p.stackTrace) : undefined
    });
  }

  private onException(p: any): void {
    const d = p.exceptionDetails || {};
    const ex = d.exception;
    const prefix: string = d.text || 'Uncaught';
    let text = prefix;
    let stack: string | undefined;
    if (ex?.description) {
      const [head, ...rest] = String(ex.description).split('\n');
      text = `${prefix} ${head}`;
      stack = rest.length ? rest.join('\n') : undefined;
    } else if (ex) {
      text = `${prefix} ${formatRemoteObject(ex)}`;
    }
    stack = stack || formatStackTrace(d.stackTrace);
    const top = d.stackTrace?.callFrames?.[0];
    this.sink.addConsole({
      id: this.nextConsoleId(),
      projectId: this.projectId,
      loadId: this.loadId,
      timestamp: Math.round(typeof p.timestamp === 'number' ? p.timestamp : Date.now()),
      level: 'error',
      source: 'exception',
      text,
      url: d.url || top?.url,
      lineNumber: typeof d.lineNumber === 'number' ? d.lineNumber + 1 : top ? top.lineNumber + 1 : undefined,
      columnNumber: typeof d.columnNumber === 'number' ? d.columnNumber + 1 : undefined,
      stack
    });
  }

  private onLogEntry(p: any): void {
    const e = p.entry || {};
    const level: ConsoleLevel = ['verbose', 'info', 'warning', 'error'].includes(e.level) ? e.level : 'info';
    this.sink.addConsole({
      id: this.nextConsoleId(),
      projectId: this.projectId,
      loadId: this.loadId,
      timestamp: Math.round(typeof e.timestamp === 'number' ? e.timestamp : Date.now()),
      level,
      kind: e.source,
      source: logSource(e.source),
      text: e.text || '',
      url: e.url,
      lineNumber: typeof e.lineNumber === 'number' ? e.lineNumber + 1 : undefined,
      stack: formatStackTrace(e.stackTrace)
    });
  }
}
