import net from 'net';
import {
  ProtocolError,
  UiElementNotFoundError,
  ValidationError,
  type MirrorDeviceInfo,
  type MirrorDeviceStateSnapshot
} from '../../../shared/mirror-types';
import type {
  ConsoleEntry,
  ConsoleLevel,
  NetworkEntryDetails,
  NetworkRequestEntry,
  PageLoadInfo,
  ProjectMetadata,
  WebSocketFrame
} from '../../../shared/types';
import { CdpSessionRecorder, formatStackTrace, formatRemoteObject, type RecorderSink } from '../cdp-recorder';
import {
  extractAndroidPackageFromProcessName,
  isPackageDebuggable,
  parseProcessList,
  parseWebViewUnixSockets,
  type InputMethodState
} from '../mirror/adb-parsers';
import { buildRegisteredAndroidAppMap } from './android-package-detector';
import {
  CdpWebSocketClient,
  httpGetJson,
  normalizeLocalWsUrl,
  type CdpClientConnection,
  type CdpJsonTarget
} from './cdp-client';
import { analyzeMatchedStyles, type MatchedStylesAnalysis } from './css-cascade';
import {
  DEFAULT_MAX_INLINE_BASE64_CHARS,
  optimizeScreenshot
} from './screenshot-optimizer';
import {
  capObjectResponse,
  containsRestrictedBrowserStorageAccess,
  redactNetworkDetails,
  redactNetworkEntry,
  truncateClasses
} from './output-limiter';

export const DEFAULT_QUERY_STYLE_PROPERTIES: readonly string[] = [
  'display',
  'position',
  'overflow-x',
  'overflow-y',
  'height',
  'min-height',
  'max-height',
  'flex',
  'background-color'
];

const MAX_BUFFERED_CONSOLE = 3000;
const MAX_BUFFERED_NETWORK = 1500;
const DEFAULT_EVAL_TIMEOUT_MS = 10_000;
const MAX_EVAL_TIMEOUT_MS = 30_000;

/** Reusable inline DOM helper that resolves standard selectors with open Shadow DOM fallback. */
const FIND_ELEMENT_JS = `const findEl = (sel) => {
  const direct = document.querySelector(sel);
  if (direct) return direct;
  const q = [document.documentElement];
  const seen = new Set();
  while (q.length > 0 && seen.size < 2000) {
    const n = q.shift();
    if (!n || seen.has(n)) continue;
    seen.add(n);
    if (n.shadowRoot) {
      const hit = n.shadowRoot.querySelector(sel);
      if (hit) return hit;
      const children = n.shadowRoot.querySelectorAll('*');
      for (let i = 0; i < children.length && q.length < 2000; i++) {
        if (children[i].shadowRoot) q.push(children[i]);
      }
    }
    const hosts = n.querySelectorAll ? n.querySelectorAll('*') : [];
    for (let i = 0; i < hosts.length && q.length < 2000; i++) {
      if (hosts[i].shadowRoot) q.push(hosts[i]);
    }
  }
  return null;
};`;

/** Build a compact JSON-serializable summary object for an inspected DOM element. */
const ELEMENT_SUMMARY_JS = `const buildSummary = (el, r) => {
  const round = n => Math.round(n * 100) / 100;
  const rect = r || (el && el.getBoundingClientRect ? el.getBoundingClientRect() : null);
  return el ? {
    tag: el.tagName ? el.tagName.toLowerCase() : '',
    id: el.id || '',
    classes: Array.from(el.classList || []),
    text: String(el.innerText !== undefined ? el.innerText : (el.textContent || '')).trim().slice(0, 200),
    ...(typeof el.type === 'string' && el.type ? { type: el.type } : {}),
    ...(typeof el.name === 'string' && el.name ? { name: el.name } : {}),
    ...(typeof el.href === 'string' && el.href ? { href: el.href } : {}),
    ...(typeof el.disabled === 'boolean' ? { disabled: el.disabled } : {}),
    ...(rect ? {
      rect: {
        x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height),
        top: round(rect.top), right: round(rect.right), bottom: round(rect.bottom), left: round(rect.left)
      }
    } : {})
  } : null;
};
const describeLabel = (el) => {
  if (!el) return { label: '', secret: false };
  const field = el.matches && el.matches('input, textarea, select') ? el : null;
  const labelEl = field && field.labels && field.labels[0];
  const getAttr = name => (el.getAttribute ? el.getAttribute(name) : '');
  const label = getAttr('aria-label') || (labelEl && labelEl.innerText) || (field ? field.placeholder : el.innerText)
    || getAttr('title') || getAttr('name') || el.id || (el.tagName ? el.tagName.toLowerCase() : '');
  const ac = (getAttr('autocomplete') || '').toLowerCase();
  const secret = el.type === 'password' || ac.indexOf('one-time-code') >= 0 || ac.indexOf('cc-') === 0;
  return { label: String(label || ''), secret: Boolean(secret) };
};`;

export interface WebViewAdbDriver {
  requireReadyDevice(deviceId: string): Promise<MirrorDeviceInfo>;
  getDeviceState(deviceId: string): Promise<MirrorDeviceStateSnapshot>;
  execText(deviceId: string, command: string): Promise<string>;
  forward(deviceId: string, localSpec: string, remoteSpec: string): Promise<void>;
  removeForward(deviceId: string, localSpec: string): Promise<void>;
  getInputMethodState(deviceId: string): Promise<InputMethodState>;
}

export type AgentAction = 'click' | 'type' | 'scroll' | 'navigate' | 'eval' | 'reload';

/** Where to draw the agent cursor (page CSS px) and what its bubble says. */
export interface AgentPointerRequest {
  /** Target point; left out for actions with no element (navigate, eval, reload): the cursor stays put. */
  readonly x?: number;
  readonly y?: number;
  readonly action: AgentAction;
  /** The MCP client's name (clientInfo.name). */
  readonly agent?: string;
  /** Short text for the cursor's bubble, from agentActivityText(). */
  readonly message?: string;
}

/**
 * How long the agent cursor glides to (x, y): a fixed minimum plus ~0.35 ms per CSS px travelled,
 * capped, so short hops are quick. The first appearance (no previous point) doesn't glide.
 */
export function agentGlideMs(last: { readonly x: number; readonly y: number } | undefined, x: number, y: number): number {
  const MIN = 160;
  const MAX = 420;
  if (!last) return MIN;
  return Math.round(Math.min(MAX, MIN + Math.hypot(x - last.x, y - last.y) * 0.35));
}

const clip = (s: string, max: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * The cursor bubble's text: the agent's own `intent` when it sent one, else what it is doing to which
 * element ("Clicking “Sign in”", "Typing “alice” into Email"). Secret fields never show the typed text.
 */
export function agentActivityText(input: {
  readonly action: AgentAction;
  readonly intent?: string;
  /** click/type/scroll: the element's visible name; navigate: the URL or path. */
  readonly label?: string;
  readonly text?: string;
  readonly secret?: boolean;
  readonly direction?: 'up' | 'down' | 'left' | 'right';
}): string {
  const intent = clip(input.intent ?? '', 80);
  if (intent) return intent;
  const label = clip(input.label ?? '', 40);
  if (input.action === 'navigate') return label ? `Opening ${clip(input.label ?? '', 50)}` : 'Opening a page';
  if (input.action === 'eval') return 'Running a script on the page';
  if (input.action === 'reload') return 'Reloading the page';
  if (input.action === 'scroll') {
    const dir = input.direction ?? '';
    if (label && dir) return `Scrolling “${label}” ${dir}`;
    if (label) return `Scrolling “${label}”`;
    return dir ? `Scrolling ${dir}` : 'Scrolling';
  }
  if (input.action === 'click') return label ? `Clicking “${label}”` : 'Clicking';
  const typed = input.secret ? '••••••' : `“${clip(input.text ?? '', 30)}”`;
  return label ? `Typing ${typed} into ${label}` : `Typing ${typed}`;
}

export interface DesktopBrowserTarget {
  readonly projectId: string;
  /** True when backed by a real Chromium WebContents supporting CDP Input.dispatchMouseEvent. */
  readonly supportsNativeInput?: boolean;
  readonly isMinimized?: () => boolean;
  readonly capturePageFast?: (opts?: { readonly format?: 'png' | 'jpeg'; readonly quality?: number }) => Promise<{
    readonly dataBase64: string;
    readonly mimeType: 'image/png' | 'image/jpeg';
    readonly widthPx: number;
    readonly heightPx: number;
  }>;
  sendCommand<T = any>(method: string, params?: Record<string, unknown>): Promise<T>;
  onCdpEvent(listener: (method: string, params: any) => void): () => void;
  ensureDomAndCss?: () => Promise<void>;
  getStyleSheetUrls?: () => ReadonlyMap<string, string>;
  getConsoleLogs(limit?: number): readonly ConsoleEntry[];
  getNetworkRequests(limit?: number): readonly NetworkRequestEntry[];
  getNetworkDetails(requestId: string): Promise<NetworkEntryDetails | null>;
  getUrl(): string;
  /** Show the agent's cursor at (x, y) page CSS px; resolves once it has arrived. */
  pointAt?: (req: AgentPointerRequest) => Promise<void>;
}

export interface WebViewInspectorDeps {
  readonly adb: WebViewAdbDriver;
  readonly desktop?: {
    readonly getTarget: (projectId: string) => Promise<DesktopBrowserTarget>;
  };
  readonly projects?: {
    readonly getProjects: () => readonly ProjectMetadata[];
  };
  readonly allocatePort?: () => Promise<number>;
  readonly fetchJson?: (url: string, timeoutMs?: number) => Promise<unknown>;
  readonly connectCdp?: (wsUrl: string) => Promise<CdpClientConnection>;
}

export interface WebViewTargetInfo {
  readonly targetId: string;
  readonly packageName: string;
  readonly pid?: number;
  readonly socketName: string;
  readonly localPort: number;
  readonly type: string;
  readonly url: string;
  readonly title: string;
  readonly attached: boolean;
  readonly visible: boolean;
  readonly cdpAttached: boolean;
  readonly width?: number;
  readonly height?: number;
}

export interface SkippedWebViewSocket {
  readonly socketName: string;
  readonly pid?: number;
  readonly packageName?: string;
  readonly reason: string;
}

export interface ListWebViewsResult {
  readonly deviceId: string;
  readonly count: number;
  readonly webviews: readonly WebViewTargetInfo[];
  readonly skipped?: readonly SkippedWebViewSocket[];
}

export interface TargetSelectorInput {
  readonly deviceId?: string;
  readonly targetId?: string;
  readonly projectId?: string;
}

interface ActiveForward {
  readonly deviceId: string;
  readonly socketName: string;
  readonly pid?: number;
  readonly packageName: string;
  readonly localPort: number;
  readonly createdAtMs: number;
}

interface DiscoveredTargetEntry {
  readonly info: WebViewTargetInfo;
  readonly wsUrl: string;
  readonly hasWsDebuggerUrl: boolean;
  readonly projectId?: string;
  readonly allowSensitiveData: boolean;
}

interface WebViewSessionBuffer {
  readonly consoleEntries: ConsoleEntry[];
  readonly networkRequests: Map<string, NetworkRequestEntry>;
  readonly networkDetails: Map<string, Omit<NetworkEntryDetails, 'id'>>;
  readonly pageLoads: PageLoadInfo[];
}

interface ActiveWebViewSession {
  readonly key: string;
  readonly deviceId: string;
  readonly targetId: string;
  readonly socketName: string;
  readonly pid?: number;
  readonly packageName: string;
  readonly localPort: number;
  readonly client: CdpClientConnection;
  readonly recorder: CdpSessionRecorder;
  readonly buffer: WebViewSessionBuffer;
  readonly styleSheetUrls: Map<string, string>;
  readonly projectId?: string;
  readonly allowSensitiveData: boolean;
  domEnabled: boolean;
  cssEnabled: boolean;
}

interface DesktopTargetState {
  readonly styleSheetUrls: Map<string, string>;
  domEnabled: boolean;
  cssEnabled: boolean;
  listenerAttached: boolean;
}

interface ResolvedCdpTarget {
  readonly kind: 'webview' | 'desktop';
  readonly deviceId?: string;
  readonly targetId?: string;
  readonly packageName?: string;
  readonly projectId?: string;
  readonly allowSensitiveData: boolean;
  readonly supportsNativeInput?: boolean;
  readonly isMinimized?: () => boolean;
  readonly capturePageFast?: DesktopBrowserTarget['capturePageFast'];
  sendCommand<T = any>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  onEvent(listener: (method: string, params: any) => void): () => void;
  ensureDomAndCss(): Promise<void>;
  pointAt?: (req: AgentPointerRequest) => Promise<void>;
  getStyleSheetUrls(): ReadonlyMap<string, string>;
  getConsoleEntries(limit: number): readonly ConsoleEntry[];
  getNetworkRequests(limit: number): readonly NetworkRequestEntry[];
  getNetworkDetails(requestId: string): Promise<{ entry?: NetworkRequestEntry; details?: NetworkEntryDetails } | null>;
}

/** Finds an ephemeral free TCP port bound to 127.0.0.1. */
export function findFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(err => {
        if (err) reject(err);
        else if (!port) reject(new ProtocolError('Failed to allocate a free local TCP port.'));
        else resolve(port);
      });
    });
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label = 'operation'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProtocolError(`Timed out waiting for ${label} after ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      val => {
        clearTimeout(timer);
        resolve(val);
      },
      err => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function parseTargetDescription(raw: unknown): {
  attached?: boolean;
  visible?: boolean;
  neverAttached?: boolean;
  empty?: boolean;
  width?: number;
  height?: number;
} {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return {
      attached: typeof parsed.attached === 'boolean' ? parsed.attached : undefined,
      visible: typeof parsed.visible === 'boolean' ? parsed.visible : undefined,
      neverAttached: typeof parsed.never_attached === 'boolean' ? parsed.never_attached : undefined,
      empty: typeof parsed.empty === 'boolean' ? parsed.empty : undefined,
      width: typeof parsed.width === 'number' && parsed.width > 0 ? parsed.width : undefined,
      height: typeof parsed.height === 'number' && parsed.height > 0 ? parsed.height : undefined
    };
  } catch {
    return {};
  }
}

function createBufferSink(buffer: WebViewSessionBuffer): RecorderSink {
  return {
    upsertRequest: entry => {
      buffer.networkRequests.set(entry.id, entry);
      while (buffer.networkRequests.size > MAX_BUFFERED_NETWORK) {
        const oldest = buffer.networkRequests.keys().next().value as string | undefined;
        if (!oldest) break;
        buffer.networkRequests.delete(oldest);
        buffer.networkDetails.delete(oldest);
      }
    },
    setDetails: (_projectId, id, patch) => {
      const prev = buffer.networkDetails.get(id) || {};
      buffer.networkDetails.set(id, { ...prev, ...patch });
    },
    appendFrame: (_projectId, id, frame: WebSocketFrame) => {
      const prev = buffer.networkDetails.get(id) || {};
      const frames = prev.frames ? prev.frames.slice(-499) : [];
      frames.push(frame);
      buffer.networkDetails.set(id, { ...prev, frames });
    },
    addConsole: entry => {
      buffer.consoleEntries.push(entry);
      if (buffer.consoleEntries.length > MAX_BUFFERED_CONSOLE) {
        buffer.consoleEntries.splice(0, buffer.consoleEntries.length - MAX_BUFFERED_CONSOLE);
      }
    },
    pageLoad: info => {
      const idx = buffer.pageLoads.findIndex(l => l.loadId === info.loadId);
      if (idx >= 0) buffer.pageLoads[idx] = info;
      else buffer.pageLoads.push(info);
      if (buffer.pageLoads.length > 30) buffer.pageLoads.shift();
    }
  };
}

function formatCdpException(exceptionDetails: any): string {
  const prefix = String(exceptionDetails?.text || 'Uncaught');
  const ex = exceptionDetails?.exception;
  let head = '';
  if (ex?.description) {
    head = String(ex.description);
  } else if (ex) {
    head = formatRemoteObject(ex);
  }
  const msg = head ? `${prefix}: ${head}` : prefix;
  const stack = !ex?.description ? formatStackTrace(exceptionDetails?.stackTrace) : undefined;
  const full = stack ? `${msg}\n${stack}` : msg;
  return full.length > 8000 ? `${full.slice(0, 8000)}... [truncated]` : full;
}

function normalizeElementSummary(el: any): any {
  if (!el || typeof el !== 'object') return el;
  const { classes: rawClasses, ...rest } = el;
  const cls = truncateClasses(Array.isArray(rawClasses) ? rawClasses.map(String) : []);
  return {
    ...rest,
    classes: cls.classes,
    ...(cls.classesTruncated ? { classesTruncated: true, totalClasses: cls.totalClasses } : {})
  };
}

function normalizeQueryElementsResult(raw: any): any[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(el => normalizeElementSummary(el));
}

function isSafeHttpOrLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'file:' || url === 'about:blank';
  } catch {
    return false;
  }
}

/**
 * Manages debuggable Android WebView discovery, ADB forward lifecycle & reuse,
 * persistent per-target CDP sessions with console/network buffering, and unified
 * page inspection across both Android WebViews and Neemo's desktop browser.
 */
export class WebViewInspectorService {
  private readonly forwards = new Map<string, ActiveForward>();
  private readonly sessions = new Map<string, ActiveWebViewSession>();
  private readonly discoveredTargets = new Map<string, DiscoveredTargetEntry[]>();
  private readonly debuggableCache = new Map<string, boolean>();
  private readonly desktopStateByProject = new Map<string, DesktopTargetState>();

  private readonly allocatePort: () => Promise<number>;
  private readonly fetchJson: (url: string, timeoutMs?: number) => Promise<unknown>;
  private readonly connectCdp: (wsUrl: string) => Promise<CdpClientConnection>;

  constructor(private readonly deps: WebViewInspectorDeps) {
    this.allocatePort = deps.allocatePort ?? findFreeLoopbackPort;
    this.fetchJson = deps.fetchJson ?? httpGetJson;
    this.connectCdp = deps.connectCdp ?? (wsUrl => CdpWebSocketClient.connect(wsUrl));
  }

  public getActiveForwardCount(): number {
    return this.forwards.size;
  }

  public getActiveSessionCount(): number {
    return this.sessions.size;
  }

  /**
   * Cleans up all ADB forwards, cached target metadata, and open CDP WebSockets for a device.
   */
  public async cleanupDevice(deviceId: string): Promise<void> {
    this.discoveredTargets.delete(deviceId);
    for (const key of [...this.debuggableCache.keys()]) {
      if (key.startsWith(`${deviceId}\0`)) this.debuggableCache.delete(key);
    }

    for (const [sKey, sess] of this.sessions) {
      if (sess.deviceId === deviceId) {
        this.sessions.delete(sKey);
        sess.recorder.dispose();
        sess.client.close();
      }
    }

    const forwardCleanups: Promise<void>[] = [];
    for (const [fKey, fwd] of this.forwards) {
      if (fwd.deviceId === deviceId) {
        this.forwards.delete(fKey);
        forwardCleanups.push(this.deps.adb.removeForward(deviceId, `tcp:${fwd.localPort}`).catch(() => undefined));
      }
    }
    await Promise.all(forwardCleanups);
  }

  /**
   * Reconciles active forwards against currently connected/ready devices.
   */
  public async syncConnectedDevices(readyDeviceIds: ReadonlySet<string>): Promise<void> {
    const trackedDevices = new Set<string>();
    for (const fwd of this.forwards.values()) trackedDevices.add(fwd.deviceId);
    for (const sess of this.sessions.values()) trackedDevices.add(sess.deviceId);

    for (const deviceId of trackedDevices) {
      if (!readyDeviceIds.has(deviceId)) {
        await this.cleanupDevice(deviceId);
      }
    }
  }

  public async disposeAll(): Promise<void> {
    const devices = new Set<string>();
    for (const fwd of this.forwards.values()) devices.add(fwd.deviceId);
    for (const sess of this.sessions.values()) devices.add(sess.deviceId);
    await Promise.all([...devices].map(id => this.cleanupDevice(id)));
  }

  private async removeForwardEntry(fwdKey: string, fwd: ActiveForward): Promise<void> {
    this.forwards.delete(fwdKey);
    for (const [sKey, sess] of this.sessions) {
      if (
        sess.deviceId === fwd.deviceId &&
        (sess.socketName === fwd.socketName || sess.localPort === fwd.localPort)
      ) {
        this.sessions.delete(sKey);
        sess.recorder.dispose();
        sess.client.close();
      }
    }
    await this.deps.adb.removeForward(fwd.deviceId, `tcp:${fwd.localPort}`).catch(() => undefined);
  }

  private async isPackageAllowed(
    deviceId: string,
    packageName: string,
    pid: number | undefined,
    registeredApps: ReturnType<typeof buildRegisteredAndroidAppMap>
  ): Promise<{ allowed: boolean; projectId?: string; allowSensitiveData: boolean }> {
    const reg = registeredApps.get(packageName.toLowerCase());
    if (reg) {
      return { allowed: true, projectId: reg.projectId, allowSensitiveData: reg.allowSensitiveData };
    }

    const cacheKey = `${deviceId}\0${packageName}\0${pid ?? 0}`;
    let debuggable = this.debuggableCache.get(cacheKey);
    if (debuggable === undefined) {
      const dumpsysOut = await this.deps.adb.execText(deviceId, `dumpsys package ${packageName}`).catch(() => '');
      debuggable = isPackageDebuggable(dumpsysOut);
      this.debuggableCache.set(cacheKey, debuggable);
    }

    return { allowed: debuggable, allowSensitiveData: false };
  }

  private async resolvePidToPackageMap(deviceId: string, pids: readonly number[]): Promise<Map<number, string>> {
    const pidMap = new Map<number, string>();
    const psOut = await this.deps.adb
      .execText(deviceId, 'ps -A -o PID,ARGS 2>/dev/null || ps -A 2>/dev/null || ps 2>/dev/null')
      .catch(() => '');
    const parsedPs = parseProcessList(psOut);
    for (const [pid, name] of parsedPs) {
      const pkg = extractAndroidPackageFromProcessName(name);
      if (pkg) pidMap.set(pid, pkg);
    }

    const missingPids = pids.filter(p => !pidMap.has(p));
    if (missingPids.length > 0) {
      const cmdlineScript = missingPids
        .map(p => `echo "__PID__:${p}"; cat /proc/${p}/cmdline 2>/dev/null; echo ""`)
        .join('; ');
      const cmdOut = await this.deps.adb.execText(deviceId, cmdlineScript).catch(() => '');
      let curPid: number | null = null;
      for (const line of cmdOut.split(/\r?\n/)) {
        if (line.startsWith('__PID__:')) {
          curPid = Number.parseInt(line.slice('__PID__:'.length), 10);
        } else if (curPid && line.trim()) {
          const pkg = extractAndroidPackageFromProcessName(line);
          if (pkg && !pidMap.has(curPid)) pidMap.set(curPid, pkg);
          curPid = null;
        }
      }
    }

    return pidMap;
  }

  /**
   * Discovers debuggable WebView sockets on `deviceId`, forwards allowed apps
   * to local ports (reusing valid forwards across calls), and returns pages from `/json`.
   */
  public async listWebViews(deviceId: string): Promise<ListWebViewsResult> {
    try {
      await this.deps.adb.requireReadyDevice(deviceId);
    } catch (err) {
      await this.cleanupDevice(deviceId);
      throw err;
    }

    const unixOut = await this.deps.adb.execText(deviceId, 'cat /proc/net/unix 2>/dev/null');
    const sockets = parseWebViewUnixSockets(unixOut);
    const liveSocketByName = new Map(sockets.map(s => [s.socketName, s]));

    // Tear down stale forwards for sockets that disappeared or restarted with a new pid
    for (const [fKey, fwd] of [...this.forwards.entries()]) {
      if (fwd.deviceId !== deviceId) continue;
      const live = liveSocketByName.get(fwd.socketName);
      if (!live || (live.pid !== undefined && fwd.pid !== undefined && live.pid !== fwd.pid)) {
        await this.removeForwardEntry(fKey, fwd);
      }
    }

    if (sockets.length === 0) {
      this.discoveredTargets.set(deviceId, []);
      return { deviceId, count: 0, webviews: [] };
    }

    const pids = sockets.map(s => s.pid).filter((p): p is number => typeof p === 'number');
    const pidToPkg = await this.resolvePidToPackageMap(deviceId, pids);
    const projects = this.deps.projects?.getProjects() ?? [];
    const registeredApps = buildRegisteredAndroidAppMap(projects);

    const webviews: WebViewTargetInfo[] = [];
    const discovered: DiscoveredTargetEntry[] = [];
    const skipped: SkippedWebViewSocket[] = [];

    for (const sock of sockets) {
      let packageName = sock.pid !== undefined ? pidToPkg.get(sock.pid) : undefined;
      if (!packageName) {
        const prefix = sock.socketName.replace(/_devtools_remote(?:_\d+)?$/, '');
        if (/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/.test(prefix)) {
          packageName = prefix;
        }
      }

      if (!packageName) {
        skipped.push({
          socketName: sock.socketName,
          ...(sock.pid !== undefined ? { pid: sock.pid } : {}),
          reason: 'Could not map WebView socket to an Android package.'
        });
        continue;
      }

      const access = await this.isPackageAllowed(deviceId, packageName, sock.pid, registeredApps);
      if (!access.allowed) {
        skipped.push({
          socketName: sock.socketName,
          ...(sock.pid !== undefined ? { pid: sock.pid } : {}),
          packageName,
          reason: 'Skipped: package is neither registered in Neemo nor a debug build.'
        });
        continue;
      }

      const fwdKey = `${deviceId}\0${sock.socketName}`;
      let fwd = this.forwards.get(fwdKey);
      let jsonTargets: CdpJsonTarget[] | null = null;

      if (fwd && (sock.pid === undefined || fwd.pid === sock.pid)) {
        try {
          const resp = await this.fetchJson(`http://127.0.0.1:${fwd.localPort}/json`, 1500);
          if (Array.isArray(resp)) {
            jsonTargets = resp as CdpJsonTarget[];
          }
        } catch {
          await this.removeForwardEntry(fwdKey, fwd);
          fwd = undefined;
        }
      }

      if (!fwd) {
        const localPort = await this.allocatePort();
        await this.deps.adb.forward(deviceId, `tcp:${localPort}`, `localabstract:${sock.socketName}`);
        fwd = {
          deviceId,
          socketName: sock.socketName,
          ...(sock.pid !== undefined ? { pid: sock.pid } : {}),
          packageName,
          localPort,
          createdAtMs: Date.now()
        };
        this.forwards.set(fwdKey, fwd);

        try {
          const resp = await this.fetchJson(`http://127.0.0.1:${localPort}/json`, 2000);
          jsonTargets = Array.isArray(resp) ? (resp as CdpJsonTarget[]) : [];
        } catch {
          jsonTargets = [];
        }
      }

      for (const rawTarget of jsonTargets ?? []) {
        if (!rawTarget || typeof rawTarget.id !== 'string') continue;
        const type = rawTarget.type || 'page';
        if (type !== 'page' && type !== 'webview') continue;

        const desc = parseTargetDescription(rawTarget.description);
        const attached = desc.attached ?? (desc.neverAttached !== undefined ? !desc.neverAttached : false);
        const visible = desc.visible ?? true;
        const sess = this.sessions.get(`${deviceId}\0${rawTarget.id}`);
        const cdpAttached = Boolean(sess && sess.client.isOpen());

        const info: WebViewTargetInfo = {
          targetId: rawTarget.id,
          packageName,
          ...(sock.pid !== undefined ? { pid: sock.pid } : {}),
          socketName: sock.socketName,
          localPort: fwd.localPort,
          type,
          url: rawTarget.url || '',
          title: rawTarget.title || '',
          attached,
          visible,
          cdpAttached,
          ...(desc.width ? { width: desc.width } : {}),
          ...(desc.height ? { height: desc.height } : {})
        };

        webviews.push(info);
        discovered.push({
          info,
          wsUrl: normalizeLocalWsUrl(rawTarget.webSocketDebuggerUrl, fwd.localPort, rawTarget.id),
          hasWsDebuggerUrl: Boolean(rawTarget.webSocketDebuggerUrl),
          ...(access.projectId ? { projectId: access.projectId } : {}),
          allowSensitiveData: access.allowSensitiveData
        });
      }
    }

    this.discoveredTargets.set(deviceId, discovered);
    return {
      deviceId,
      count: webviews.length,
      webviews,
      ...(skipped.length > 0 ? { skipped } : {})
    };
  }

  private async ensureWebViewSession(deviceId: string, entry: DiscoveredTargetEntry): Promise<ActiveWebViewSession> {
    const sKey = `${deviceId}\0${entry.info.targetId}`;
    const existing = this.sessions.get(sKey);
    if (existing && existing.client.isOpen() && existing.localPort === entry.info.localPort) {
      return existing;
    }
    if (existing) {
      this.sessions.delete(sKey);
      existing.recorder.dispose();
      existing.client.close();
    }

    if (!entry.hasWsDebuggerUrl) {
      throw new ProtocolError(
        `WebView target "${entry.info.targetId}" (${entry.info.packageName}) has no webSocketDebuggerUrl. ` +
          'Another DevTools client (such as chrome://inspect) may already be attached to it.'
      );
    }

    const client = await this.connectCdp(entry.wsUrl);
    const buffer: WebViewSessionBuffer = {
      consoleEntries: [],
      networkRequests: new Map(),
      networkDetails: new Map(),
      pageLoads: []
    };
    const styleSheetUrls = new Map<string, string>();
    const sink = createBufferSink(buffer);
    const targetProjectTag = entry.projectId || `webview:${entry.info.packageName}`;
    const recorder = new CdpSessionRecorder(targetProjectTag, (m, p) => client.send(m, p), sink);

    const session: ActiveWebViewSession = {
      key: sKey,
      deviceId,
      targetId: entry.info.targetId,
      socketName: entry.info.socketName,
      ...(entry.info.pid !== undefined ? { pid: entry.info.pid } : {}),
      packageName: entry.info.packageName,
      localPort: entry.info.localPort,
      client,
      recorder,
      buffer,
      styleSheetUrls,
      ...(entry.projectId ? { projectId: entry.projectId } : {}),
      allowSensitiveData: entry.allowSensitiveData,
      domEnabled: false,
      cssEnabled: false
    };

    client.onEvent((method, params) => {
      recorder.handle(method, params);
      if (method === 'CSS.styleSheetAdded' && params?.header?.styleSheetId) {
        const h = params.header;
        const label = h.sourceURL || h.title || (h.isInline ? '<inline>' : h.origin === 'user-agent' ? '<user-agent>' : '');
        styleSheetUrls.set(String(h.styleSheetId), String(label));
      } else if (method === 'CSS.styleSheetRemoved' && params?.styleSheetId) {
        styleSheetUrls.delete(String(params.styleSheetId));
      } else if (method === 'DOM.documentUpdated') {
        styleSheetUrls.clear();
      }
    });

    client.onClose(() => {
      if (this.sessions.get(sKey) === session) {
        this.sessions.delete(sKey);
        recorder.dispose();
      }
    });

    this.sessions.set(sKey, session);
    await recorder.enable();
    // Allow Chromium to deliver initial Runtime/Log replay events buffered before enable()
    await new Promise(r => setTimeout(r, 35));
    return session;
  }

  private pickDefaultTargetForForeground(
    deviceId: string,
    foregroundPackage: string,
    candidates: readonly DiscoveredTargetEntry[]
  ): DiscoveredTargetEntry {
    if (candidates.length === 0) {
      throw new ValidationError(`No debuggable WebViews found on device "${deviceId}".`);
    }

    const fgKnown = foregroundPackage && foregroundPackage !== 'unknown';
    const matching = fgKnown
      ? candidates.filter(c => c.info.packageName.toLowerCase() === foregroundPackage.toLowerCase())
      : candidates;

    if (fgKnown && matching.length === 0) {
      const availablePkgs = [...new Set(candidates.map(c => c.info.packageName))].join(', ');
      throw new ValidationError(
        `No debuggable WebView found for foreground app "${foregroundPackage}" on device "${deviceId}". ` +
          `Available WebView packages: ${availablePkgs}. Pass targetId explicitly to inspect a background WebView.`
      );
    }

    const pool = matching;
    const score = (c: DiscoveredTargetEntry): number => {
      let s = 0;
      if (c.info.visible) s += 8;
      if (c.info.attached) s += 4;
      if (c.info.url && c.info.url !== 'about:blank') s += 2;
      if (c.hasWsDebuggerUrl) s += 1;
      return s;
    };

    const sorted = [...pool].sort((a, b) => score(b) - score(a));
    if (!fgKnown && sorted.length > 1 && !sorted[0]!.info.visible) {
      throw new ValidationError(
        `Foreground package on "${deviceId}" could not be determined and multiple WebViews exist. Pass targetId explicitly.`
      );
    }
    return sorted[0]!;
  }

  private async resolveTarget(selector: TargetSelectorInput): Promise<ResolvedCdpTarget> {
    const hasDevice = Boolean(selector.deviceId?.trim());
    const hasProject = Boolean(selector.projectId?.trim());
    if (hasDevice === hasProject) {
      throw new ValidationError('Provide either deviceId or projectId (and not both).');
    }

    if (hasProject) {
      if (selector.targetId) {
        throw new ValidationError('targetId cannot be combined with projectId.');
      }
      if (!this.deps.desktop) {
        throw new ProtocolError('Desktop browser target provider is not configured.');
      }
      const projectId = selector.projectId!.trim();
      const target = await this.deps.desktop.getTarget(projectId);
      const project = this.deps.projects?.getProjects().find(p => p.id === projectId);
      const allowSensitiveData = Boolean(project?.mcpAllowSensitiveData);

      let state = this.desktopStateByProject.get(projectId);
      if (!state && !target.ensureDomAndCss) {
        state = { styleSheetUrls: new Map(), domEnabled: false, cssEnabled: false, listenerAttached: false };
        this.desktopStateByProject.set(projectId, state);
      }
      if (state && !state.listenerAttached) {
        state.listenerAttached = true;
        target.onCdpEvent((method, params) => {
          if (method === 'CSS.styleSheetAdded' && params?.header?.styleSheetId) {
            const h = params.header;
            const label = h.sourceURL || h.title || (h.isInline ? '<inline>' : h.origin === 'user-agent' ? '<user-agent>' : '');
            state!.styleSheetUrls.set(String(h.styleSheetId), String(label));
          } else if (method === 'CSS.styleSheetRemoved' && params?.styleSheetId) {
            state!.styleSheetUrls.delete(String(params.styleSheetId));
          } else if (method === 'DOM.documentUpdated') {
            state!.styleSheetUrls.clear();
          }
        });
      }

      return {
        kind: 'desktop',
        projectId,
        allowSensitiveData,
        supportsNativeInput: target.supportsNativeInput,
        isMinimized: target.isMinimized,
        capturePageFast: target.capturePageFast,
        pointAt: target.pointAt,
        // Electron's debugger.sendCommand never times out (a page paused at a breakpoint or showing alert() hangs it forever).
        sendCommand: (m, p, t) => withTimeout(target.sendCommand(m, p), t ?? 15_000, `CDP ${m} (the page may be paused in DevTools or showing a dialog)`),
        onEvent: l => target.onCdpEvent(l),
        ensureDomAndCss: async () => {
          if (target.ensureDomAndCss) {
            await target.ensureDomAndCss();
            return;
          }
          if (!state!.domEnabled) {
            await target.sendCommand('DOM.enable').catch(() => undefined);
            state!.domEnabled = true;
          }
          if (!state!.cssEnabled) {
            await target.sendCommand('CSS.enable').catch(() => undefined);
            state!.cssEnabled = true;
          }
        },
        getStyleSheetUrls: () => target.getStyleSheetUrls?.() ?? state?.styleSheetUrls ?? new Map<string, string>(),
        getConsoleEntries: limit => target.getConsoleLogs(limit),
        getNetworkRequests: limit => target.getNetworkRequests(limit),
        getNetworkDetails: async reqId => {
          const entry = target.getNetworkRequests(1500).find(r => r.id === reqId || r.requestId === reqId);
          const details = await target.getNetworkDetails(entry?.id ?? reqId);
          return entry || details ? { ...(entry ? { entry } : {}), ...(details ? { details } : {}) } : null;
        }
      };
    }

    const deviceId = selector.deviceId!.trim();
    let candidates = this.discoveredTargets.get(deviceId);
    if (selector.targetId) {
      let matched = candidates?.find(c => c.info.targetId === selector.targetId);
      if (!matched) {
        await this.listWebViews(deviceId);
        candidates = this.discoveredTargets.get(deviceId) ?? [];
        matched = candidates.find(c => c.info.targetId === selector.targetId);
      }
      if (!matched) {
        const ids = candidates?.map(c => c.info.targetId).join(', ') || 'none';
        throw new ValidationError(`WebView target "${selector.targetId}" not found on device "${deviceId}". Available: ${ids}`);
      }
      const sess = await this.ensureWebViewSession(deviceId, matched);
      return this.wrapWebViewSession(sess);
    }

    // No targetId -> pick visible page of foreground app
    const [devState] = await Promise.all([
      this.deps.adb.getDeviceState(deviceId).catch(() => ({ foregroundPackage: 'unknown' } as MirrorDeviceStateSnapshot)),
      this.listWebViews(deviceId)
    ]);
    candidates = this.discoveredTargets.get(deviceId) ?? [];
    const picked = this.pickDefaultTargetForForeground(deviceId, devState.foregroundPackage, candidates);
    const sess = await this.ensureWebViewSession(deviceId, picked);
    return this.wrapWebViewSession(sess);
  }

  private isSensitiveAllowedForSession(sess: ActiveWebViewSession): boolean {
    const projects = this.deps.projects?.getProjects() ?? [];
    if (sess.projectId) {
      const p = projects.find(x => x.id === sess.projectId);
      if (p) return Boolean(p.mcpAllowSensitiveData);
    }
    const reg = buildRegisteredAndroidAppMap(projects).get(sess.packageName.toLowerCase());
    return reg ? reg.allowSensitiveData : sess.allowSensitiveData;
  }

  private wrapWebViewSession(sess: ActiveWebViewSession): ResolvedCdpTarget {
    return {
      kind: 'webview',
      deviceId: sess.deviceId,
      targetId: sess.targetId,
      packageName: sess.packageName,
      ...(sess.projectId ? { projectId: sess.projectId } : {}),
      allowSensitiveData: this.isSensitiveAllowedForSession(sess),
      sendCommand: (m, p, t) => sess.client.send(m, p, t),
      onEvent: l => sess.client.onEvent(l),
      ensureDomAndCss: async () => {
        if (!sess.domEnabled) {
          await sess.client.send('DOM.enable').catch(() => undefined);
          sess.domEnabled = true;
        }
        if (!sess.cssEnabled) {
          await sess.client.send('CSS.enable').catch(() => undefined);
          sess.cssEnabled = true;
        }
      },
      getStyleSheetUrls: () => sess.styleSheetUrls,
      getConsoleEntries: limit => sess.buffer.consoleEntries.slice(-limit),
      getNetworkRequests: limit => [...sess.buffer.networkRequests.values()].slice(-limit),
      getNetworkDetails: async reqId => {
        const entries = [...sess.buffer.networkRequests.values()];
        const entry = entries.find(r => r.id === reqId || r.requestId === reqId);
        if (!entry) return null;
        const stored = sess.buffer.networkDetails.get(entry.id) || {};
        if (stored.responseBody === undefined && !stored.responseBodyError && entry.finished && !entry.failed && entry.requestId) {
          try {
            const res = await sess.recorder.fetchResponseBody(entry.requestId);
            const patch = { responseBody: res?.body ?? '', responseBase64: !!res?.base64Encoded };
            sess.buffer.networkDetails.set(entry.id, { ...stored, ...patch });
            return { entry, details: { id: entry.id, ...stored, ...patch } };
          } catch {
            /* ignore body eviction */
          }
        }
        return { entry, details: { id: entry.id, ...stored } };
      }
    };
  }

  /**
   * Resolves package/project context for policy checks before mutating tools (`webview_eval`, `webview_navigate`).
   */
  public async peekTargetPolicyContext(
    selector: TargetSelectorInput
  ): Promise<{ readonly packageName?: string; readonly projectId?: string; readonly foregroundPackage: string }> {
    if (selector.projectId) {
      return { projectId: selector.projectId, foregroundPackage: '' };
    }
    if (!selector.deviceId) {
      return { foregroundPackage: '' };
    }
    const state = await this.deps.adb.getDeviceState(selector.deviceId).catch(() => null);
    const fg = state?.foregroundPackage ?? '';
    const cached = this.discoveredTargets.get(selector.deviceId);
    const targetMatch = selector.targetId ? cached?.find(c => c.info.targetId === selector.targetId) : undefined;
    const pkg = targetMatch?.info.packageName || (fg && fg !== 'unknown' ? fg : undefined);
    const registered = pkg ? buildRegisteredAndroidAppMap(this.deps.projects?.getProjects() ?? []).get(pkg.toLowerCase()) : undefined;
    return {
      ...(pkg ? { packageName: pkg } : {}),
      ...(targetMatch?.projectId || registered?.projectId ? { projectId: targetMatch?.projectId || registered?.projectId } : {}),
      foregroundPackage: fg
    };
  }

  // ------------------------------------------------------------------ Page Inspection Tools

  public async eval(
    args: TargetSelectorInput & {
      readonly expression: string;
      readonly awaitPromise?: boolean;
      readonly timeoutMs?: number;
      readonly agentName?: string;
      readonly intent?: string;
    }
  ): Promise<Record<string, unknown>> {
    const target = await this.resolveTarget(args);
    const expression = args.expression;
    if (!target.allowSensitiveData) {
      const restricted = containsRestrictedBrowserStorageAccess(expression);
      if (restricted) {
        throw new ValidationError(
          `Access to ${restricted} is blocked by Neemo safety policy. Enable "Allow sensitive browser data in MCP" (mcpAllowSensitiveData) in Project Settings to allow it.`
        );
      }
    }

    await this.announceAgent(target, 'eval', { agentName: args.agentName, intent: args.intent });
    const awaitPromise = Boolean(args.awaitPromise);
    const rawTimeout = typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_EVAL_TIMEOUT_MS;
    const timeoutMs = Math.min(MAX_EVAL_TIMEOUT_MS, Math.max(100, Math.round(rawTimeout)));

    let timer: ReturnType<typeof setTimeout> | null = null;
    const evalPromise = target.sendCommand(
      'Runtime.evaluate',
      {
        expression,
        returnByValue: true,
        awaitPromise,
        userGesture: true,
        generatePreview: false
      },
      timeoutMs + 5000
    );
    evalPromise.catch(() => undefined);

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(async () => {
        try {
          await withTimeout(target.sendCommand('Runtime.terminateExecution', undefined, 2000), 2000, 'Runtime.terminateExecution');
          await withTimeout(evalPromise.catch(() => undefined), 400, 'terminated eval').catch(() => undefined);
          reject(
            new ProtocolError(`Evaluation timed out after ${timeoutMs}ms and was terminated via Runtime.terminateExecution.`, {
              timedOut: true,
              terminated: true,
              timeoutMs
            })
          );
        } catch (termErr) {
          const msg = termErr instanceof Error ? termErr.message : String(termErr);
          reject(
            new ProtocolError(
              `Evaluation timed out after ${timeoutMs}ms and Runtime.terminateExecution failed (${msg}). The page may still be unresponsive.`,
              { timedOut: true, terminated: false, timeoutMs }
            )
          );
        }
      }, timeoutMs);
    });

    let res: any;
    try {
      res = await Promise.race([evalPromise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (res?.exceptionDetails) {
      throw new ProtocolError(formatCdpException(res.exceptionDetails), {
        exceptionDetails: res.exceptionDetails
      });
    }

    const remote = res?.result;
    if (!remote || remote.type === 'undefined') {
      return { value: null, type: 'undefined' };
    }
    if ('value' in remote) {
      return capObjectResponse({ value: remote.value, type: remote.type });
    }
    if (remote.unserializableValue !== undefined) {
      return capObjectResponse({ value: remote.unserializableValue, type: remote.type, unserializable: true });
    }
    if (remote.subtype === 'promise' && !awaitPromise) {
      return {
        value: null,
        type: remote.type,
        subtype: 'promise',
        note: 'Expression returned a Promise; pass awaitPromise: true to await its resolved value.'
      };
    }
    return capObjectResponse({
      value: remote.description ?? null,
      type: remote.type,
      ...(remote.subtype ? { subtype: remote.subtype } : {}),
      nonJsonSerializable: true
    });
  }

  public async query(
    args: TargetSelectorInput & { readonly selector: string; readonly properties?: readonly string[]; readonly limit?: number }
  ): Promise<Record<string, unknown>> {
    const target = await this.resolveTarget(args);
    const props = args.properties?.length ? [...args.properties] : [...DEFAULT_QUERY_STYLE_PROPERTIES];
    const limit = Math.min(100, Math.max(1, Math.round(args.limit ?? 20)));

    const script = `((sel, propNames, lim) => {
      let list;
      try {
        list = document.querySelectorAll(sel);
      } catch (err) {
        return { selectorError: String(err && err.message ? err.message : err) };
      }
      const round = n => Math.round(n * 100) / 100;
      const matches = [];
      const count = Math.min(list.length, lim);
      for (let i = 0; i < count; i++) {
        const el = list[i];
        const r = el.getBoundingClientRect();
        const cs = window.getComputedStyle(el);
        const styles = {};
        for (const p of propNames) styles[p] = cs.getPropertyValue(p);
        matches.push({
          tag: el.tagName ? el.tagName.toLowerCase() : '',
          id: el.id || '',
          classes: Array.from(el.classList || []),
          rect: {
            x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height),
            top: round(r.top), right: round(r.right), bottom: round(r.bottom), left: round(r.left)
          },
          scrollTop: round(el.scrollTop),
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          scrollLeft: round(el.scrollLeft),
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          styles
        });
      }
      return { totalMatches: list.length, matches };
    })(${JSON.stringify(args.selector)}, ${JSON.stringify(props)}, ${JSON.stringify(limit)})`;

    const res = await target.sendCommand('Runtime.evaluate', { expression: script, returnByValue: true });
    if (res?.exceptionDetails) throw new ProtocolError(formatCdpException(res.exceptionDetails));
    const val = res?.result?.value;
    if (val?.selectorError) throw new ValidationError(`Invalid CSS selector "${args.selector}": ${val.selectorError}`);

    const matches = normalizeQueryElementsResult(val?.matches);
    const totalMatches = typeof val?.totalMatches === 'number' ? val.totalMatches : matches.length;
    return capObjectResponse({
      selector: args.selector,
      totalMatches,
      count: matches.length,
      ...(totalMatches > matches.length ? { truncated: true, truncationNote: `Showing ${matches.length} of ${totalMatches} matches.` } : {}),
      matches
    });
  }

  public async ancestors(
    args: TargetSelectorInput & { readonly selector: string; readonly properties?: readonly string[] }
  ): Promise<Record<string, unknown>> {
    const target = await this.resolveTarget(args);
    const props = args.properties?.length ? [...args.properties] : [...DEFAULT_QUERY_STYLE_PROPERTIES];

    const script = `((sel, propNames) => {
      let el;
      try {
        el = document.querySelector(sel);
      } catch (err) {
        return { selectorError: String(err && err.message ? err.message : err) };
      }
      if (!el) return { found: false, elements: [] };
      const round = n => Math.round(n * 100) / 100;
      const elements = [];
      let cur = el;
      let depth = 0;
      while (cur && depth < 128) {
        const r = cur.getBoundingClientRect();
        const cs = window.getComputedStyle(cur);
        const styles = {};
        for (const p of propNames) styles[p] = cs.getPropertyValue(p);
        const oy = cs.getPropertyValue('overflow-y');
        const ox = cs.getPropertyValue('overflow-x');
        const scrollsY = cur.scrollHeight > cur.clientHeight + 1 && (oy === 'auto' || oy === 'scroll' || oy === 'overlay' || cur === document.documentElement);
        const scrollsX = cur.scrollWidth > cur.clientWidth + 1 && (ox === 'auto' || ox === 'scroll' || ox === 'overlay' || cur === document.documentElement);
        elements.push({
          depth,
          tag: cur.tagName ? cur.tagName.toLowerCase() : '',
          id: cur.id || '',
          classes: Array.from(cur.classList || []),
          rect: {
            x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height),
            top: round(r.top), right: round(r.right), bottom: round(r.bottom), left: round(r.left)
          },
          scrollTop: round(cur.scrollTop),
          scrollHeight: cur.scrollHeight,
          clientHeight: cur.clientHeight,
          scrollLeft: round(cur.scrollLeft),
          scrollWidth: cur.scrollWidth,
          clientWidth: cur.clientWidth,
          canScroll: scrollsY || scrollsX,
          styles
        });
        if (cur === document.documentElement) break;
        const root = cur.getRootNode ? cur.getRootNode() : null;
        cur = cur.parentElement || (root && root.host ? root.host : null);
        depth++;
      }
      return { found: true, elements };
    })(${JSON.stringify(args.selector)}, ${JSON.stringify(props)})`;

    const res = await target.sendCommand('Runtime.evaluate', { expression: script, returnByValue: true });
    if (res?.exceptionDetails) throw new ProtocolError(formatCdpException(res.exceptionDetails));
    const val = res?.result?.value;
    if (val?.selectorError) throw new ValidationError(`Invalid CSS selector "${args.selector}": ${val.selectorError}`);

    const elements = normalizeQueryElementsResult(val?.elements);
    return capObjectResponse({
      selector: args.selector,
      found: Boolean(val?.found),
      count: elements.length,
      elements
    });
  }

  public async matchedStyles(
    args: TargetSelectorInput & { readonly selector: string; readonly property?: string }
  ): Promise<Record<string, unknown>> {
    const target = await this.resolveTarget(args);
    await target.ensureDomAndCss();

    const doc = await target.sendCommand('DOM.getDocument', { depth: 0 });
    const rootNodeId = doc?.root?.nodeId;
    if (!rootNodeId) {
      throw new ProtocolError('Failed to obtain DOM root document.');
    }

    let nodeId = 0;
    try {
      const q = await target.sendCommand('DOM.querySelector', { nodeId: rootNodeId, selector: args.selector });
      nodeId = q?.nodeId ?? 0;
    } catch {
      nodeId = 0;
    }

    if (!nodeId) {
      // Fallback via Runtime.evaluate -> DOM.requestNode (handles edge selectors or dynamic nodes)
      const evalRes = await target
        .sendCommand('Runtime.evaluate', {
          expression: `document.querySelector(${JSON.stringify(args.selector)})`,
          returnByValue: false
        })
        .catch(() => null);
      if (evalRes?.result?.objectId) {
        const req = await target.sendCommand('DOM.requestNode', { objectId: evalRes.result.objectId }).catch(() => null);
        nodeId = req?.nodeId ?? 0;
      }
    }

    if (!nodeId) {
      return {
        selector: args.selector,
        found: false,
        rules: [],
        winners: {}
      };
    }

    const [matched, computed] = await Promise.all([
      target.sendCommand('CSS.getMatchedStylesForNode', { nodeId }),
      args.property
        ? target.sendCommand('CSS.getComputedStyleForNode', { nodeId }).catch(() => null)
        : Promise.resolve(null)
    ]);

    const analysis: MatchedStylesAnalysis = analyzeMatchedStyles(matched || {}, {
      ...(args.property ? { property: args.property } : {}),
      styleSheetUrls: target.getStyleSheetUrls(),
      ...(computed?.computedStyle ? { computedStyles: computed.computedStyle } : {})
    });

    return capObjectResponse({
      selector: args.selector,
      found: true,
      ...(args.property ? { property: args.property } : {}),
      ...analysis
    });
  }

  public async focusState(args: TargetSelectorInput): Promise<Record<string, unknown>> {
    const target = await this.resolveTarget(args);

    const script = `(() => {
      const round = n => Math.round(n * 100) / 100;
      const describe = el => {
        if (!el) return null;
        const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        return {
          tag: el.tagName ? el.tagName.toLowerCase() : '',
          id: el.id || '',
          classes: Array.from(el.classList || []),
          ...(typeof el.type === 'string' && el.type ? { type: el.type } : {}),
          ...(typeof el.name === 'string' && el.name ? { name: el.name } : {}),
          isContentEditable: Boolean(el.isContentEditable),
          rect: r ? {
            x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height),
            top: round(r.top), right: round(r.right), bottom: round(r.bottom), left: round(r.left)
          } : null
        };
      };
      const active = document.activeElement;
      let deep = active;
      while (deep && deep.shadowRoot && deep.shadowRoot.activeElement) {
        deep = deep.shadowRoot.activeElement;
      }
      const vv = window.visualViewport;
      const innerWidth = window.innerWidth;
      const innerHeight = window.innerHeight;
      const vvInfo = vv ? {
        width: round(vv.width),
        height: round(vv.height),
        offsetTop: round(vv.offsetTop),
        offsetLeft: round(vv.offsetLeft),
        pageTop: round(vv.pageTop),
        pageLeft: round(vv.pageLeft),
        scale: round(vv.scale)
      } : null;
      return {
        hasFocus: document.hasFocus(),
        activeElement: describe(active),
        ...(deep && deep !== active ? { deepActiveElement: describe(deep) } : {}),
        viewport: {
          innerWidth,
          innerHeight,
          visualViewport: vvInfo,
          keyboardInsetPx: vv ? Math.max(0, Math.round(innerHeight - vv.height)) : 0
        }
      };
    })()`;

    const evalPromise = target.sendCommand('Runtime.evaluate', { expression: script, returnByValue: true });
    const imePromise: Promise<Record<string, unknown>> =
      target.kind === 'webview' && target.deviceId
        ? this.deps.adb
            .getInputMethodState(target.deviceId)
            .then(ime => ({ ...ime, source: 'dumpsys_input_method' }))
            .catch(() => ({ shown: null, source: 'dumpsys_input_method' }))
        : Promise.resolve({ shown: false, available: false, source: 'desktop_browser' });

    const [evalRes, softKeyboard] = await Promise.all([evalPromise, imePromise]);
    if (evalRes?.exceptionDetails) throw new ProtocolError(formatCdpException(evalRes.exceptionDetails));

    const val = evalRes?.result?.value || {};
    const normalizeFocusEl = (el: any) => {
      if (!el) return null;
      const cls = truncateClasses(Array.isArray(el.classes) ? el.classes.map(String) : []);
      return {
        ...el,
        classes: cls.classes,
        ...(cls.classesTruncated ? { classesTruncated: true, totalClasses: cls.totalClasses } : {})
      };
    };

    return capObjectResponse({
      hasFocus: Boolean(val.hasFocus),
      activeElement: normalizeFocusEl(val.activeElement),
      ...(val.deepActiveElement ? { deepActiveElement: normalizeFocusEl(val.deepActiveElement) } : {}),
      viewport: val.viewport,
      softKeyboard
    });
  }

  public async navigate(
    args: TargetSelectorInput & { readonly url?: string; readonly path?: string; readonly agentName?: string; readonly intent?: string }
  ): Promise<Record<string, unknown>> {
    const hasUrl = typeof args.url === 'string' && args.url.trim().length > 0;
    const hasPath = typeof args.path === 'string' && args.path.trim().length > 0;
    if (hasUrl === hasPath) {
      throw new ValidationError('Provide either "url" (full load) or "path" (in-app SPA navigation), and not both.');
    }

    const target = await this.resolveTarget(args);

    if (hasPath) {
      const routePath = args.path!.trim();
      if (/^javascript:/i.test(routePath)) {
        throw new ValidationError('javascript: URLs are not allowed in webview_navigate.');
      }
      await this.announceAgent(target, 'navigate', { agentName: args.agentName, intent: args.intent, label: routePath });

      const spaScript = `(async (targetPath) => {
        const previousUrl = location.href;
        if (typeof window.__NEEMO_NAVIGATE__ === 'function') {
          await window.__NEEMO_NAVIGATE__(targetPath);
          return {
            mode: 'app_hook',
            previousUrl,
            url: location.href,
            path: location.pathname + location.search + location.hash
          };
        }
        const resolved = new URL(targetPath, location.href);
        if (resolved.origin !== location.origin) {
          return { crossOriginError: resolved.href };
        }
        const prevHash = location.hash;
        const nextRel = resolved.pathname + resolved.search + resolved.hash;
        history.pushState(history.state ?? {}, '', nextRel);
        try {
          window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        } catch {
          window.dispatchEvent(new Event('popstate'));
        }
        if (resolved.hash !== prevHash) {
          window.dispatchEvent(new Event('hashchange'));
        }
        return {
          mode: 'history_pushState',
          previousUrl,
          url: location.href,
          path: location.pathname + location.search + location.hash
        };
      })(${JSON.stringify(routePath)})`;

      const res = await target.sendCommand('Runtime.evaluate', {
        expression: spaScript,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true
      });
      if (res?.exceptionDetails) throw new ProtocolError(formatCdpException(res.exceptionDetails));
      const val = res?.result?.value;
      if (val?.crossOriginError) {
        throw new ValidationError(
          `Path "${routePath}" resolved to cross-origin URL "${val.crossOriginError}". Pass "url" instead of "path" for cross-origin loads.`
        );
      }
      return capObjectResponse(val || { mode: 'history_pushState', path: routePath });
    }

    const url = args.url!.trim();
    if (!isSafeHttpOrLocalUrl(url)) {
      throw new ValidationError(`Unsupported URL "${url}". Provide an http://, https://, file://, or about:blank URL.`);
    }
    await this.announceAgent(target, 'navigate', { agentName: args.agentName, intent: args.intent, label: url });

    await target.sendCommand('Page.enable').catch(() => undefined);

    let off: () => void = () => {};
    let loadTimer: ReturnType<typeof setTimeout> | null = null;
    const loadDone = new Promise<boolean>(resolve => {
      loadTimer = setTimeout(() => {
        off();
        resolve(false);
      }, 15_000);
      off = target.onEvent(method => {
        if (method === 'Page.loadEventFired') {
          if (loadTimer) clearTimeout(loadTimer);
          off();
          resolve(true);
        }
      });
    });

    const navRes = await target.sendCommand('Page.navigate', { url });
    if (navRes?.errorText) {
      if (loadTimer) clearTimeout(loadTimer);
      off();
      throw new ProtocolError(`Failed to navigate to "${url}": ${navRes.errorText}`);
    }

    const loaded = navRes?.loaderId ? await loadDone : true;
    if (loadTimer) clearTimeout(loadTimer);
    off();

    return capObjectResponse({
      mode: 'full_load',
      url,
      loaded,
      ...(navRes?.frameId ? { frameId: navRes.frameId } : {}),
      ...(navRes?.loaderId ? { loaderId: navRes.loaderId } : {})
    });
  }

  public async screenshot(
    args: TargetSelectorInput & {
      readonly selector?: string;
      readonly fullPage?: boolean;
      readonly format?: 'png' | 'jpeg' | 'webp';
      readonly quality?: number;
      readonly maxWidth?: number;
      readonly maxInlineBase64Chars?: number;
      readonly saveToFile?: boolean;
    }
  ): Promise<{
    readonly dataBase64: string;
    readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
    readonly metadata: Record<string, unknown>;
  }> {
    const target = await this.resolveTarget(args);
    await target.sendCommand('Page.enable').catch(() => undefined);

    const format = args.format ?? 'png';
    const mimeType = `image/${format}` as 'image/png' | 'image/jpeg' | 'image/webp';
    const qualityPart = format !== 'png' && typeof args.quality === 'number' ? { quality: Math.round(args.quality) } : {};
    const sourceTag = target.kind === 'desktop' ? 'neemo_desktop_browser' : 'android_webview';
    const filePrefix = target.projectId ? `browser-${target.projectId}` : `wv-${target.deviceId ?? 'device'}`;

    const captureCdp = async (cdpParams: Record<string, unknown>) => {
      try {
        return await target.sendCommand('Page.captureScreenshot', { ...cdpParams, optimizeForSpeed: true });
      } catch {
        return await target.sendCommand('Page.captureScreenshot', cdpParams);
      }
    };

    const finalize = async (
      dataBase64: string,
      actualMime: 'image/png' | 'image/jpeg' | 'image/webp',
      extraMeta: Record<string, unknown>,
      dims?: { widthPx?: number; heightPx?: number }
    ) => {
      const opt = await optimizeScreenshot({
        dataBase64,
        mimeType: actualMime,
        widthPx: dims?.widthPx,
        heightPx: dims?.heightPx,
        maxWidth: args.maxWidth,
        maxInlineBase64Chars: args.maxInlineBase64Chars ?? DEFAULT_MAX_INLINE_BASE64_CHARS,
        quality: args.quality,
        saveToFile: args.saveToFile,
        filePrefix
      });
      return {
        dataBase64: opt.dataBase64,
        mimeType: opt.mimeType as 'image/png' | 'image/jpeg' | 'image/webp',
        metadata: {
          ...extraMeta,
          mimeType: opt.mimeType,
          ...(opt.widthPx ? { widthPx: opt.widthPx } : {}),
          ...(opt.heightPx ? { heightPx: opt.heightPx } : {}),
          ...(opt.originalWidthPx ? { originalWidthPx: opt.originalWidthPx } : {}),
          ...(opt.originalHeightPx ? { originalHeightPx: opt.originalHeightPx } : {}),
          ...(opt.filePath ? { filePath: opt.filePath } : {}),
          ...(opt.inlineOptimized ? { inlineOptimized: true, originalBytes: opt.originalBytes, inlineBytes: opt.inlineBytes } : {}),
          source: sourceTag
        }
      };
    };

    if (args.selector) {
      const rectScript = `((sel) => {
        ${FIND_ELEMENT_JS}
        let el;
        try {
          el = findEl(sel);
        } catch (err) {
          return { selectorError: String(err && err.message ? err.message : err) };
        }
        if (!el) return { found: false };
        const r = el.getBoundingClientRect();
        return {
          found: true,
          x: r.left,
          y: r.top,
          width: r.width,
          height: r.height,
          scrollX: window.scrollX || 0,
          scrollY: window.scrollY || 0
        };
      })(${JSON.stringify(args.selector)})`;

      const evalRes = await target.sendCommand('Runtime.evaluate', { expression: rectScript, returnByValue: true });
      if (evalRes?.exceptionDetails) throw new ProtocolError(formatCdpException(evalRes.exceptionDetails));
      const box = evalRes?.result?.value;
      if (box?.selectorError) throw new ValidationError(`Invalid CSS selector "${args.selector}": ${box.selectorError}`);
      if (!box?.found) throw new UiElementNotFoundError(`CSS selector "${args.selector}"`);
      if (!(box.width > 0 && box.height > 0)) {
        throw new ValidationError(`Element "${args.selector}" has zero size (${box.width}x${box.height}).`);
      }

      const clip = {
        x: Math.max(0, box.x + box.scrollX),
        y: Math.max(0, box.y + box.scrollY),
        width: box.width,
        height: box.height,
        scale: 1
      };

      let cap: any;
      try {
        cap = await captureCdp({
          format,
          ...qualityPart,
          clip,
          captureBeyondViewport: true
        });
      } catch {
        // Fallback for older WebViews without captureBeyondViewport: scroll into view and clip in viewport coords
        const scrollScript = `(() => {
          ${FIND_ELEMENT_JS}
          const el = findEl(${JSON.stringify(args.selector)});
          if (el) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          const r = el ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
          return { x: Math.max(0, r.left), y: Math.max(0, r.top), width: r.width, height: r.height, scale: 1 };
        })()`;
        const scrolled = await target.sendCommand('Runtime.evaluate', { expression: scrollScript, returnByValue: true });
        const vClip = scrolled?.result?.value || clip;
        cap = await captureCdp({ format, ...qualityPart, clip: vClip });
      }

      return await finalize(String(cap?.data || ''), mimeType, {
        selector: args.selector,
        clip: { x: Math.round(clip.x), y: Math.round(clip.y), width: Math.round(clip.width), height: Math.round(clip.height) }
      });
    }

    if (args.fullPage) {
      const metrics = await target.sendCommand('Page.getLayoutMetrics').catch(() => null);
      const content = metrics?.cssContentSize || metrics?.contentSize;
      if (content && content.width > 0 && content.height > 0) {
        try {
          const cap = await captureCdp({
            format,
            ...qualityPart,
            clip: { x: 0, y: 0, width: content.width, height: content.height, scale: 1 },
            captureBeyondViewport: true
          });
          return await finalize(String(cap?.data || ''), mimeType, {
            fullPage: true,
            width: Math.round(content.width),
            height: Math.round(content.height)
          });
        } catch {
          /* fall through to viewport screenshot */
        }
      }
    }

    const fastFormat = format === 'jpeg' ? 'jpeg' : 'png';
    if (target.isMinimized?.() && target.capturePageFast) {
      const fast = await target.capturePageFast({ format: fastFormat, quality: args.quality });
      return await finalize(fast.dataBase64, fast.mimeType, { fullPage: false, captureMode: 'fast_page_minimized' }, fast);
    }

    if (target.capturePageFast) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const winner = await Promise.race([
          captureCdp({ format, ...qualityPart }).then(cap => ({ kind: 'cdp' as const, cap })),
          new Promise<{ kind: 'timeout' }>(resolve => {
            timer = setTimeout(() => resolve({ kind: 'timeout' }), 2000);
          })
        ]);
        if (winner.kind === 'timeout') {
          const fast = await target.capturePageFast({ format: fastFormat, quality: args.quality });
          return await finalize(fast.dataBase64, fast.mimeType, { fullPage: false, captureMode: 'fast_page_fallback' }, fast);
        }
        return await finalize(String(winner.cap?.data || ''), mimeType, { fullPage: false });
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    const cap = await captureCdp({ format, ...qualityPart });
    return await finalize(String(cap?.data || ''), mimeType, { fullPage: false });
  }

  public async getConsole(
    args: TargetSelectorInput & { readonly limit?: number; readonly level?: ConsoleLevel }
  ): Promise<Record<string, unknown>> {
    const target = await this.resolveTarget(args);
    const limit = Math.min(500, Math.max(1, Math.round(args.limit ?? 100)));
    let entries = target.getConsoleEntries(limit * 3);
    if (args.level) {
      entries = entries.filter(e => e.level === args.level);
    }
    const sliced = entries.slice(-limit);
    return capObjectResponse({
      count: sliced.length,
      entries: sliced
    });
  }

  public async getNetwork(
    args: TargetSelectorInput & { readonly limit?: number; readonly requestId?: string }
  ): Promise<Record<string, unknown>> {
    const target = await this.resolveTarget(args);
    if (args.requestId) {
      const found = await target.getNetworkDetails(args.requestId);
      if (!found) {
        throw new ValidationError(`Network request "${args.requestId}" not found.`);
      }
      return capObjectResponse({
        ...(found.entry ? { entry: redactNetworkEntry(found.entry, target.allowSensitiveData) } : {}),
        ...(found.details ? { details: redactNetworkDetails(found.details, target.allowSensitiveData) } : {})
      });
    }

    const limit = Math.min(500, Math.max(1, Math.round(args.limit ?? 100)));
    const raw = target.getNetworkRequests(limit);
    const requests = raw.map(r => redactNetworkEntry(r, target.allowSensitiveData));
    return capObjectResponse({
      count: requests.length,
      requests
    });
  }

  /** Desktop browser only: show the cursor where it is with a bubble, for actions with no element. */
  private async announceAgent(
    target: ResolvedCdpTarget,
    action: 'navigate' | 'eval',
    opts: { readonly agentName?: string; readonly intent?: string; readonly label?: string }
  ): Promise<void> {
    if (!target.pointAt) return;
    const message = agentActivityText({ action, intent: opts.intent, label: opts.label });
    await target.pointAt({ action, agent: opts.agentName, message }).catch(() => undefined);
  }

  /**
   * Desktop browser only: scroll the element into view and glide the agent cursor onto its centre
   * before acting, so the user sees what the agent is about to touch. Never fails the action.
   */
  private async showAgentPointer(
    target: ResolvedCdpTarget,
    selector: string,
    action: 'click' | 'type',
    opts: { readonly agentName?: string; readonly intent?: string; readonly text?: string }
  ): Promise<void> {
    if (!target.pointAt) return;
    try {
      const res = await target.sendCommand('Runtime.evaluate', {
        expression: `((sel) => {
          ${FIND_ELEMENT_JS}
          ${ELEMENT_SUMMARY_JS}
          let el;
          try { el = findEl(sel); } catch { return null; }
          if (!el) return null;
          try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch {}
          const r = el.getBoundingClientRect();
          const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
          const vh = window.innerHeight || document.documentElement.clientHeight || 720;
          const rawX = r.left + r.width / 2;
          const rawY = r.top + r.height / 2;
          const x = Math.max(1, Math.min(vw - 1, rawX));
          const y = Math.max(1, Math.min(vh - 1, rawY));
          const desc = describeLabel(el);
          return { x, y, label: desc.label, secret: desc.secret };
        })(${JSON.stringify(selector)})`,
        returnByValue: true
      });
      const p = res?.result?.value;
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        const message = agentActivityText({ action, intent: opts.intent, label: p.label, text: opts.text, secret: Boolean(p.secret) });
        await target.pointAt({ x: p.x, y: p.y, action, agent: opts.agentName, message });
      }
    } catch {
      /* the overlay is cosmetic; the action itself reports real errors */
    }
  }

  public async click(
    args: TargetSelectorInput & {
      readonly selector?: string;
      readonly x?: number;
      readonly y?: number;
      readonly agentName?: string;
      readonly intent?: string;
    }
  ): Promise<Record<string, unknown>> {
    const selector = args.selector?.trim() || undefined;
    const hasCoords = typeof args.x === 'number' && Number.isFinite(args.x) && typeof args.y === 'number' && Number.isFinite(args.y);
    if (!selector && !hasCoords) {
      throw new ValidationError('Provide either a non-empty CSS selector or finite (x, y) coordinates for webview_click.');
    }

    const target = await this.resolveTarget(args);
    const round = (n: number) => Math.round(n * 100) / 100;

    if (target.supportsNativeInput) {
      let cx = 0;
      let cy = 0;
      let label = '';
      let secret = false;
      let elementSummary: Record<string, unknown> | null = null;
      let obscuredBy: string | undefined;

      if (selector) {
        const locateScript = `((sel) => {
          ${FIND_ELEMENT_JS}
          ${ELEMENT_SUMMARY_JS}
          let el;
          try {
            el = findEl(sel);
          } catch (err) {
            return { selectorError: String(err && err.message ? err.message : err) };
          }
          if (!el) return { found: false };
          let r = el.getBoundingClientRect();
          const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
          const vh = window.innerHeight || document.documentElement.clientHeight || 720;
          if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw || r.top < 0 || r.bottom > vh) {
            if (typeof el.scrollIntoView === 'function') {
              try {
                el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
              } catch {
                try { el.scrollIntoView(true); } catch {}
              }
              r = el.getBoundingClientRect();
            }
          }
          if (!(r.width > 0 && r.height > 0)) {
            return { found: true, zeroSize: true, width: r.width, height: r.height, element: buildSummary(el, r) };
          }
          const x = Math.max(1, Math.min(vw - 1, r.left + r.width / 2));
          const y = Math.max(1, Math.min(vh - 1, r.top + r.height / 2));
          const hit = document.elementFromPoint(x, y);
          const sameBranch = hit && (el === hit || el.contains(hit) || hit.contains(el));
          const obscured = hit && !sameBranch ? (hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '')) : undefined;
          const desc = describeLabel(el);
          return {
            found: true,
            x,
            y,
            label: desc.label,
            secret: desc.secret,
            obscured,
            element: buildSummary(el, r)
          };
        })(${JSON.stringify(selector)})`;

        const loc = await target.sendCommand('Runtime.evaluate', { expression: locateScript, returnByValue: true });
        if (loc?.exceptionDetails) throw new ProtocolError(formatCdpException(loc.exceptionDetails));
        const val = loc?.result?.value;
        if (val?.selectorError) throw new ValidationError(`Invalid CSS selector "${selector}": ${val.selectorError}`);
        if (!val?.found) throw new UiElementNotFoundError(`CSS selector "${selector}"`);
        if (val?.zeroSize) {
          throw new ValidationError(`Element "${selector}" has zero rendered size (${val.width}x${val.height}) and cannot be clicked.`);
        }
        cx = Number(val.x);
        cy = Number(val.y);
        label = String(val.label || '');
        secret = Boolean(val.secret);
        elementSummary = val.element ?? null;
        if (val.obscured) obscuredBy = String(val.obscured);
      } else {
        cx = Number(args.x);
        cy = Number(args.y);
        const probeScript = `((x, y) => {
          ${ELEMENT_SUMMARY_JS}
          const el = document.elementFromPoint(x, y);
          if (!el) return null;
          const desc = describeLabel(el);
          return { label: desc.label, secret: desc.secret, element: buildSummary(el) };
        })(${JSON.stringify(cx)}, ${JSON.stringify(cy)})`;
        const probe = await target.sendCommand('Runtime.evaluate', { expression: probeScript, returnByValue: true }).catch(() => null);
        const pVal = probe?.result?.value;
        if (pVal) {
          label = String(pVal.label || '');
          secret = Boolean(pVal.secret);
          elementSummary = pVal.element ?? null;
        }
      }

      if (target.pointAt) {
        const message = agentActivityText({ action: 'click', intent: args.intent, label, secret });
        await target.pointAt({ x: cx, y: cy, action: 'click', agent: args.agentName, message }).catch(() => undefined);
      }

      await target.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: cx,
        y: cy,
        pointerType: 'mouse'
      });
      await target.sendCommand('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: cx,
        y: cy,
        button: 'left',
        buttons: 1,
        clickCount: 1,
        pointerType: 'mouse'
      });
      await target.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: cx,
        y: cy,
        button: 'left',
        buttons: 0,
        clickCount: 1,
        pointerType: 'mouse'
      });

      return capObjectResponse({
        ...(selector ? { selector } : {}),
        x: round(cx),
        y: round(cy),
        clicked: true,
        trustedInput: true,
        ...(obscuredBy ? { hitObscuredBy: obscuredBy } : {}),
        ...(elementSummary ? { element: normalizeElementSummary(elementSummary) } : {})
      });
    }

    if (selector) {
      await this.showAgentPointer(target, selector, 'click', { agentName: args.agentName, intent: args.intent });

      const script = `((sel) => {
        ${FIND_ELEMENT_JS}
        ${ELEMENT_SUMMARY_JS}
        let el;
        try {
          el = findEl(sel);
        } catch (err) {
          return { selectorError: String(err && err.message ? err.message : err) };
        }
        if (!el) return { found: false };

        if (typeof el.scrollIntoView === 'function') {
          try {
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          } catch {
            try { el.scrollIntoView(true); } catch {}
          }
        }
        if (typeof el.focus === 'function') {
          try {
            el.focus({ preventScroll: true });
          } catch {
            try { el.focus(); } catch {}
          }
        }

        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const mouseInit = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0 };

        if (typeof PointerEvent === 'function') {
          try {
            el.dispatchEvent(new PointerEvent('pointerdown', { ...mouseInit, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
          } catch {}
        }
        el.dispatchEvent(new MouseEvent('mousedown', mouseInit));
        if (typeof PointerEvent === 'function') {
          try {
            el.dispatchEvent(new PointerEvent('pointerup', { ...mouseInit, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
          } catch {}
        }
        el.dispatchEvent(new MouseEvent('mouseup', mouseInit));
        if (typeof el.click === 'function') {
          el.click();
        } else {
          el.dispatchEvent(new MouseEvent('click', mouseInit));
        }

        return {
          found: true,
          element: buildSummary(el, r)
        };
      })(${JSON.stringify(selector)})`;

      const res = await target.sendCommand('Runtime.evaluate', {
        expression: script,
        returnByValue: true,
        userGesture: true
      });
      if (res?.exceptionDetails) throw new ProtocolError(formatCdpException(res.exceptionDetails));
      const val = res?.result?.value;
      if (val?.selectorError) throw new ValidationError(`Invalid CSS selector "${selector}": ${val.selectorError}`);
      if (!val?.found) throw new UiElementNotFoundError(`CSS selector "${selector}"`);

      return capObjectResponse({
        selector,
        clicked: true,
        element: normalizeElementSummary(val.element)
      });
    }

    const cx = Number(args.x);
    const cy = Number(args.y);
    if (target.pointAt) {
      const message = agentActivityText({ action: 'click', intent: args.intent });
      await target.pointAt({ x: cx, y: cy, action: 'click', agent: args.agentName, message }).catch(() => undefined);
    }
    const coordScript = `((x, y) => {
      ${ELEMENT_SUMMARY_JS}
      const el = document.elementFromPoint(x, y);
      if (!el) return { found: false };
      if (typeof el.focus === 'function') {
        try { el.focus({ preventScroll: true }); } catch {}
      }
      const mouseInit = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 };
      if (typeof PointerEvent === 'function') {
        try { el.dispatchEvent(new PointerEvent('pointerdown', { ...mouseInit, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch {}
      }
      el.dispatchEvent(new MouseEvent('mousedown', mouseInit));
      if (typeof PointerEvent === 'function') {
        try { el.dispatchEvent(new PointerEvent('pointerup', { ...mouseInit, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch {}
      }
      el.dispatchEvent(new MouseEvent('mouseup', mouseInit));
      if (typeof el.click === 'function') {
        el.click();
      } else {
        el.dispatchEvent(new MouseEvent('click', mouseInit));
      }
      return { found: true, element: buildSummary(el) };
    })(${JSON.stringify(cx)}, ${JSON.stringify(cy)})`;

    const res = await target.sendCommand('Runtime.evaluate', {
      expression: coordScript,
      returnByValue: true,
      userGesture: true
    });
    if (res?.exceptionDetails) throw new ProtocolError(formatCdpException(res.exceptionDetails));
    const val = res?.result?.value;
    if (!val?.found) {
      throw new UiElementNotFoundError(`element at coordinates (${cx}, ${cy})`);
    }
    return capObjectResponse({
      x: round(cx),
      y: round(cy),
      clicked: true,
      element: normalizeElementSummary(val.element)
    });
  }

  public async type(
    args: TargetSelectorInput & {
      readonly selector: string;
      readonly text: string;
      readonly clear?: boolean;
      readonly submit?: boolean;
      readonly agentName?: string;
      readonly intent?: string;
    }
  ): Promise<Record<string, unknown>> {
    const selector = args.selector.trim();
    if (!selector) {
      throw new ValidationError('Provide a non-empty CSS selector for webview_type.');
    }
    const text = String(args.text ?? '');
    const clear = args.clear !== false;
    const submit = Boolean(args.submit);
    const target = await this.resolveTarget(args);
    await this.showAgentPointer(target, selector, 'type', { agentName: args.agentName, intent: args.intent, text });

    const script = `((sel, txt, shouldClear, shouldSubmit) => {
      ${FIND_ELEMENT_JS}
      let el;
      try {
        el = findEl(sel);
      } catch (err) {
        return { selectorError: String(err && err.message ? err.message : err) };
      }
      if (!el) return { found: false };

      let targetEl = el;
      const isNativeField = node =>
        (typeof HTMLInputElement !== 'undefined' && node instanceof HTMLInputElement) ||
        (typeof HTMLTextAreaElement !== 'undefined' && node instanceof HTMLTextAreaElement) ||
        (typeof HTMLSelectElement !== 'undefined' && node instanceof HTMLSelectElement);

      if (!isNativeField(targetEl) && !targetEl.isContentEditable && targetEl.shadowRoot) {
        const inner = targetEl.shadowRoot.querySelector('input, textarea, select, [contenteditable="true"], [contenteditable=""]');
        if (inner) targetEl = inner;
      }

      const canSetValue = isNativeField(targetEl) || 'value' in targetEl;
      if (!canSetValue && !targetEl.isContentEditable) {
        return {
          found: true,
          unsupported: true,
          tag: targetEl.tagName ? targetEl.tagName.toLowerCase() : ''
        };
      }

      if (typeof targetEl.scrollIntoView === 'function') {
        try {
          targetEl.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        } catch {
          try { targetEl.scrollIntoView(true); } catch {}
        }
      }
      if (typeof targetEl.focus === 'function') {
        try {
          targetEl.focus({ preventScroll: true });
        } catch {
          try { targetEl.focus(); } catch {}
        }
      }

      const dispatchInputEvents = inputData => {
        if (typeof InputEvent === 'function') {
          try {
            targetEl.dispatchEvent(new InputEvent('input', {
              bubbles: true,
              cancelable: true,
              data: inputData,
              inputType: 'insertText'
            }));
          } catch {
            targetEl.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
          }
        } else {
          targetEl.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
        }
        targetEl.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
      };

      let finalValueLength = 0;
      if (targetEl.isContentEditable && !isNativeField(targetEl)) {
        const prev = shouldClear ? '' : String(targetEl.textContent || '');
        const nextVal = prev + txt;
        targetEl.textContent = nextVal;
        finalValueLength = nextVal.length;
        dispatchInputEvents(txt);
      } else {
        const currentVal = String(targetEl.value ?? '');
        const nextVal = shouldClear ? txt : currentVal + txt;
        const proto =
          typeof HTMLTextAreaElement !== 'undefined' && targetEl instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : typeof HTMLSelectElement !== 'undefined' && targetEl instanceof HTMLSelectElement
              ? HTMLSelectElement.prototype
              : typeof HTMLInputElement !== 'undefined' && targetEl instanceof HTMLInputElement
                ? HTMLInputElement.prototype
                : Object.getPrototypeOf(targetEl);
        const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : undefined;
        if (desc && typeof desc.set === 'function') {
          desc.set.call(targetEl, nextVal);
        } else {
          targetEl.value = nextVal;
        }
        finalValueLength = String(targetEl.value ?? nextVal).length;
        dispatchInputEvents(txt);
      }

      let formSubmitted = false;
      if (shouldSubmit) {
        const keyInit = {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true
        };
        const kdAllowed = targetEl.dispatchEvent(new KeyboardEvent('keydown', keyInit));
        targetEl.dispatchEvent(new KeyboardEvent('keypress', keyInit));
        targetEl.dispatchEvent(new KeyboardEvent('keyup', keyInit));
        const form = targetEl.form || (typeof targetEl.closest === 'function' ? targetEl.closest('form') : null);
        if (kdAllowed && form) {
          try {
            if (typeof form.requestSubmit === 'function') {
              form.requestSubmit();
            } else {
              form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            }
            formSubmitted = true;
          } catch {}
        }
      }

      const round = n => Math.round(n * 100) / 100;
      const r = targetEl.getBoundingClientRect ? targetEl.getBoundingClientRect() : null;
      return {
        found: true,
        valueLength: finalValueLength,
        formSubmitted,
        element: {
          tag: targetEl.tagName ? targetEl.tagName.toLowerCase() : '',
          id: targetEl.id || '',
          classes: Array.from(targetEl.classList || []),
          ...(typeof targetEl.type === 'string' && targetEl.type ? { type: targetEl.type } : {}),
          ...(typeof targetEl.name === 'string' && targetEl.name ? { name: targetEl.name } : {}),
          isContentEditable: Boolean(targetEl.isContentEditable),
          rect: r ? {
            x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height),
            top: round(r.top), right: round(r.right), bottom: round(r.bottom), left: round(r.left)
          } : null
        }
      };
    })(${JSON.stringify(selector)}, ${JSON.stringify(text)}, ${JSON.stringify(clear)}, ${JSON.stringify(submit)})`;

    const res = await target.sendCommand('Runtime.evaluate', {
      expression: script,
      returnByValue: true,
      userGesture: true
    });
    if (res?.exceptionDetails) throw new ProtocolError(formatCdpException(res.exceptionDetails));
    const val = res?.result?.value;
    if (val?.selectorError) throw new ValidationError(`Invalid CSS selector "${selector}": ${val.selectorError}`);
    if (!val?.found) throw new UiElementNotFoundError(`CSS selector "${selector}"`);
    if (val?.unsupported) {
      throw new ValidationError(`Element matching "${selector}" (<${val.tag}>) is not a fillable input, textarea, select, or contentEditable element.`);
    }

    return capObjectResponse({
      selector,
      typed: true,
      typedLength: text.length,
      valueLength: typeof val.valueLength === 'number' ? val.valueLength : text.length,
      cleared: clear,
      submitted: submit,
      ...(submit ? { formSubmitted: Boolean(val.formSubmitted) } : {}),
      element: normalizeElementSummary(val.element)
    });
  }

  public async scroll(
    args: TargetSelectorInput & {
      readonly selector?: string;
      readonly x?: number;
      readonly y?: number;
      readonly direction?: 'up' | 'down' | 'left' | 'right';
      readonly amount?: number;
      readonly deltaX?: number;
      readonly deltaY?: number;
      readonly agentName?: string;
      readonly intent?: string;
    }
  ): Promise<Record<string, unknown>> {
    const selector = args.selector?.trim() || undefined;
    const hasExplicitDelta =
      (typeof args.deltaX === 'number' && Number.isFinite(args.deltaX)) ||
      (typeof args.deltaY === 'number' && Number.isFinite(args.deltaY));
    const amount = Math.max(1, Math.min(5000, Math.round(typeof args.amount === 'number' && Number.isFinite(args.amount) ? args.amount : 480)));

    let dx = 0;
    let dy = 0;
    let direction: 'up' | 'down' | 'left' | 'right';
    if (hasExplicitDelta) {
      dx = typeof args.deltaX === 'number' && Number.isFinite(args.deltaX) ? Math.round(args.deltaX) : 0;
      dy = typeof args.deltaY === 'number' && Number.isFinite(args.deltaY) ? Math.round(args.deltaY) : 0;
      direction =
        args.direction ??
        (Math.abs(dy) >= Math.abs(dx) ? (dy >= 0 ? 'down' : 'up') : dx >= 0 ? 'right' : 'left');
    } else {
      direction = args.direction ?? 'down';
      if (direction === 'down') dy = amount;
      else if (direction === 'up') dy = -amount;
      else if (direction === 'right') dx = amount;
      else dx = -amount;
    }

    const target = await this.resolveTarget(args);
    const hasCoords = typeof args.x === 'number' && Number.isFinite(args.x) && typeof args.y === 'number' && Number.isFinite(args.y);

    const scrollContainerHelpers = `
      const isScrollable = (node, axis) => {
        if (!node || node === document || node === window) return false;
        const st = window.getComputedStyle(node);
        if (axis === 'y') {
          return /(auto|scroll|overlay)/.test(st.overflowY) && node.scrollHeight > node.clientHeight + 1;
        }
        return /(auto|scroll|overlay)/.test(st.overflowX) && node.scrollWidth > node.clientWidth + 1;
      };
      const findScrollContainer = (startNode, axis) => {
        let cur = startNode;
        while (cur && cur !== document.documentElement && cur !== document.body) {
          if (isScrollable(cur, axis)) return cur;
          cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
        }
        return document.scrollingElement || document.documentElement || document.body;
      };
      const readMetrics = (container) => {
        const root = document.scrollingElement || document.documentElement || document.body;
        const c = container || root;
        const isRoot = !c || c === root || c === document.body;
        const top = isRoot ? (window.scrollY ?? root?.scrollTop ?? 0) : c.scrollTop;
        const left = isRoot ? (window.scrollX ?? root?.scrollLeft ?? 0) : c.scrollLeft;
        const scrollHeight = c ? c.scrollHeight : 0;
        const clientHeight = isRoot ? (window.innerHeight || c?.clientHeight || 0) : c.clientHeight;
        const scrollWidth = c ? c.scrollWidth : 0;
        const clientWidth = isRoot ? (window.innerWidth || c?.clientWidth || 0) : c.clientWidth;
        return {
          scrollTop: Math.round(top),
          scrollLeft: Math.round(left),
          scrollHeight: Math.round(scrollHeight),
          clientHeight: Math.round(clientHeight),
          scrollWidth: Math.round(scrollWidth),
          clientWidth: Math.round(clientWidth),
          atTop: top <= 1,
          atBottom: top + clientHeight >= scrollHeight - 2,
          canScrollMore: dx !== 0 ? (dx > 0 ? left + clientWidth < scrollWidth - 2 : left > 1) : (dy > 0 ? top + clientHeight < scrollHeight - 2 : top > 1),
          containerTag: c && c.tagName ? c.tagName.toLowerCase() : 'document',
          containerId: c && c.id ? c.id : ''
        };
      };
    `;

    const prepareScript = `((sel, hasXY, inX, inY, dx, dy) => {
      ${FIND_ELEMENT_JS}
      ${ELEMENT_SUMMARY_JS}
      ${scrollContainerHelpers}
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
      const vh = window.innerHeight || document.documentElement.clientHeight || 720;
      let el = null;
      if (sel) {
        try {
          el = findEl(sel);
        } catch (err) {
          return { selectorError: String(err && err.message ? err.message : err) };
        }
        if (!el) return { found: false };
      }

      let px = hasXY ? Math.max(1, Math.min(vw - 1, inX)) : vw / 2;
      let py = hasXY ? Math.max(1, Math.min(vh - 1, inY)) : vh / 2;
      if (el && !hasXY) {
        let r = el.getBoundingClientRect();
        if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) {
          try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch {}
          r = el.getBoundingClientRect();
        }
        px = Math.max(1, Math.min(vw - 1, r.left + r.width / 2));
        py = Math.max(1, Math.min(vh - 1, r.top + r.height / 2));
      }

      const axis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
      const hitNode = el || document.elementFromPoint(px, py);
      const container = findScrollContainer(hitNode, axis);
      const before = readMetrics(container);
      const desc = describeLabel(el);
      return { found: true, px, py, label: desc.label, before };
    })(${JSON.stringify(selector ?? null)}, ${JSON.stringify(hasCoords)}, ${JSON.stringify(hasCoords ? Number(args.x) : 0)}, ${JSON.stringify(hasCoords ? Number(args.y) : 0)}, ${JSON.stringify(dx)}, ${JSON.stringify(dy)})`;

    const prepRes = await target.sendCommand('Runtime.evaluate', { expression: prepareScript, returnByValue: true });
    if (prepRes?.exceptionDetails) throw new ProtocolError(formatCdpException(prepRes.exceptionDetails));
    const prep = prepRes?.result?.value;
    if (prep?.selectorError) throw new ValidationError(`Invalid CSS selector "${selector}": ${prep.selectorError}`);
    if (selector && !prep?.found) throw new UiElementNotFoundError(`CSS selector "${selector}"`);

    const px = Number(prep?.px ?? 200);
    const py = Number(prep?.py ?? 200);
    const before = prep?.before ?? { scrollTop: 0, scrollLeft: 0 };

    if (target.pointAt) {
      const message = agentActivityText({ action: 'scroll', intent: args.intent, label: prep?.label, direction });
      await target.pointAt({ x: px, y: py, action: 'scroll', agent: args.agentName, message }).catch(() => undefined);
    }

    if (target.supportsNativeInput) {
      await target.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: px,
        y: py,
        deltaX: dx,
        deltaY: dy,
        pointerType: 'mouse'
      });
      await new Promise(r => setTimeout(r, 60));
    }

    const commitScript = `((sel, px, py, dx, dy, prevTop, prevLeft, allowFallback) => {
      ${FIND_ELEMENT_JS}
      ${scrollContainerHelpers}
      const axis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
      const el = sel ? findEl(sel) : null;
      const hitNode = el || document.elementFromPoint(px, py);
      const container = findScrollContainer(hitNode, axis);
      const afterWheel = readMetrics(container);
      const movedWheel = afterWheel.scrollTop !== prevTop || afterWheel.scrollLeft !== prevLeft;

      if (!movedWheel && allowFallback) {
        const root = document.scrollingElement || document.documentElement || document.body;
        if (!container || container === root || container === document.body) {
          if (typeof window.scrollBy === 'function') {
            try {
              window.scrollBy({ left: dx, top: dy, behavior: 'instant' });
            } catch {
              window.scrollBy(dx, dy);
            }
          }
          if (root) {
            if (dx) root.scrollLeft += dx;
            if (dy) root.scrollTop += dy;
          }
        } else if (typeof container.scrollBy === 'function') {
          try {
            container.scrollBy({ left: dx, top: dy, behavior: 'instant' });
          } catch {
            container.scrollLeft += dx;
            container.scrollTop += dy;
          }
        } else {
          container.scrollLeft += dx;
          container.scrollTop += dy;
        }
      }

      const finalMetrics = readMetrics(container);
      return {
        ...finalMetrics,
        usedFallback: !movedWheel && allowFallback,
        movedByX: Math.round(finalMetrics.scrollLeft - prevLeft),
        movedByY: Math.round(finalMetrics.scrollTop - prevTop)
      };
    })(${JSON.stringify(selector ?? null)}, ${JSON.stringify(px)}, ${JSON.stringify(py)}, ${JSON.stringify(dx)}, ${JSON.stringify(dy)}, ${JSON.stringify(Number(before.scrollTop ?? 0))}, ${JSON.stringify(Number(before.scrollLeft ?? 0))}, true)`;

    const finRes = await target.sendCommand('Runtime.evaluate', {
      expression: commitScript,
      returnByValue: true,
      userGesture: true
    });
    if (finRes?.exceptionDetails) throw new ProtocolError(formatCdpException(finRes.exceptionDetails));
    const fin = finRes?.result?.value ?? {};

    const round = (n: number) => Math.round(n * 100) / 100;
    return capObjectResponse({
      scrolled: true,
      ...(selector ? { selector } : {}),
      direction,
      deltaX: dx,
      deltaY: dy,
      x: round(px),
      y: round(py),
      ...fin
    });
  }

  public async waitFor(
    args: TargetSelectorInput & {
      readonly selector: string;
      readonly timeoutMs?: number;
      readonly visible?: boolean;
      readonly pollIntervalMs?: number;
      readonly assertActive?: () => void;
    }
  ): Promise<Record<string, unknown>> {
    const selector = args.selector.trim();
    if (!selector) {
      throw new ValidationError('Provide a non-empty CSS selector for webview_wait_for.');
    }
    const timeoutMs = Math.min(60_000, Math.max(100, Math.round(args.timeoutMs ?? 10_000)));
    const pollIntervalMs = Math.min(2_000, Math.max(50, Math.round(args.pollIntervalMs ?? 200)));
    const requireVisible = args.visible !== false;
    const target = await this.resolveTarget(args);

    const probeScript = `((sel) => {
      let el;
      try {
        el = document.querySelector(sel);
      } catch (err) {
        return { selectorError: String(err && err.message ? err.message : err) };
      }
      if (!el) return { found: false, visible: false };
      const round = n => Math.round(n * 100) / 100;
      const r = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      const visible =
        cs.display !== 'none' &&
        cs.visibility !== 'hidden' &&
        cs.opacity !== '0' &&
        (r.width > 0 || r.height > 0 || (typeof el.getClientRects === 'function' && el.getClientRects().length > 0));
      return {
        found: true,
        visible,
        element: {
          tag: el.tagName ? el.tagName.toLowerCase() : '',
          id: el.id || '',
          classes: Array.from(el.classList || []),
          text: String(el.innerText ?? el.textContent ?? '').trim().slice(0, 200),
          rect: {
            x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height),
            top: round(r.top), right: round(r.right), bottom: round(r.bottom), left: round(r.left)
          }
        }
      };
    })(${JSON.stringify(selector)})`;

    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;

    while (true) {
      args.assertActive?.();
      // Each probe gets only the time left, so a stuck page can't push the wait past timeoutMs.
      const res = await target.sendCommand(
        'Runtime.evaluate',
        { expression: probeScript, returnByValue: true },
        Math.max(1_000, deadline - Date.now())
      );
      if (res?.exceptionDetails) throw new ProtocolError(formatCdpException(res.exceptionDetails));
      const val = res?.result?.value;
      if (val?.selectorError) {
        throw new ValidationError(`Invalid CSS selector "${selector}": ${val.selectorError}`);
      }
      const isVisible = val?.visible !== false;
      if (val?.found && (!requireVisible || isVisible)) {
        return capObjectResponse({
          selector,
          found: true,
          visible: Boolean(val?.visible ?? true),
          elapsedMs: Date.now() - startedAt,
          ...(val.element ? { element: normalizeElementSummary(val.element) } : {})
        });
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new UiElementNotFoundError(
          `Timed out after ${timeoutMs}ms waiting for CSS selector "${selector}"${requireVisible ? ' to be visible' : ''}`,
          { selector, timeoutMs, visible: requireVisible }
        );
      }
      await new Promise(r => setTimeout(r, Math.min(pollIntervalMs, remaining)));
    }
  }
}
