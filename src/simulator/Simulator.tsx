import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WebviewTag } from 'electron';
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  X,
  House,
  Globe,
  Copy,
  Check,
  PanelBottom,
  PanelRight,
  ExternalLink,
  SquareTerminal,
  CircleAlert,
  TriangleAlert,
  Activity,
  Play,
  LoaderCircle,
  PlugZap,
  RefreshCw,
  Code2,
  Lock,
  Bug,
  Camera,
  Sun,
  Moon,
  ChevronUp,
  ChevronDown,
  Download,
  EllipsisVertical,
  ZoomIn,
  ZoomOut,
  Minus,
  Plus,
  Search,
  FolderOpen,
  Pause,
  RotateCcw,
  Trash2,
  Inbox,
  ShieldAlert
} from 'lucide-react';
import type { SimConfig, SimProjectState, SimStats } from '../preload/simulator';
import type { AgentApprovalRequest } from '../shared/mirror-types';
import type { DownloadAction, DownloadEntry } from '../shared/types';
import { downloadProgress, downloadStatusText, fileExtension, isActiveDownload } from '../shared/download-utils';
import { clampZoom, MAX_ZOOM, MIN_ZOOM, stepZoom, zoomPercent } from '../shared/zoom';
import { WindowControls } from '../renderer/components/ui/WindowControls';
import { ScreenshotEditor } from '../renderer/components/ui/ScreenshotEditor';
import { AGENT_ACTIONS, AgentCursor, type AgentPointer } from './AgentCursor';

/**
 * One history step per mouse button press: the same press can arrive twice
 * (the page or toolbar DOM event, and Windows' browser-backward app command).
 */
/** "localhost-4200 2026-12-04 101530" — the page's host and the time. */
function shotFileName(pageUrl?: string): string {
  let host = 'page';
  try {
    if (pageUrl) host = new URL(pageUrl).host.replace(/:/g, '-');
  } catch {
    /* keep default */
  }
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${host} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

let lastNav = { type: '', at: 0 };
function stepHistory(page: WebviewTag, type: 'back' | 'forward'): void {
  const now = performance.now();
  if (lastNav.type === type && now - lastNav.at < 250) return;
  lastNav = { type, at: now };
  if (type === 'back' ? page.canGoBack() : page.canGoForward()) type === 'back' ? page.goBack() : page.goForward();
}

const api = window.neemoSim;

type Phase = 'booting' | 'loading' | 'ready' | 'unreachable' | 'crashed';
type Dock = 'bottom' | 'right';
type Popover = 'menu' | 'downloads';

interface UiPrefs {
  devtoolsOpen: boolean;
  dock: Dock;
  sizeBottom: number;
  sizeRight: number;
  /** Page zoom factor for this project's browser. */
  zoom: number;
}

interface Failure {
  code: number;
  description: string;
  url: string;
}

/** How long DevTools may stay collapsed before its frontend is released to free memory. */
const DEVTOOLS_RELEASE_MS = 30_000;

const DEFAULT_PREFS: UiPrefs = { devtoolsOpen: true, dock: 'bottom', sizeBottom: 320, sizeRight: 560, zoom: 1 };

function loadPrefs(projectId: string): UiPrefs {
  try {
    const raw = localStorage.getItem(`neemo.sim.${projectId}`);
    if (raw) {
      const prefs: UiPrefs = { ...DEFAULT_PREFS, ...JSON.parse(raw) };
      prefs.zoom = clampZoom(Number(prefs.zoom));
      return prefs;
    }
  } catch {
    /* storage unavailable */
  }
  return { ...DEFAULT_PREFS };
}

function savePrefs(projectId: string, prefs: UiPrefs): void {
  try {
    localStorage.setItem(`neemo.sim.${projectId}`, JSON.stringify(prefs));
  } catch {
    /* storage unavailable */
  }
}

function once(el: EventTarget, event: string): Promise<void> {
  return new Promise(resolve => el.addEventListener(event, () => resolve(), { once: true }));
}

function createWebview(attrs: Record<string, string>): WebviewTag {
  const wv = document.createElement('webview') as unknown as WebviewTag;
  for (const [k, v] of Object.entries(attrs)) wv.setAttribute(k, v);
  return wv;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function isLocal(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '0.0.0.0' || h.endsWith('.localhost');
  } catch {
    return false;
  }
}

function isWebUrl(url?: string): boolean {
  return !!url && /^https?:\/\//i.test(url);
}

function normalizeInput(raw: string, base: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (/^(https?|file|about|data):/i.test(v)) return v;
  if (v.startsWith('/')) {
    try {
      return new URL(v, base).toString();
    } catch {
      return null;
    }
  }
  if (/^:\d+/.test(v)) return `http://localhost${v}`;
  return `http://${v}`;
}

type ThemeSetting = 'dark' | 'light' | 'system';

function resolveTheme(theme: string): 'dark' | 'light' {
  if (theme === 'system') return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  return theme === 'light' ? 'light' : 'dark';
}

function applyTheme(theme: string): 'dark' | 'light' {
  const resolved = resolveTheme(theme);
  document.documentElement.dataset.theme = resolved;
  return resolved;
}

const IconButton: React.FC<{
  title: string;
  onClick?: (e: React.MouseEvent) => void;
  disabled?: boolean;
  active?: boolean;
  className?: string;
  children: React.ReactNode;
}> = ({ title, onClick, disabled, active, className, children }) => (
  <button
    type="button"
    className={`sim-icon-btn${active ? ' active' : ''}${className ? ` ${className}` : ''}`}
    title={title}
    aria-label={title}
    onClick={onClick}
    disabled={disabled}
  >
    {children}
  </button>
);

const RING_CIRCUMFERENCE = 2 * Math.PI * 13;

const DownloadRow: React.FC<{ entry: DownloadEntry; onAction: (action: DownloadAction, id: string) => void }> = ({ entry: d, onAction }) => {
  const progress = downloadProgress(d);
  const active = isActiveDownload(d);
  const done = d.state === 'completed' && !d.missing;
  const failed = d.state === 'interrupted' || d.state === 'cancelled' || !!d.missing;
  const resumable = d.state === 'paused' || (d.state === 'interrupted' && d.canResume);
  const canRetry = failed && !resumable && !/^blob:/i.test(d.url);
  const ext = fileExtension(d.filename).slice(0, 4) || 'file';
  const act = (action: DownloadAction) => (e: React.MouseEvent) => {
    e.stopPropagation();
    onAction(action, d.id);
  };
  const btn = (title: string, action: DownloadAction, icon: React.ReactNode) => (
    <button type="button" className="sim-dl-act" title={title} aria-label={title} onClick={act(action)}>
      {icon}
    </button>
  );
  return (
    <li className={`sim-dl-item state-${d.state}${d.missing ? ' missing' : ''}`}>
      <span className="sim-dl-ext" aria-hidden="true">
        {ext}
      </span>
      <div className="sim-dl-main">
        {done ? (
          <button type="button" className="sim-dl-name link" title={`Open ${d.filename}`} onClick={act('open')}>
            {d.filename}
          </button>
        ) : (
          <span className="sim-dl-name" title={d.filename}>
            {d.filename}
          </span>
        )}
        {active && (
          <div className="sim-dl-bar">
            <div className={progress === null ? 'indeterminate' : ''} style={progress === null ? undefined : { width: `${progress * 100}%` }} />
          </div>
        )}
        <span className="sim-dl-status" title={d.url}>
          {downloadStatusText(d)}
        </span>
      </div>
      <div className="sim-dl-actions">
        {d.state === 'progressing' && btn('Pause', 'pause', <Pause size={14} />)}
        {resumable && btn('Resume', 'resume', <Play size={14} />)}
        {active && btn('Cancel', 'cancel', <X size={14} />)}
        {done && btn('Show in folder', 'show', <FolderOpen size={14} />)}
        {done && btn('Move to Recycle Bin', 'trash', <Trash2 size={14} />)}
        {canRetry && btn('Retry', 'retry', <RotateCcw size={14} />)}
        {!active && btn('Remove from list', 'remove', <X size={14} />)}
      </div>
    </li>
  );
};

export const Simulator: React.FC = () => {
  const [config, setConfig] = useState<SimConfig | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [phase, setPhaseState] = useState<Phase>('booting');
  const [showLoadingOverlay, setShowLoadingOverlay] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [address, setAddress] = useState('');
  const [currentUrl, setCurrentUrl] = useState('');
  const [editing, setEditing] = useState(false);
  const [nav, setNav] = useState({ back: false, forward: false });
  const [isLoading, setIsLoading] = useState(false);
  const [title, setTitle] = useState('');
  const [favicon, setFavicon] = useState<string | null>(null);
  const [stats, setStats] = useState<SimStats>({ requests: 0, failed: 0, errors: 0, warnings: 0 });
  const [project, setProject] = useState<SimProjectState>({ status: 'running' });
  const [prefs, setPrefsState] = useState<UiPrefs>(DEFAULT_PREFS);
  const [copied, setCopied] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [starting, setStarting] = useState(false);
  const [agentPointer, setAgentPointer] = useState<AgentPointer | null>(null);
  const [pendingApproval, setPendingApproval] = useState<AgentApprovalRequest | null>(null);
  const [approvalSec, setApprovalSec] = useState(30);
  const [themeSetting, setThemeSetting] = useState<ThemeSetting>('dark');
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
  );

  const bodyRef = useRef<HTMLDivElement>(null);
  const pageHostRef = useRef<HTMLDivElement>(null);
  const devtoolsPaneRef = useRef<HTMLDivElement>(null);
  const devtoolsHostRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const pageRef = useRef<WebviewTag | null>(null);
  const attachedRef = useRef(false);
  const lastGoodUrl = useRef('');
  const phaseRef = useRef<Phase>('booting');
  const hasContent = useRef(false);
  const devtoolsNeedsReattach = useRef(false);
  const probeTimer = useRef<number | null>(null);
  const overlayTimer = useRef<number | null>(null);
  const prefsRef = useRef<UiPrefs>(DEFAULT_PREFS);
  const configRef = useRef<SimConfig | null>(null);
  const failureRef = useRef<Failure | null>(null);

  // Find in page (Ctrl+F)
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [findResult, setFindResult] = useState<{ active: number; matches: number } | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const findOpenRef = useRef(false);
  const findTextRef = useRef('');
  const findRequestRef = useRef(0);

  // Browser menu (zoom) and download manager
  const [popover, setPopover] = useState<Popover | null>(null);
  const [shot, setShot] = useState<{ dataUrl: string; url?: string } | null>(null);
  const [shotBusy, setShotBusy] = useState(false);
  const shotOpenRef = useRef(false);
  const popoverRef = useRef<Popover | null>(null);
  const [downloads, setDownloads] = useState<DownloadEntry[]>([]);
  const [downloadsDir, setDownloadsDir] = useState('');
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const knownDownloads = useRef<Set<string> | null>(null);

  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);

  const updatePrefs = useCallback((patch: Partial<UiPrefs>) => {
    const next = { ...prefsRef.current, ...patch };
    prefsRef.current = next;
    setPrefsState(next);
    if (configRef.current) savePrefs(configRef.current.projectId, next);
  }, []);

  // ------------------------------------------------------------- navigation

  const stopProbe = useCallback(() => {
    if (probeTimer.current) {
      clearTimeout(probeTimer.current);
      probeTimer.current = null;
    }
  }, []);

  const updateNav = useCallback(() => {
    const page = pageRef.current;
    if (!page || !attachedRef.current) return;
    try {
      setNav({ back: page.canGoBack(), forward: page.canGoForward() });
    } catch {
      /* not ready */
    }
  }, []);

  const navigate = useCallback(
    (url: string) => {
      const page = pageRef.current;
      if (!page || !attachedRef.current) return;
      stopProbe();
      setPhase('loading');
      setEditing(false);
      setAddress(url);
      if (overlayTimer.current) clearTimeout(overlayTimer.current);
      if (!hasContent.current) {
        // Only show the loading card if the first paint takes a while — avoids a flash.
        overlayTimer.current = window.setTimeout(() => {
          if (phaseRef.current === 'loading') setShowLoadingOverlay(true);
        }, 450);
      }
      page.loadURL(url).catch(() => undefined);
    },
    [setPhase, stopProbe]
  );

  const reconnectTarget = useCallback((): string => {
    const f = failureRef.current;
    if (f && isWebUrl(f.url)) return f.url;
    if (lastGoodUrl.current) return lastGoodUrl.current;
    return configRef.current?.initialUrl || '';
  }, []);

  const probeNow = useCallback(async () => {
    if (phaseRef.current !== 'unreachable') return;
    const target = reconnectTarget();
    if (!target) return;
    const ok = await api.probe(target);
    if (ok && phaseRef.current === 'unreachable') navigate(target);
  }, [navigate, reconnectTarget]);

  const startProbe = useCallback(() => {
    stopProbe();
    let n = 0;
    const tick = async () => {
      if (phaseRef.current !== 'unreachable') return;
      n += 1;
      setAttempts(n);
      const target = reconnectTarget();
      const ok = target ? await api.probe(target) : false;
      if (phaseRef.current !== 'unreachable') return;
      if (ok) {
        navigate(target);
        return;
      }
      // Slower while the window is hidden or minimized: nobody is waiting on it.
      probeTimer.current = window.setTimeout(tick, document.visibilityState === 'hidden' ? 5000 : n < 20 ? 1000 : 2500);
    };
    probeTimer.current = window.setTimeout(tick, 700);
  }, [navigate, reconnectTarget, stopProbe]);

  const markReady = useCallback(() => {
    if (overlayTimer.current) clearTimeout(overlayTimer.current);
    hasContent.current = true;
    failureRef.current = null;
    setFailure(null);
    setShowLoadingOverlay(false);
    setAttempts(0);
    stopProbe();
    setPhase('ready');
  }, [setPhase, stopProbe]);

  const markUnreachable = useCallback(
    (f: Failure) => {
      if (overlayTimer.current) clearTimeout(overlayTimer.current);
      hasContent.current = false;
      failureRef.current = f;
      setFailure(f);
      setShowLoadingOverlay(false);
      setPhase('unreachable');
      startProbe();
    },
    [setPhase, startProbe]
  );

  const reload = useCallback(
    (hard: boolean) => {
      const page = pageRef.current;
      if (!page || !attachedRef.current) return;
      if (phaseRef.current === 'unreachable' || phaseRef.current === 'crashed') {
        navigate(reconnectTarget());
        return;
      }
      if (hard) page.reloadIgnoringCache();
      else page.reload();
    },
    [navigate, reconnectTarget]
  );

  // --------------------------------------------------------------- devtools

  const ensureDevtools = useCallback(async () => {
    if (!devtoolsNeedsReattach.current || !attachedRef.current) return;
    const ok = await api.attachDevTools();
    if (ok) devtoolsNeedsReattach.current = false;
  }, []);

  const openDevtools = useCallback(
    async (panel?: 'console' | 'network' | 'elements') => {
      // Open the pane first: if DevTools was released it boots inside the already-open pane.
      updatePrefs({ devtoolsOpen: true });
      await ensureDevtools();
      if (panel) api.showDevToolsPanel(panel).catch(() => undefined);
    },
    [ensureDevtools, updatePrefs]
  );

  const toggleDevtools = useCallback(async () => {
    const open = !prefsRef.current.devtoolsOpen;
    updatePrefs({ devtoolsOpen: open });
    if (open) await ensureDevtools();
  }, [ensureDevtools, updatePrefs]);

  const toggleDock = useCallback(async () => {
    updatePrefs({ dock: prefsRef.current.dock === 'bottom' ? 'right' : 'bottom', devtoolsOpen: true });
    // Docking also opens DevTools, which may have been released while collapsed.
    await ensureDevtools();
  }, [ensureDevtools, updatePrefs]);

  // ---------------------------------------------------------- find in page

  /** Search the page. `newSession` restarts at the first match (typing); otherwise steps to the next/previous match. */
  const runFind = useCallback((text: string, opts: { forward?: boolean; newSession?: boolean } = {}) => {
    const page = pageRef.current;
    if (!page || !attachedRef.current) return;
    try {
      if (!text) {
        findRequestRef.current += 1;
        page.stopFindInPage('clearSelection');
        setFindResult(null);
        return;
      }
      findRequestRef.current = page.findInPage(text, { forward: opts.forward ?? true, findNext: !!opts.newSession });
    } catch {
      /* page not ready */
    }
  }, []);

  const focusFindInput = useCallback(() => {
    findInputRef.current?.focus();
    findInputRef.current?.select();
  }, []);

  const openFind = useCallback(() => {
    if (findOpenRef.current) {
      focusFindInput();
      return;
    }
    // The input is focused by the layout effect below once it mounts.
    findOpenRef.current = true;
    setFindOpen(true);
    // Like Chrome: reopening searches the previous text again.
    if (findTextRef.current) runFind(findTextRef.current, { newSession: true });
  }, [focusFindInput, runFind]);

  useLayoutEffect(() => {
    if (findOpen) focusFindInput();
  }, [findOpen, focusFindInput]);

  const closeFind = useCallback(() => {
    if (!findOpenRef.current) return;
    findOpenRef.current = false;
    findRequestRef.current += 1;
    setFindOpen(false);
    setFindResult(null);
    try {
      pageRef.current?.stopFindInPage('keepSelection');
      pageRef.current?.focus();
    } catch {
      /* page not ready */
    }
  }, []);

  const findNext = useCallback(
    (forward: boolean) => {
      if (!findOpenRef.current) {
        openFind();
        return;
      }
      if (findTextRef.current) runFind(findTextRef.current, { forward });
    },
    [openFind, runFind]
  );

  // ------------------------------------------------------------------ zoom

  /** Apply a zoom factor to the page (zoom is per origin in Chromium, so this also runs after each navigation). */
  const applyZoom = useCallback((factor: number) => {
    const page = pageRef.current;
    if (!page || !attachedRef.current) return;
    try {
      if (Math.abs(page.getZoomFactor() - factor) > 0.001) page.setZoomFactor(factor);
    } catch {
      /* page not ready */
    }
  }, []);

  const setZoom = useCallback(
    (action: 'in' | 'out' | 'reset') => {
      const next = stepZoom(prefsRef.current.zoom, action);
      updatePrefs({ zoom: next });
      applyZoom(next);
    },
    [applyZoom, updatePrefs]
  );

  // ----------------------------------------------------------- screenshot
  const openShot = useCallback((next: { dataUrl: string; url?: string } | null) => {
    shotOpenRef.current = Boolean(next);
    setShot(next);
    window.dispatchEvent(new Event('resize')); // re-report DevTools visibility
  }, []);
  /** Page + DevTools as laid out on screen (the area under the toolbar), at the screenshot's resolution. */
  const withDevtools = useCallback(async (pageUrl: string, devtoolsUrl: string): Promise<string> => {
    const body = bodyRef.current?.getBoundingClientRect();
    const page = pageHostRef.current?.getBoundingClientRect();
    const dt = devtoolsPaneRef.current?.getBoundingClientRect();
    if (!body || !page || !dt) return pageUrl;
    const load = (src: string) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
      });
    const [pageImg, dtImg] = await Promise.all([load(pageUrl), load(devtoolsUrl)]);
    const k = pageImg.naturalWidth / page.width; // device pixels per CSS pixel
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(body.width * k);
    canvas.height = Math.round(body.height * k);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = getComputedStyle(bodyRef.current!).backgroundColor || '#1c1c1c'; // shows through the splitter
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(pageImg, (page.left - body.left) * k, (page.top - body.top) * k, page.width * k, page.height * k);
    ctx.drawImage(dtImg, (dt.left - body.left) * k, (dt.top - body.top) * k, dt.width * k, dt.height * k);
    return canvas.toDataURL('image/png');
  }, []);

  const takeScreenshot = useCallback(async () => {
    setShotBusy(true);
    try {
      const res = await api.capturePage();
      if (res.ok && res.dataUrl) {
        const dataUrl = res.devtoolsDataUrl ? await withDevtools(res.dataUrl, res.devtoolsDataUrl) : res.dataUrl;
        setPopover(null);
        popoverRef.current = null;
        openShot({ dataUrl, url: res.url });
      }
    } finally {
      setShotBusy(false);
    }
  }, [api, openShot, withDevtools]);

  // ------------------------------------------------------------- popovers

  const showPopover = useCallback((p: Popover | null) => {
    popoverRef.current = p;
    setPopover(p);
    setDownloadError(null);
    if (p === 'downloads') {
      // Re-check completed files on disk (moved or deleted since).
      api
        .listDownloads()
        .then(r => {
          setDownloads(r.items);
          setDownloadsDir(r.directory);
        })
        .catch(() => undefined);
    }
  }, []);

  const togglePopover = useCallback((p: Popover) => showPopover(popoverRef.current === p ? null : p), [showPopover]);

  const closePopover = useCallback(() => {
    if (popoverRef.current) showPopover(null);
  }, [showPopover]);

  const downloadAction = useCallback(async (action: DownloadAction, id?: string) => {
    setDownloadError(null);
    try {
      const r = await api.downloadAction(action, id);
      if (!r.ok && r.error) setDownloadError(r.error);
    } catch (err) {
      setDownloadError(String(err));
    }
  }, []);

  // Close on a click outside the popover (clicks inside the page arrive as 'page-focused').
  useEffect(() => {
    if (!popover) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.sim-popover, .sim-popover-trigger')) return;
      closePopover();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', closePopover);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', closePopover);
    };
  }, [popover, closePopover]);

  // ------------------------------------------------------------------ boot

  useEffect(() => {
    api
      .getConfig()
      .then(cfg => {
        if (!cfg) {
          setFatal('This window is not linked to a Neemo project.');
          return;
        }
        configRef.current = cfg;
        setThemeSetting(cfg.theme);
        setTheme(applyTheme(cfg.theme));
        const p = loadPrefs(cfg.projectId);
        prefsRef.current = p;
        setPrefsState(p);
        setProject({ status: cfg.status, port: cfg.port, name: cfg.projectName });
        setAddress(cfg.initialUrl);
        setConfig(cfg);
      })
      .catch(() => setFatal('Could not load the browser configuration.'));
  }, []);

  // Create the page webview exactly once. (DevTools is a native view drawn
  // over the DevTools pane by the main process.)
  useEffect(() => {
    if (!config) return;
    const pageHost = pageHostRef.current;
    if (!pageHost) return;

    const page = createWebview({ partition: config.partition, allowpopups: '', src: 'about:blank', class: 'sim-webview' });
    pageHost.appendChild(page as unknown as Node);
    pageRef.current = page;

    const on = (event: string, fn: (e: any) => void) => page.addEventListener(event as any, fn as any);
    // The loading spinner follows the page's own loading state (Chrome's tab
    // spinner), read straight from these events — no timers or animation
    // frames, which Chromium pauses while the window is hidden.
    on('did-start-loading', () => setIsLoading(true));
    on('dom-ready', () => applyZoom(prefsRef.current.zoom));
    on('did-stop-loading', () => {
      setIsLoading(false);
      updateNav();
    });
    on('did-navigate', (e: any) => {
      if (!isWebUrl(e.url)) return;
      // A new document: the previous match count no longer applies.
      findRequestRef.current += 1;
      setFindResult(null);
      setCurrentUrl(e.url);
      if (e.httpResponseCode > 0) lastGoodUrl.current = e.url;
      updateNav();
    });
    on('did-navigate-in-page', (e: any) => {
      if (!e.isMainFrame || !isWebUrl(e.url)) return;
      setCurrentUrl(e.url);
      lastGoodUrl.current = e.url;
      updateNav();
    });
    on('did-finish-load', () => {
      let url = '';
      try {
        url = page.getURL();
      } catch {
        /* ignore */
      }
      if (isWebUrl(url) || url.startsWith('file:')) markReady();
    });
    on('did-fail-load', (e: any) => {
      if (!e.isMainFrame || e.errorCode === -3) return;
      markUnreachable({ code: e.errorCode, description: e.errorDescription || 'ERR_FAILED', url: e.validatedURL });
    });
    on('found-in-page', (e: any) => {
      const r = e.result;
      // Ignore replies to searches that were superseded, cleared or closed.
      if (!r || !findOpenRef.current || r.requestId < findRequestRef.current) return;
      setFindResult(prev => ({
        active: r.activeMatchOrdinal >= 0 ? r.activeMatchOrdinal : prev?.active ?? 0,
        matches: r.matches >= 0 ? r.matches : prev?.matches ?? 0
      }));
    });
    on('page-title-updated', (e: any) => setTitle(e.title || ''));
    on('page-favicon-updated', (e: any) => setFavicon(Array.isArray(e.favicons) && e.favicons[0] ? e.favicons[0] : null));
    on('render-process-gone', () => {
      hasContent.current = false;
      setIsLoading(false);
      setPhase('crashed');
    });

    let cancelled = false;
    overlayTimer.current = window.setTimeout(() => {
      if (phaseRef.current === 'booting') setShowLoadingOverlay(true);
    }, 450);
    once(page, 'dom-ready').then(async () => {
      if (cancelled) return;
      try {
        // Resolves once DevTools and capture are attached — then load the app.
        // DevTools collapsed in this project's saved layout: don't load it until it's opened.
        const withDevtools = prefsRef.current.devtoolsOpen;
        await api.attach(page.getWebContentsId(), { devtools: withDevtools });
        if (!withDevtools) devtoolsNeedsReattach.current = true;
      } catch {
        /* capture unavailable — the page still works */
      }
      attachedRef.current = true;
      navigate(config.initialUrl);
    });

    return () => {
      cancelled = true;
      stopProbe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  // Safety net: if a did-stop-loading event is ever missed, don't leave the
  // spinner (and the Stop button) up — ask the page while it claims to load.
  useEffect(() => {
    if (!isLoading) return;
    const id = window.setInterval(() => {
      const page = pageRef.current;
      if (!page || !attachedRef.current) return;
      try {
        if (!page.isLoading()) setIsLoading(false);
      } catch {
        /* page not ready */
      }
    }, 1000);
    return () => clearInterval(id);
  }, [isLoading]);

  // DevTools collapsed for a while: release its frontend — a whole renderer
  // process (~60 MB idle, far more with a long network log) — like closing it
  // with F12 in Chrome. Opening it again re-creates it (ensureDevtools).
  useEffect(() => {
    if (prefs.devtoolsOpen || !config) return;
    const id = window.setTimeout(async () => {
      if (prefsRef.current.devtoolsOpen || devtoolsNeedsReattach.current || !attachedRef.current) return;
      const released = await api.releaseDevTools().catch(() => false);
      if (!released) return;
      devtoolsNeedsReattach.current = true;
      // Re-opened while the release was in flight: bring it straight back.
      if (prefsRef.current.devtoolsOpen) ensureDevtools();
    }, DEVTOOLS_RELEASE_MS);
    return () => window.clearTimeout(id);
  }, [prefs.devtoolsOpen, config, ensureDevtools]);

  // ------------------------------------------------------- main-process IPC

  const actions = useRef({ navigate, reload, toggleDevtools, openDevtools, probeNow, updateNav, openFind, findNext, setZoom, togglePopover, closePopover, showPopover });
  actions.current = { navigate, reload, toggleDevtools, openDevtools, probeNow, updateNav, openFind, findNext, setZoom, togglePopover, closePopover, showPopover };

  useEffect(() => {
    // Mouse back / forward pressed over the toolbar (over the page they arrive as commands from main).
    const onMouseUp = (e: MouseEvent) => {
      if ((e.button === 3 || e.button === 4) && pageRef.current) {
        e.preventDefault();
        stepHistory(pageRef.current, e.button === 3 ? 'back' : 'forward');
      }
    };
    window.addEventListener('mouseup', onMouseUp);
    const offCommand = api.on('command', (cmd: any) => {
      const page = pageRef.current;
      switch (cmd?.type) {
        case 'navigate':
          if (cmd.url) actions.current.navigate(cmd.url);
          break;
        case 'reload':
          actions.current.reload(false);
          break;
        case 'hard-reload':
          actions.current.reload(true);
          break;
        case 'back':
        case 'forward':
          if (page) stepHistory(page, cmd.type);
          break;
        case 'focus-address':
          addressRef.current?.focus();
          addressRef.current?.select();
          break;
        case 'toggle-devtools':
          actions.current.toggleDevtools();
          break;
        case 'show-devtools':
          actions.current.openDevtools(cmd.panel);
          break;
        case 'server-rebuilt':
          actions.current.probeNow();
          break;
        case 'find':
          actions.current.openFind();
          break;
        case 'find-next':
          actions.current.findNext(cmd.forward !== false);
          break;
        case 'zoom':
          if (cmd.action === 'in' || cmd.action === 'out' || cmd.action === 'reset') actions.current.setZoom(cmd.action);
          break;
        case 'downloads':
          actions.current.togglePopover('downloads');
          break;
        case 'page-focused':
          actions.current.closePopover();
          break;
        case 'agent-pointer': {
          // Page CSS px → px in the page area: the webview fills it, scaled by the page zoom.
          // No point (navigate / eval / reload): the cursor stays where it is, or appears mid-page.
          const zoom = prefsRef.current.zoom;
          const hasPoint = Number.isFinite(cmd.x) && Number.isFinite(cmd.y);
          const host = pageHostRef.current;
          setAgentPointer(prev => ({
            x: hasPoint ? cmd.x * zoom : prev?.x ?? (host ? host.clientWidth / 2 : 0),
            y: hasPoint ? cmd.y * zoom : prev?.y ?? (host ? host.clientHeight / 2 : 0),
            action: AGENT_ACTIONS.includes(cmd.action) ? cmd.action : 'click',
            agent: typeof cmd.agent === 'string' ? cmd.agent : undefined,
            message: typeof cmd.message === 'string' ? cmd.message : undefined,
            durationMs: hasPoint && Number.isFinite(cmd.durationMs) ? cmd.durationMs : 0,
            seq: (prev?.seq ?? 0) + 1
          }));
          break;
        }
      }
    });
    // Download list pushes. A download that wasn't there before opens the panel, like Chrome's bubble.
    const offDownloads = api.on('downloads', (items: DownloadEntry[]) => {
      const known = knownDownloads.current;
      const hasNew = !!known && items.some(i => !known.has(i.id));
      knownDownloads.current = new Set(items.map(i => i.id));
      setDownloads(items);
      if (hasNew && popoverRef.current !== 'downloads') actions.current.showPopover('downloads');
    });
    api
      .listDownloads()
      .then(r => {
        if (!knownDownloads.current) knownDownloads.current = new Set(r.items.map(i => i.id));
        setDownloads(r.items);
        setDownloadsDir(r.directory);
      })
      .catch(() => {
        if (!knownDownloads.current) knownDownloads.current = new Set();
      });
    // Same numbers again (an entry changed but no count did): keep the old object so nothing re-renders.
    const offStats = api.on('stats', (s: SimStats) =>
      setStats(prev =>
        prev.requests === s.requests && prev.failed === s.failed && prev.errors === s.errors && prev.warnings === s.warnings ? prev : s
      )
    );
    const offProject = api.on('project', (p: SimProjectState) => {
      setProject(prev => ({ ...prev, ...p }));
      if (p.status === 'running') actions.current.probeNow();
    });
    const offDevtools = api.on('devtools-closed', () => {
      devtoolsNeedsReattach.current = true;
      updatePrefs({ devtoolsOpen: false });
    });
    // Theme changed in the app or in another Neemo browser window.
    const offTheme = api.on('theme', (t: ThemeSetting) => {
      setThemeSetting(t);
      setTheme(applyTheme(t));
    });
    const offMcpApproval = api.on('mcp-approval', (ev: { kind?: string; request?: AgentApprovalRequest; approvalId?: string }) => {
      if (ev?.kind === 'requested' && ev.request) {
        setPendingApproval(ev.request);
      } else if (ev?.kind === 'resolved' && ev.approvalId) {
        setPendingApproval(prev => (prev?.approvalId === ev.approvalId ? null : prev));
      }
    });
    return () => {
      window.removeEventListener('mouseup', onMouseUp);
      offCommand();
      offStats();
      offProject();
      offDevtools();
      offTheme();
      offDownloads();
      offMcpApproval();
    };
  }, [updatePrefs]);

  useEffect(() => {
    if (!pendingApproval) return;
    const tick = () => {
      const elapsed = Date.now() - pendingApproval.createdAtMs;
      setApprovalSec(Math.max(0, Math.ceil((pendingApproval.timeoutMs - elapsed) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [pendingApproval]);

  // "System" follows Windows' light/dark setting live.
  useEffect(() => {
    if (themeSetting !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => setTheme(applyTheme('system'));
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [themeSetting]);

  const toggleTheme = useCallback(() => {
    const next: ThemeSetting = theme === 'dark' ? 'light' : 'dark';
    setThemeSetting(next);
    setTheme(applyTheme(next));
    api.setTheme(next).catch(() => undefined);
  }, [theme]);

  // Keep the native DevTools view exactly over the DevTools pane.
  useEffect(() => {
    const pane = devtoolsPaneRef.current;
    if (!pane || !config) return;
    let frame = 0;
    const report = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const r = pane.getBoundingClientRect();
        api.setDevToolsBounds({
          x: r.left,
          y: r.top,
          width: r.width,
          height: r.height,
          // The native DevTools view would cover the screenshot editor, so it hides while the editor is open.
          visible: prefsRef.current.devtoolsOpen && !shotOpenRef.current && r.width > 1 && r.height > 1
        });
      });
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(pane);
    window.addEventListener('resize', report);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', report);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [config, prefs.devtoolsOpen, prefs.dock]);

  // Shortcuts while focus is in the toolbar (the guest page is handled in main).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shotOpenRef.current) return; // the screenshot editor has its own keys
      const ctrl = e.ctrlKey || e.metaKey;
      if (e.key === 'F12' || (ctrl && e.shiftKey && e.key.toLowerCase() === 'i')) {
        e.preventDefault();
        toggleDevtools();
      } else if (ctrl && e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        openDevtools('console');
      } else if (e.key === 'F5' || (ctrl && e.key.toLowerCase() === 'r')) {
        e.preventDefault();
        reload(e.shiftKey);
      } else if (ctrl && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        addressRef.current?.focus();
        addressRef.current?.select();
      } else if (ctrl && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openFind();
      } else if (ctrl && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        setZoom('in');
      } else if (ctrl && (e.key === '-' || e.key === '_')) {
        e.preventDefault();
        setZoom('out');
      } else if (ctrl && e.key === '0') {
        e.preventDefault();
        setZoom('reset');
      } else if (ctrl && !e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        togglePopover('downloads');
      } else if (e.key === 'Escape' && popoverRef.current) {
        closePopover();
      } else if (e.key === 'F3') {
        e.preventDefault();
        findNext(!e.shiftKey);
      } else if (e.altKey && e.key === 'ArrowLeft') {
        pageRef.current?.canGoBack() && pageRef.current.goBack();
      } else if (e.altKey && e.key === 'ArrowRight') {
        pageRef.current?.canGoForward() && pageRef.current.goForward();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleDevtools, openDevtools, reload, openFind, findNext, setZoom, togglePopover, closePopover]);

  useEffect(() => {
    const name = config?.projectName || 'Neemo Browser';
    const label = title || (currentUrl ? hostOf(currentUrl) : 'Loading…');
    document.title = `${label} — ${name}`;
  }, [title, currentUrl, config]);

  // ------------------------------------------------------------ splitter

  const onSplitPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const body = bodyRef.current?.getBoundingClientRect();
    const pane = devtoolsPaneRef.current;
    if (!body || !pane) return;
    const dock = prefsRef.current.dock;
    let frame = 0;
    let size = dock === 'bottom' ? prefsRef.current.sizeBottom : prefsRef.current.sizeRight;
    setDragging(true);

    const move = (ev: PointerEvent) => {
      const raw = dock === 'bottom' ? body.bottom - ev.clientY : body.right - ev.clientX;
      const max = (dock === 'bottom' ? body.height : body.width) - 160;
      size = Math.round(Math.min(Math.max(raw, 140), Math.max(160, max)));
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (dock === 'bottom') pane.style.height = `${size}px`;
          else pane.style.width = `${size}px`;
        });
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (frame) cancelAnimationFrame(frame);
      setDragging(false);
      updatePrefs(dock === 'bottom' ? { sizeBottom: size } : { sizeRight: size });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // --------------------------------------------------------------- toolbar

  const shownUrl = editing ? address : currentUrl || address;
  const secure = shownUrl.startsWith('https://');
  const local = isLocal(shownUrl);

  const submitAddress = (e: React.FormEvent) => {
    e.preventDefault();
    const target = normalizeInput(address, currentUrl || config?.initialUrl || 'http://localhost/');
    if (target) navigate(target);
    addressRef.current?.blur();
  };

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(currentUrl || address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      /* clipboard unavailable */
    }
  };

  const startProject = async () => {
    setStarting(true);
    try {
      await api.startProject();
    } finally {
      setTimeout(() => setStarting(false), 1200);
    }
  };

  if (fatal) {
    return (
      <div className="sim-fatal">
        <Bug size={28} />
        <p>{fatal}</p>
        <WindowControls />
      </div>
    );
  }

  const devtoolsSize = prefs.dock === 'bottom' ? prefs.sizeBottom : prefs.sizeRight;
  const paneStyle: React.CSSProperties =
    prefs.dock === 'bottom'
      ? { height: prefs.devtoolsOpen ? devtoolsSize : 0 }
      : { width: prefs.devtoolsOpen ? devtoolsSize : 0 };
  const projectName = project.name || config?.projectName || '';
  const projectPort = project.port || config?.port;
  const serverDown = project.status === 'stopped' || project.status === 'error';
  const failedHost = failure ? hostOf(failure.url || reconnectTarget()) : '';
  const failedLocal = failure ? isLocal(failure.url || reconnectTarget()) : false;
  const zoomPct = zoomPercent(prefs.zoom);
  const activeDownloads = downloads.filter(isActiveDownload);
  const finishedDownloads = downloads.length - activeDownloads.length;
  // Overall progress of active downloads with a known size (null → indeterminate ring).
  const sized = activeDownloads.filter(d => d.totalBytes > 0);
  const ringProgress = sized.length
    ? sized.reduce((n, d) => n + d.receivedBytes, 0) / sized.reduce((n, d) => n + d.totalBytes, 0)
    : null;

  const spinning = isLoading && phase !== 'unreachable' && phase !== 'crashed';

  return (
    <div className="sim-root">
      <header className="sim-toolbar">
        <div className="sim-nav">
          <IconButton title="Back (Alt+←)" disabled={!nav.back} onClick={() => pageRef.current?.goBack()}>
            <ArrowLeft size={16} />
          </IconButton>
          <IconButton title="Forward (Alt+→)" disabled={!nav.forward} onClick={() => pageRef.current?.goForward()}>
            <ArrowRight size={16} />
          </IconButton>
          {isLoading && phase !== 'unreachable' ? (
            <IconButton title="Stop loading" onClick={() => pageRef.current?.stop()}>
              <X size={16} />
            </IconButton>
          ) : (
            <IconButton title="Reload (Ctrl+R) — Shift+click for a hard reload" onClick={e => reload(e.shiftKey)}>
              <RotateCw size={15} />
            </IconButton>
          )}
          <IconButton title="Go to the project home page" onClick={() => config && navigate(config.initialUrl)}>
            <House size={15} />
          </IconButton>
        </div>

        <form className={`sim-omnibox${editing ? ' editing' : ''}`} onSubmit={submitAddress}>
          <span
            className={`sim-origin${secure ? ' secure' : ''}`}
            title={spinning ? 'Loading…' : secure ? 'Secure connection' : local ? 'Local development server' : 'Not secure'}
          >
            {spinning ? (
              <svg className="sim-spinner" viewBox="0 0 16 16" aria-label="Loading" role="img">
                <circle className="track" cx="8" cy="8" r="6.25" />
                <circle className="arc" cx="8" cy="8" r="6.25" />
              </svg>
            ) : favicon && !editing ? (
              <img src={favicon} alt="" onError={() => setFavicon(null)} />
            ) : secure ? (
              <Lock size={13} />
            ) : local ? (
              <Code2 size={13} />
            ) : (
              <Globe size={13} />
            )}
          </span>
          <input
            ref={addressRef}
            className="sim-address"
            value={shownUrl}
            spellCheck={false}
            autoComplete="off"
            placeholder="Enter a URL or a path like /dashboard"
            onFocus={e => {
              setEditing(true);
              setAddress(currentUrl || address);
              requestAnimationFrame(() => e.target.select());
            }}
            onBlur={() => setEditing(false)}
            onChange={e => setAddress(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                setAddress(currentUrl);
                addressRef.current?.blur();
              }
            }}
          />
          {zoomPct !== 100 && (
            <button
              type="button"
              className={`sim-zoom-pill sim-popover-trigger${popover === 'menu' ? ' active' : ''}`}
              title={`Zoom: ${zoomPct}% — click to change`}
              onMouseDown={e => e.preventDefault()}
              onClick={() => togglePopover('menu')}
            >
              {prefs.zoom > 1 ? <ZoomIn size={13} /> : <ZoomOut size={13} />}
              <span>{zoomPct}%</span>
            </button>
          )}
          <button type="button" className="sim-omni-btn" title="Copy URL" onMouseDown={e => e.preventDefault()} onClick={copyUrl}>
            {copied ? <Check size={14} /> : <Copy size={13} />}
          </button>
        </form>

        <div className="sim-actions">
          <button
            type="button"
            className={`sim-chip status-${project.status}`}
            title={`${projectName} is ${project.status} — show in Neemo`}
            onClick={() => api.focusMain()}
          >
            <span className="sim-dot" />
            <span className="sim-chip-name">{projectName}</span>
            {projectPort ? <span className="sim-chip-port">:{projectPort}</span> : null}
          </button>

          <button
            type="button"
            className={`sim-counter${stats.errors ? ' danger' : stats.warnings ? ' warn' : ''}`}
            title="Console errors and warnings on this page — opens the Console"
            onClick={() => openDevtools('console')}
          >
            <CircleAlert size={14} />
            <span>{stats.errors}</span>
            <TriangleAlert size={14} className="sim-counter-warn" />
            <span>{stats.warnings}</span>
          </button>

          <button
            type="button"
            className={`sim-counter${stats.failed ? ' danger-soft' : ''}`}
            title="Network requests on this page — opens the Network panel"
            onClick={() => openDevtools('network')}
          >
            <Activity size={14} />
            <span>{stats.requests}</span>
            {stats.failed ? <span className="sim-counter-failed">{stats.failed} failed</span> : null}
          </button>

          <span className="sim-sep" />

          <IconButton title="Screenshot — preview and mark up" disabled={shotBusy} active={Boolean(shot)} className="sim-wide-only" onClick={takeScreenshot}>
            <Camera size={15} />
          </IconButton>
          <IconButton title="Toggle DevTools (F12)" active={prefs.devtoolsOpen} onClick={() => toggleDevtools()}>
            <SquareTerminal size={16} />
          </IconButton>
          <IconButton title={prefs.dock === 'bottom' ? 'Dock DevTools to the right' : 'Dock DevTools to the bottom'} className="sim-wide-only" onClick={toggleDock}>
            {prefs.dock === 'bottom' ? <PanelRight size={16} /> : <PanelBottom size={16} />}
          </IconButton>
          <IconButton title="Open in your default browser" className="sim-wide-only" onClick={() => api.openExternal(currentUrl || address)}>
            <ExternalLink size={15} />
          </IconButton>
          <IconButton title={theme === 'dark' ? 'Switch Neemo to the light theme' : 'Switch Neemo to the dark theme'} className="sim-wide-only" onClick={toggleTheme}>
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </IconButton>
          {downloads.length > 0 && (
            <IconButton
              title={activeDownloads.length ? `Downloads — ${activeDownloads.length} in progress (Ctrl+J)` : 'Downloads (Ctrl+J)'}
              active={popover === 'downloads'}
              className="sim-popover-trigger sim-dl-btn"
              onClick={() => togglePopover('downloads')}
            >
              <Download size={15} />
              {activeDownloads.length > 0 && (
                <svg className={`sim-dl-ring${ringProgress === null ? ' indeterminate' : ''}`} viewBox="0 0 30 30" aria-hidden="true">
                  <circle className="track" cx="15" cy="15" r="13" />
                  <circle
                    className="bar"
                    cx="15"
                    cy="15"
                    r="13"
                    strokeDasharray={RING_CIRCUMFERENCE}
                    strokeDashoffset={RING_CIRCUMFERENCE * (1 - (ringProgress ?? 0.25))}
                  />
                </svg>
              )}
            </IconButton>
          )}
          <IconButton title="Zoom, find and downloads" active={popover === 'menu'} className="sim-popover-trigger" onClick={() => togglePopover('menu')}>
            <EllipsisVertical size={16} />
          </IconButton>
        </div>

      </header>

      <div ref={bodyRef} className={`sim-body dock-${prefs.dock}`}>
        <div className="sim-page">
          <div ref={pageHostRef} className="sim-webview-host" />
          <AgentCursor pointer={agentPointer} />

          {pendingApproval && (
            <div className="sim-approval-banner" role="alertdialog" aria-label="Sensitive MCP action approval">
              <div className="sim-approval-head">
                <ShieldAlert size={16} className="sim-approval-icon" />
                <div className="sim-approval-text">
                  <div>
                    <strong>{pendingApproval.clientName}</strong> wants to run <code>{pendingApproval.toolName}</code> on a sensitive target
                  </div>
                  <div className="sim-approval-detail">{pendingApproval.matchedDetail}</div>
                </div>
                <span className="sim-approval-timer">{approvalSec}s</span>
              </div>
              <div className="sim-approval-actions">
                <button
                  type="button"
                  className="sim-approval-btn danger"
                  onClick={() => {
                    const id = pendingApproval.approvalId;
                    setPendingApproval(null);
                    void api.resolveApproval(id, false);
                  }}
                >
                  Deny
                </button>
                <button
                  type="button"
                  className="sim-approval-btn"
                  onClick={() => {
                    const id = pendingApproval.approvalId;
                    const scope = pendingApproval.projectId ? 'tool_project' : 'tool';
                    setPendingApproval(null);
                    void api.resolveApproval(id, true, scope);
                  }}
                >
                  Always allow {pendingApproval.toolName}
                </button>
                <button
                  type="button"
                  className="sim-approval-btn primary"
                  onClick={() => {
                    const id = pendingApproval.approvalId;
                    setPendingApproval(null);
                    void api.resolveApproval(id, true);
                  }}
                >
                  Approve once
                </button>
              </div>
            </div>
          )}

          {findOpen && (
            <div className="sim-find" role="search">
              <input
                ref={findInputRef}
                className={`sim-find-input${findText && findResult?.matches === 0 ? ' no-match' : ''}`}
                value={findText}
                spellCheck={false}
                autoComplete="off"
                placeholder="Find in page"
                aria-label="Find in page"
                onChange={e => {
                  const v = e.target.value;
                  findTextRef.current = v;
                  setFindText(v);
                  runFind(v, { newSession: true });
                }}
                onKeyDown={e => {
                  const ctrl = e.ctrlKey || e.metaKey;
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    closeFind();
                  } else if (e.key === 'Enter' || (ctrl && e.key.toLowerCase() === 'g')) {
                    e.preventDefault();
                    findNext(!e.shiftKey);
                  }
                }}
              />
              <span className="sim-find-count" aria-live="polite">
                {findText ? `${findResult?.active ?? 0}/${findResult?.matches ?? 0}` : ''}
              </span>
              <span className="sim-find-sep" />
              <button
                type="button"
                className="sim-find-btn"
                title="Previous match (Shift+Enter)"
                aria-label="Previous match"
                disabled={!findResult?.matches}
                onMouseDown={e => e.preventDefault()}
                onClick={() => findNext(false)}
              >
                <ChevronUp size={16} />
              </button>
              <button
                type="button"
                className="sim-find-btn"
                title="Next match (Enter)"
                aria-label="Next match"
                disabled={!findResult?.matches}
                onMouseDown={e => e.preventDefault()}
                onClick={() => findNext(true)}
              >
                <ChevronDown size={16} />
              </button>
              <button type="button" className="sim-find-btn" title="Close (Esc)" aria-label="Close find bar" onClick={closeFind}>
                <X size={15} />
              </button>
            </div>
          )}

          {/* Popovers live inside the page area so the native DevTools view never covers them. */}
          {popover === 'menu' && (
            <div className="sim-popover sim-menu" role="menu" aria-label="Browser menu">
              <div className="sim-menu-zoom">
                <span className="sim-menu-zoom-label">Zoom</span>
                <div className="sim-zoom-ctrl">
                  <button type="button" className="sim-zoom-btn" title="Zoom out (Ctrl+−)" aria-label="Zoom out" disabled={prefs.zoom <= MIN_ZOOM} onClick={() => setZoom('out')}>
                    <Minus size={15} />
                  </button>
                  <span className="sim-zoom-value" aria-live="polite">
                    {zoomPct}%
                  </span>
                  <button type="button" className="sim-zoom-btn" title="Zoom in (Ctrl++)" aria-label="Zoom in" disabled={prefs.zoom >= MAX_ZOOM} onClick={() => setZoom('in')}>
                    <Plus size={15} />
                  </button>
                </div>
                <button type="button" className="sim-menu-reset" title="Reset to 100% (Ctrl+0)" disabled={zoomPct === 100} onClick={() => setZoom('reset')}>
                  Reset
                </button>
              </div>
              <div className="sim-menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="sim-menu-item"
                onClick={() => {
                  closePopover();
                  openFind();
                }}
              >
                <Search size={15} />
                <span>Find…</span>
                <kbd>Ctrl+F</kbd>
              </button>
              <button type="button" role="menuitem" className="sim-menu-item" onClick={() => showPopover('downloads')}>
                <Download size={15} />
                <span>Downloads</span>
                {activeDownloads.length > 0 && <span className="sim-menu-badge">{activeDownloads.length}</span>}
                <kbd>Ctrl+J</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sim-menu-item"
                onClick={() => {
                  closePopover();
                  downloadAction('open-folder');
                }}
              >
                <FolderOpen size={15} />
                <span>Open Downloads folder</span>
              </button>
              {/* Toolbar buttons hidden in a narrow window (.sim-wide-only) live here instead. */}
              <div className="sim-menu-sep sim-narrow-only" />
              <button type="button" role="menuitem" className="sim-menu-item sim-narrow-only" disabled={shotBusy} onClick={() => { closePopover(); takeScreenshot(); }}>
                <Camera size={15} />
                <span>Screenshot</span>
              </button>
              <button type="button" role="menuitem" className="sim-menu-item sim-narrow-only" onClick={() => { closePopover(); toggleDock(); }}>
                {prefs.dock === 'bottom' ? <PanelRight size={15} /> : <PanelBottom size={15} />}
                <span>{prefs.dock === 'bottom' ? 'Dock DevTools to the right' : 'Dock DevTools to the bottom'}</span>
              </button>
              <button type="button" role="menuitem" className="sim-menu-item sim-narrow-only" onClick={() => { closePopover(); api.openExternal(currentUrl || address); }}>
                <ExternalLink size={15} />
                <span>Open in default browser</span>
              </button>
              <button type="button" role="menuitem" className="sim-menu-item sim-narrow-only" onClick={() => { closePopover(); toggleTheme(); }}>
                {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
                <span>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
              </button>
            </div>
          )}

          {popover === 'downloads' && (
            <div className="sim-popover sim-downloads" role="dialog" aria-label="Downloads">
              <div className="sim-dl-head">
                <h3>Downloads</h3>
                <span className="sim-dl-spacer" />
                <button type="button" className="sim-dl-text-btn" disabled={!finishedDownloads} onClick={() => downloadAction('clear-finished')} title="Remove finished downloads from the list (files stay on disk)">
                  Clear list
                </button>
                <button type="button" className="sim-dl-act" title="Open Downloads folder" aria-label="Open Downloads folder" onClick={() => downloadAction('open-folder')}>
                  <FolderOpen size={15} />
                </button>
                <button type="button" className="sim-dl-act" title="Close (Esc)" aria-label="Close downloads" onClick={closePopover}>
                  <X size={15} />
                </button>
              </div>
              {downloadError && <div className="sim-dl-error">{downloadError}</div>}
              {downloads.length === 0 ? (
                <div className="sim-dl-empty">
                  <Inbox size={22} />
                  <p>No downloads yet</p>
                  <span>Files this app downloads are saved to your Downloads folder and listed here.</span>
                </div>
              ) : (
                <ul className="sim-dl-list">
                  {downloads.map(d => (
                    <DownloadRow key={d.id} entry={d} onAction={downloadAction} />
                  ))}
                </ul>
              )}
              {downloadsDir && (
                <div className="sim-dl-foot" title={downloadsDir}>
                  Saved to <span>{downloadsDir}</span>
                </div>
              )}
            </div>
          )}

          {showLoadingOverlay && (phase === 'loading' || phase === 'booting') && (
            <div className="sim-overlay">
              <div className="sim-card compact">
                <LoaderCircle size={22} className="sim-spin" />
                <div>
                  <h2>{phase === 'booting' ? 'Connecting DevTools' : `Loading ${hostOf(address)}`}</h2>
                  <p>
                    {phase === 'booting'
                      ? 'Attaching before the page loads so every request and log is recorded.'
                      : 'Waiting for the first response from the dev server…'}
                  </p>
                </div>
              </div>
            </div>
          )}

          {phase === 'unreachable' && failure && (
            <div className="sim-overlay">
              <div className="sim-card">
                {failedLocal && serverDown ? (
                  <>
                    <div className="sim-card-icon muted">
                      <PlugZap size={22} />
                    </div>
                    <h2>{projectName || failedHost} isn't running</h2>
                    <p>Start the dev server and this page will load automatically.</p>
                    <div className="sim-card-actions">
                      <button type="button" className="sim-btn primary" onClick={startProject} disabled={starting}>
                        {starting ? <LoaderCircle size={14} className="sim-spin" /> : <Play size={14} />}
                        {starting ? 'Starting…' : `Start ${projectName || 'project'}`}
                      </button>
                      <button type="button" className="sim-btn" onClick={() => probeNow()}>
                        <RefreshCw size={14} /> Retry
                      </button>
                    </div>
                  </>
                ) : failedLocal ? (
                  <>
                    <div className="sim-card-icon">
                      <LoaderCircle size={22} className="sim-spin" />
                    </div>
                    <h2>Waiting for {failedHost}</h2>
                    <p>
                      {project.status === 'starting'
                        ? 'The dev server is starting up. This page loads as soon as it responds.'
                        : 'The dev server is not responding yet — it may be compiling or restarting. Neemo reconnects automatically.'}
                    </p>
                    <div className="sim-card-meta">
                      <code>{failure.description}</code>
                      {attempts > 0 && <span>Attempt {attempts}</span>}
                    </div>
                    <div className="sim-card-actions">
                      <button type="button" className="sim-btn primary" onClick={() => navigate(reconnectTarget())}>
                        <RefreshCw size={14} /> Retry now
                      </button>
                      <button type="button" className="sim-btn" onClick={() => api.openExternal(reconnectTarget())}>
                        <ExternalLink size={14} /> Open in browser
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="sim-card-icon danger">
                      <Globe size={22} />
                    </div>
                    <h2>This site can't be reached</h2>
                    <p>{failedHost} did not respond.</p>
                    <div className="sim-card-meta">
                      <code>{failure.description}</code>
                    </div>
                    <div className="sim-card-actions">
                      <button type="button" className="sim-btn primary" onClick={() => navigate(reconnectTarget())}>
                        <RefreshCw size={14} /> Try again
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {phase === 'crashed' && (
            <div className="sim-overlay">
              <div className="sim-card">
                <div className="sim-card-icon danger">
                  <Bug size={22} />
                </div>
                <h2>The page crashed</h2>
                <p>Its renderer process stopped unexpectedly. Reload to start it again.</p>
                <div className="sim-card-actions">
                  <button type="button" className="sim-btn primary" onClick={() => navigate(reconnectTarget())}>
                    <RotateCw size={14} /> Reload page
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <div
          className={`sim-split${prefs.devtoolsOpen ? '' : ' hidden'}`}
          onPointerDown={onSplitPointerDown}
          role="separator"
          aria-orientation={prefs.dock === 'bottom' ? 'horizontal' : 'vertical'}
        />

        <div ref={devtoolsPaneRef} className={`sim-devtools${prefs.devtoolsOpen ? '' : ' collapsed'}`} style={paneStyle}>
          <div ref={devtoolsHostRef} className="sim-webview-host" />
        </div>

        {dragging && <div className={`sim-shield dock-${prefs.dock}`} />}
      </div>

      {shot && (
        <ScreenshotEditor
          src={shot.dataUrl}
          subtitle={shot.url}
          fileName={shotFileName(shot.url)}
          onCopy={dataUrl => api.copyImage(dataUrl)}
          onSave={async (dataUrl, name) => (await api.saveImage(dataUrl, name)).path ?? null}
          onClose={() => openShot(null)}
        />
      )}

      {/* Must come after the toolbar in the DOM: see the note on WindowControls. */}
      <WindowControls />
    </div>
  );
};
