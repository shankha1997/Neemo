import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  shell,
  webContents as allWebContents,
  WebContents,
  WebContentsView,
  Input,
  nativeTheme,
  clipboard,
  nativeImage
} from 'electron';
import path from 'path';
import fs from 'fs';
import http from 'http';
import https from 'https';
import { IPC_CHANNELS, SIM_CHANNELS } from '../../shared/ipc-events';
import { AppSettings, BrowserSessionInfo, DownloadAction, ProjectMetadata } from '../../shared/types';
import { CdpSessionRecorder, RecorderSink } from './cdp-recorder';
import { DownloadManager } from './download-manager';
import { ReloadWatchdog } from './dev-reload';
import { applyWindowChrome, fitWindow, trackWindowState, windowBackground } from '../window-chrome';
import { NetworkTracker } from './network-tracker';
import { ConsoleService } from './console-service';
import { StorageService } from './storage-service';
import { agentGlideMs, type AgentPointerRequest, type DesktopBrowserTarget } from './mcp/webview-inspector';
import { ProtocolError, type AgentApprovalRequest } from '../../shared/mirror-types';

interface SimSession {
  projectId: string;
  projectName: string;
  window: BrowserWindow;
  initialUrl: string;
  port: number;
  partition: string;
  /** Where the agent cursor was last sent (page CSS px), to time its next glide. */
  agentPointer?: { x: number; y: number };
  page?: WebContents;
  devtools?: WebContents;
  /** Native view hosting the DevTools frontend, drawn over the simulator's DevTools pane. */
  devtoolsView?: WebContentsView;
  devtoolsBounds?: { x: number; y: number; width: number; height: number; visible: boolean };
  light?: boolean;
  recorder?: CdpSessionRecorder;
  cdpListeners: Set<(method: string, params: any) => void>;
  cdpStyleSheets: Map<string, string>;
  domAgentEnabled?: boolean;
  cssAgentEnabled?: boolean;
  debuggerCleanup?: () => void;
  intentionalDetach?: boolean;
  currentUrl?: string;
  reattachingDevTools?: boolean;
  /** Closing DevTools on purpose to free memory: not a user close, so no DEVTOOLS_CLOSED. */
  releasingDevTools?: boolean;
  statsTimer?: ReturnType<typeof setTimeout> | null;
  /** Makes sure the page reloads when the dev server says it sent a full reload. */
  reloadWatchdog: ReloadWatchdog;
  /** Windows the page opened (window.open). They belong to this browser and close with it. */
  popups: Set<BrowserWindow>;
}

type ThemeSetting = AppSettings['theme'];

function isLightTheme(theme: ThemeSetting | undefined): boolean {
  return theme === 'light' || (theme === 'system' && !nativeTheme.shouldUseDarkColors);
}

function portOf(url?: string): number {
  if (!url) return 0;
  try {
    const u = new URL(url);
    return Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  } catch {
    return 0;
  }
}

export type SimCommand =
  | { type: 'navigate'; url: string }
  | { type: 'reload' }
  | { type: 'hard-reload' }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'focus-address' }
  | { type: 'toggle-devtools' }
  | { type: 'show-devtools'; panel?: 'console' | 'network' | 'elements' }
  | { type: 'server-rebuilt' }
  | { type: 'find' }
  | { type: 'find-next'; forward: boolean }
  | { type: 'zoom'; action: 'in' | 'out' | 'reset' }
  | { type: 'downloads' }
  /** An MCP agent is acting: draw its cursor (gliding to x, y in page CSS px over durationMs, if given). */
  | ({ type: 'agent-pointer'; durationMs: number } & AgentPointerRequest)
  /** The page took focus (a click inside it) — close any open popover. */
  | { type: 'page-focused' };

/** CDP binding + isolated world that report the mouse back / forward buttons pressed over a page. */
const MOUSE_NAV_BINDING = "__neemoMouseNav";
const MOUSE_NAV_WORLD = "neemo-mouse-nav";

const sink: RecorderSink = {
  upsertRequest: entry => NetworkTracker.upsert(entry),
  setDetails: (projectId, id, patch) => NetworkTracker.setDetails(projectId, id, patch),
  appendFrame: (projectId, id, frame) => NetworkTracker.appendFrame(projectId, id, frame),
  addConsole: entry => ConsoleService.add(entry),
  pageLoad: info => NetworkTracker.recordPageLoad(info)
};

function isLocalHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h.endsWith('.localhost');
}

function originOf(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/** True once the docked DevTools frontend is attached to the page with its Network model. */
const DEVTOOLS_READY_SCRIPT = `(async () => {
  try {
    const sdk = await import('./core/sdk/sdk.js');
    const target = sdk.TargetManager.TargetManager.instance().primaryPageTarget();
    return !!(target && target.model(sdk.NetworkManager.NetworkManager));
  } catch (e) {
    return false;
  }
})()`;

function showPanelScript(panel: string): string {
  return `(async () => {
    const name = ${JSON.stringify(panel)};
    try {
      if (globalThis.UI && UI.inspectorView && UI.inspectorView.showPanel) { await UI.inspectorView.showPanel(name); return true; }
    } catch (e) {}
    for (const spec of ['./ui/legacy/legacy.js', 'devtools://devtools/bundled/ui/legacy/legacy.js']) {
      try {
        const mod = await import(spec);
        const view = mod && mod.InspectorView && mod.InspectorView.InspectorView && mod.InspectorView.InspectorView.instance();
        if (view) { await view.showPanel(name); return true; }
      } catch (e) {}
    }
    return false;
  })()`;
}

/**
 * Manages the per-project "Neemo browser" windows.
 *
 * Each window hosts simulator.html (toolbar + docked DevTools) with two
 * <webview>s: the project page and a Chromium DevTools frontend. The page runs
 * exactly like it would in Chrome — no Node integration, no injected scripts.
 * Network traffic and console output are recorded through the Chrome DevTools
 * Protocol (webContents.debugger), which is attached before the first
 * navigation so nothing is missed.
 */
export class ChromiumBrowserManager {
  private static sessions = new Map<string, SimSession>();
  private static loadCounters = new Map<string, number>();
  private static configuredPartitions = new Set<string>();
  private static ipcRegistered = false;
  private static sessionListeners = new Set<(info: BrowserSessionInfo) => void>();
  private static startProjectHandler: ((projectId: string) => Promise<unknown>) | null = null;
  private static getMainWindow: (() => BrowserWindow | null) | null = null;
  private static approvalResolver:
    | ((approvalId: string, approved: boolean, alwaysAllowScope?: 'tool' | 'tool_package' | 'tool_project') => boolean)
    | null = null;

  public static setApprovalResolver(
    resolver: (approvalId: string, approved: boolean, alwaysAllowScope?: 'tool' | 'tool_package' | 'tool_project') => boolean
  ): void {
    this.approvalResolver = resolver;
  }

  public static notifyApprovalRequested(req: AgentApprovalRequest): void {
    const projectId = req.projectId ?? (req.deviceId.startsWith('desktop-browser:') ? req.deviceId.slice('desktop-browser:'.length) : undefined);
    const targetSession = projectId ? this.sessions.get(projectId) : undefined;
    if (targetSession && !targetSession.window.isDestroyed()) {
      targetSession.window.webContents.send(SIM_CHANNELS.MCP_APPROVAL, { kind: 'requested', request: req });
    }
  }

  public static notifyApprovalResolved(approvalId: string): void {
    for (const s of this.sessions.values()) {
      if (!s.window.isDestroyed()) {
        s.window.webContents.send(SIM_CHANNELS.MCP_APPROVAL, { kind: 'resolved', approvalId });
      }
    }
  }

  public static init(opts: {
    startProject: (projectId: string) => Promise<unknown>;
    getMainWindow: () => BrowserWindow | null;
  }): void {
    this.startProjectHandler = opts.startProject;
    this.getMainWindow = opts.getMainWindow;
    this.registerIpc();

    // Live counters shown in each browser's toolbar.
    NetworkTracker.onBatch(entries => {
      const touched = new Set(entries.map(e => e.projectId));
      touched.forEach(id => this.scheduleStats(id));
    });
    ConsoleService.onBatch(entries => {
      const touched = new Set(entries.map(e => e.projectId));
      touched.forEach(id => this.scheduleStats(id));
    });
    NetworkTracker.onCleared(projectId => (projectId ? this.scheduleStats(projectId) : this.sessions.forEach(s => this.scheduleStats(s.projectId))));
    ConsoleService.onCleared(projectId => (projectId ? this.scheduleStats(projectId) : this.sessions.forEach(s => this.scheduleStats(s.projectId))));
    DownloadManager.onChange(projectId => {
      const s = this.sessions.get(projectId);
      if (!s || s.window.isDestroyed()) return;
      const items = DownloadManager.list(projectId);
      s.window.webContents.send(SIM_CHANNELS.DOWNLOADS, items);
      // Taskbar progress, like Chrome: overall progress of running downloads.
      const running = items.filter(d => d.state === 'progressing' || d.state === 'paused');
      const sized = running.filter(d => d.totalBytes > 0);
      const total = sized.reduce((n, d) => n + d.totalBytes, 0);
      const progress = !running.length ? -1 : total ? sized.reduce((n, d) => n + d.receivedBytes, 0) / total : 2;
      const paused = running.length > 0 && running.every(d => d.state === 'paused');
      s.window.setProgressBar(progress, { mode: paused ? 'paused' : progress === 2 ? 'indeterminate' : 'normal' });
    });

    // "System" theme follows Windows' light/dark setting live.
    nativeTheme.on('updated', () => {
      if (StorageService.getSettings().theme === 'system') this.applyTheme('system');
    });
  }

  public static onSessionChanged(cb: (info: BrowserSessionInfo) => void): () => void {
    this.sessionListeners.add(cb);
    return () => this.sessionListeners.delete(cb);
  }

  public static getSessions(): BrowserSessionInfo[] {
    return Array.from(this.sessions.values()).map(s => this.describe(s));
  }

  private static describe(s: SimSession): BrowserSessionInfo {
    return {
      projectId: s.projectId,
      open: !s.window.isDestroyed(),
      attached: !!s.recorder,
      url: s.currentUrl
    };
  }

  private static emitSession(s: SimSession, closed = false): void {
    const info = closed ? { projectId: s.projectId, open: false, attached: false } : this.describe(s);
    for (const l of this.sessionListeners) {
      try {
        l(info);
      } catch {
        /* ignore */
      }
    }
  }

  // ---------------------------------------------------------------- windows

  public static async openBrowser(
    projectId: string,
    url: string,
    projectName?: string,
    opts: { focus?: boolean } = {}
  ): Promise<BrowserWindow> {
    const focus = opts.focus ?? true;
    const existing = this.sessions.get(projectId);
    if (existing && !existing.window.isDestroyed()) {
      // Only navigate when the target origin changed (e.g. a new port);
      // otherwise keep whatever route the user is on.
      if (url && originOf(url) !== originOf(existing.currentUrl || existing.initialUrl)) {
        existing.initialUrl = url;
        existing.port = portOf(url) || existing.port;
        this.sendCommand(projectId, { type: 'navigate', url });
      }
      if (focus) {
        if (existing.window.isMinimized()) existing.window.restore();
        existing.window.show();
        existing.window.focus();
      }
      return existing.window;
    }

    const project = StorageService.getProjects().find(p => p.id === projectId);
    const name = projectName || project?.customDisplayName || project?.name || 'Application';
    let port = project?.allocatedPort || project?.preferredPort || project?.configuredPort || 0;
    try {
      port = Number(new URL(url).port) || port;
    } catch {
      /* ignore */
    }
    const partition = `persist:project-${projectId || 'default'}`;
    this.configurePartition(partition, projectId);

    const light = isLightTheme(StorageService.getSettings().theme);

    const fit = fitWindow({ width: 1440, height: 920 });
    const win = new BrowserWindow({
      width: fit.width,
      height: fit.height,
      x: fit.x,
      y: fit.y,
      minWidth: 720,
      minHeight: 480,
      title: `${name} — Neemo Browser`,
      icon: this.resolveIcon(),
      backgroundColor: windowBackground('browser', light),
      show: false,
      autoHideMenuBar: true,
      // The toolbar is the title bar and draws its own window buttons (see window-chrome.ts).
      titleBarStyle: 'hidden',
      webPreferences: {
        preload: path.join(__dirname, '../preload/simulator.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        webviewTag: true,
        spellcheck: false,
        backgroundThrottling: false,
        additionalArguments: [`--neemo-theme=${light ? 'light' : 'dark'}`]
      }
    });
    win.setMenu(null);
    trackWindowState(win);
    // Mouse back / forward buttons (Windows app commands) step the page's history, also over the page and DevTools.
    win.on('app-command', (_e, command) => {
      const type = command === 'browser-backward' ? 'back' : command === 'browser-forward' ? 'forward' : null;
      if (type && !win.isDestroyed()) win.webContents.send(SIM_CHANNELS.COMMAND, { type });
    });

    const s: SimSession = {
      projectId,
      projectName: name,
      window: win,
      initialUrl: url,
      port,
      partition,
      light,
      cdpListeners: new Set(),
      cdpStyleSheets: new Map(),
      reloadWatchdog: new ReloadWatchdog(),
      popups: new Set()
    };
    this.sessions.set(projectId, s);
    this.createDevToolsView(s);

    win.once('ready-to-show', () => {
      // On a screen smaller than the default size the window opens maximized (see fitWindow).
      if (fit.maximize) win.maximize();
      if (focus) {
        win.show();
        win.focus();
      } else {
        win.showInactive();
      }
    });

    // Lock down the guest pages: no preload, no Node — behave exactly like Chrome.
    win.webContents.on('will-attach-webview', (_event, prefs, params) => {
      delete (prefs as any).preload;
      delete (prefs as any).preloadURL;
      prefs.nodeIntegration = false;
      prefs.nodeIntegrationInSubFrames = false;
      prefs.contextIsolation = true;
      prefs.backgroundThrottling = false;
      if (params.partition === partition) prefs.sandbox = true;
      if (params.src && !/^(about:blank|https?:)/i.test(params.src)) params.src = 'about:blank';
    });
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    win.on('closed', () => {
      if (s.statsTimer) clearTimeout(s.statsTimer);
      s.reloadWatchdog.cancel();
      this.detach(s);
      this.destroyDevToolsView(s);
      for (const popup of s.popups) if (!popup.isDestroyed()) popup.destroy();
      s.popups.clear();
      this.sessions.delete(projectId);
      this.emitSession(s, true);
    });

    const devUrl = process.env.VITE_DEV_SERVER_URL;
    if (devUrl) {
      const target = new URL('simulator.html', devUrl);
      target.searchParams.set('projectId', projectId);
      await win.loadURL(target.toString());
    } else {
      await win.loadFile(path.join(__dirname, '../../dist/simulator.html'), { query: { projectId } });
    }
    this.emitSession(s);
    return win;
  }

  private static resolveIcon(): string | undefined {
    const candidates = [
      path.join(process.resourcesPath || '', 'neemo.png'),
      path.join(__dirname, '../../neemo.png'),
      path.join(app.getAppPath(), 'neemo.png'),
      path.join(process.cwd(), 'neemo.png')
    ];
    return candidates.find(p => {
      try {
        return fs.existsSync(p);
      } catch {
        return false;
      }
    });
  }

  private static configurePartition(partition: string, projectId: string): void {
    if (this.configuredPartitions.has(partition)) return;
    this.configuredPartitions.add(partition);
    const ses = session.fromPartition(partition);
    // Downloads from the page (and its popups) go to the download manager.
    DownloadManager.track(ses, projectId);
    // Present a plain Chrome user agent (drop the Electron/app tokens) so apps
    // behave exactly as they do in Chrome.
    const appToken = new RegExp(`\\s${app.getName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\/\\S+`, 'i');
    const ua = ses.getUserAgent().replace(/\sElectron\/\S+/i, '').replace(appToken, '');
    ses.setUserAgent(ua);
  }

  public static async openDevTools(projectId: string, panel?: 'console' | 'network'): Promise<boolean> {
    let s = this.sessions.get(projectId);
    if (!s || s.window.isDestroyed()) {
      const project = StorageService.getProjects().find(p => p.id === projectId);
      const port = project?.allocatedPort || project?.preferredPort || project?.configuredPort;
      if (!port) return false;
      await this.openBrowser(projectId, `http://localhost:${port}/`, project?.customDisplayName || project?.name);
      s = this.sessions.get(projectId);
    }
    if (!s) return false;
    s.window.show();
    s.window.focus();
    this.sendCommand(projectId, { type: 'show-devtools', panel });
    return true;
  }

  /**
   * Closes a project's Neemo browser and the windows its page opened. `force` skips the
   * page's "Leave site?" guard: used when the project stopped (the server is gone, so
   * nothing on the page can be saved) and when Neemo quits (a prompt on a window nobody
   * is looking at would keep Neemo running in the background).
   */
  public static closeBrowser(projectId: string, force = false): void {
    const s = this.sessions.get(projectId);
    if (!s || s.window.isDestroyed()) return;
    if (force) s.window.destroy();
    else s.window.close();
  }

  /** Closes every Neemo browser window without prompts (Neemo is quitting). */
  public static closeAll(): void {
    for (const id of Array.from(this.sessions.keys())) this.closeBrowser(id, true);
  }

  public static isBrowserOpen(projectId: string): boolean {
    const s = this.sessions.get(projectId);
    return !!s && !s.window.isDestroyed();
  }

  /**
   * Returns a unified CDP + console/network target handle for Neemo's desktop browser
   * tab belonging to `projectId` (waiting briefly if the browser just opened).
   */
  public static async getCdpTarget(projectId: string, waitMs = 10_000): Promise<DesktopBrowserTarget> {
    const deadline = Date.now() + waitMs;
    let s = this.sessions.get(projectId);
    if (!s || s.window.isDestroyed()) {
      throw new ProtocolError(
        `Neemo desktop browser is not open for project "${projectId}". Call open_project_browser first.`
      );
    }

    while (Date.now() < deadline) {
      s = this.sessions.get(projectId);
      if (!s || s.window.isDestroyed()) {
        throw new ProtocolError(`Neemo desktop browser for project "${projectId}" closed.`);
      }
      if (s.page && !s.page.isDestroyed() && s.page.debugger.isAttached()) {
        break;
      }
      await new Promise(r => setTimeout(r, 50));
    }

    s = this.sessions.get(projectId);
    const page = s?.page;
    if (!s || s.window.isDestroyed() || !page || page.isDestroyed()) {
      throw new ProtocolError(`Neemo desktop browser page for project "${projectId}" is not ready.`);
    }
    if (!page.debugger.isAttached()) {
      await this.attachDebugger(s);
    }
    if (!page.debugger.isAttached()) {
      throw new ProtocolError(`CDP debugger is not attached for project "${projectId}".`);
    }

    const sessionRef = s;
    return {
      projectId,
      supportsNativeInput: true,
      isMinimized: () => sessionRef.window.isDestroyed() || sessionRef.window.isMinimized(),
      capturePageFast: async (opts?: { readonly format?: 'png' | 'jpeg'; readonly quality?: number }) => {
        if (sessionRef.window.isDestroyed() || page.isDestroyed()) {
          throw new ProtocolError(`Neemo desktop browser for project "${projectId}" is closed.`);
        }
        const image = await page.capturePage();
        if (image.isEmpty()) {
          throw new ProtocolError('The desktop browser page returned an empty capture.');
        }
        const size = image.getSize();
        const format = opts?.format === 'jpeg' ? 'jpeg' : 'png';
        const buf =
          format === 'jpeg'
            ? image.toJPEG(Math.max(40, Math.min(95, Math.round(opts?.quality ?? 80))))
            : image.toPNG();
        return {
          dataBase64: buf.toString('base64'),
          mimeType: format === 'jpeg' ? ('image/jpeg' as const) : ('image/png' as const),
          widthPx: size.width,
          heightPx: size.height
        };
      },
      sendCommand: async <T = any>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (sessionRef.window.isDestroyed() || page.isDestroyed()) {
          throw new ProtocolError(`Neemo desktop browser for project "${projectId}" is closed.`);
        }
        if (!page.debugger.isAttached()) {
          await this.attachDebugger(sessionRef);
        }
        return (await page.debugger.sendCommand(method, params)) as T;
      },
      pointAt: (req: AgentPointerRequest) => this.showAgent(projectId, req),
      onCdpEvent: (listener: (method: string, params: any) => void) => {
        sessionRef.cdpListeners.add(listener);
        return () => sessionRef.cdpListeners.delete(listener);
      },
      ensureDomAndCss: async () => {
        if (!page.debugger.isAttached()) {
          await this.attachDebugger(sessionRef);
        }
        if (!sessionRef.domAgentEnabled) {
          await page.debugger.sendCommand('DOM.enable').catch(() => undefined);
          sessionRef.domAgentEnabled = true;
        }
        if (!sessionRef.cssAgentEnabled) {
          await page.debugger.sendCommand('CSS.enable').catch(() => undefined);
          sessionRef.cssAgentEnabled = true;
        }
      },
      getStyleSheetUrls: () => sessionRef.cdpStyleSheets,
      getConsoleLogs: (limit = 100) => {
        ConsoleService.flush();
        return ConsoleService.get(projectId).slice(-limit);
      },
      getNetworkRequests: (limit = 100) => {
        NetworkTracker.flush();
        return NetworkTracker.getRequests(projectId).slice(-limit);
      },
      getNetworkDetails: async (requestId: string) => await NetworkTracker.getDetails(projectId, requestId),
      getUrl: () => {
        try {
          return page.isDestroyed() ? sessionRef.currentUrl || '' : page.getURL();
        } catch {
          return sessionRef.currentUrl || '';
        }
      }
    };
  }

  public static reloadBrowser(projectId: string): void {
    this.sendCommand(projectId, { type: 'reload' });
  }

  /** The dev server reported a finished (re)build. */
  public static notifyProjectRebuilt(projectId: string): void {
    this.sendCommand(projectId, { type: 'server-rebuilt' });
  }

  /**
   * The dev server says it told its pages to reload. Live-reload sockets do
   * drop messages (a socket that died while the window was in the
   * background, a rebuild racing a reconnect), so if the page hasn't started
   * reloading after a short grace period, reload it. `onReloaded` runs when
   * Neemo had to step in.
   */
  public static expectPageReload(projectId: string, onReloaded?: () => void): void {
    const s = this.sessions.get(projectId);
    if (!s || s.window.isDestroyed() || !s.page || s.page.isDestroyed()) return;
    s.reloadWatchdog.expectReload(() => {
      const page = s.page;
      if (s.window.isDestroyed() || !page || page.isDestroyed()) return;
      // Only for the project's own dev server — not if the user browsed elsewhere.
      let url = '';
      try {
        url = page.getURL();
      } catch {
        return;
      }
      if (!/^https?:/i.test(url) || !isLocalHost(new URL(url).hostname) || (s.port && portOf(url) !== s.port)) return;
      onReloaded?.();
      this.sendCommand(projectId, { type: 'reload' });
    });
  }

  /** Neemo's theme changed: restyle the app window's caption buttons and every Neemo browser window. */
  public static applyTheme(theme: ThemeSetting): void {
    const light = isLightTheme(theme);
    applyWindowChrome(this.getMainWindow?.(), 'app', light);
    for (const s of this.sessions.values()) {
      if (s.window.isDestroyed()) continue;
      s.light = light;
      applyWindowChrome(s.window, 'browser', light);
      s.devtoolsView?.setBackgroundColor(light ? '#ffffff' : '#282828');
      s.window.webContents.send(SIM_CHANNELS.THEME, theme);
    }
  }

  public static notifyProjectStatus(project: ProjectMetadata): void {
    const s = this.sessions.get(project.id);
    if (!s || s.window.isDestroyed()) return;
    s.window.webContents.send(SIM_CHANNELS.PROJECT, {
      status: project.status,
      port: project.allocatedPort || project.preferredPort || project.configuredPort,
      name: project.customDisplayName || project.name
    });
  }

  /**
   * Show an MCP agent's cursor and bubble over the project's page. With a target point it resolves once
   * the cursor has arrived, so the user sees the spot before the action lands. The glide time follows
   * the distance (short hops are quick), and there is no wait at all while the window can't be seen.
   */
  public static async showAgent(projectId: string, req: AgentPointerRequest): Promise<void> {
    const s = this.sessions.get(projectId);
    if (!s || s.window.isDestroyed()) return;
    let durationMs = 0;
    if (req.x !== undefined && req.y !== undefined) {
      durationMs = agentGlideMs(s.agentPointer, req.x, req.y);
      s.agentPointer = { x: req.x, y: req.y };
    }
    this.sendCommand(projectId, { type: 'agent-pointer', ...req, durationMs });
    if (durationMs && s.window.isVisible() && !s.window.isMinimized()) {
      await new Promise(r => setTimeout(r, durationMs));
    }
  }

  private static sendCommand(projectId: string, cmd: SimCommand): void {
    const s = this.sessions.get(projectId);
    if (!s || s.window.isDestroyed()) return;
    s.window.webContents.send(SIM_CHANNELS.COMMAND, cmd);
  }

  // ------------------------------------------------------------ stats push

  private static scheduleStats(projectId: string): void {
    const s = this.sessions.get(projectId);
    if (!s || s.window.isDestroyed() || s.statsTimer) return;
    s.statsTimer = setTimeout(() => {
      s.statsTimer = null;
      if (s.window.isDestroyed()) return;
      const loadId = s.recorder?.currentLoadId;
      const { requests, failed } = NetworkTracker.countRequests(projectId, loadId);
      const { errors, warnings } = ConsoleService.counts(projectId, loadId);
      s.window.webContents.send(SIM_CHANNELS.STATS, { requests, failed, errors, warnings });
    }, 250);
  }

  // ------------------------------------------------------------- attaching

  private static sessionForSender(sender: WebContents): SimSession | undefined {
    for (const s of this.sessions.values()) {
      if (!s.window.isDestroyed() && s.window.webContents.id === sender.id) return s;
    }
    return undefined;
  }

  private static isGuestOf(s: SimSession, wc: WebContents | undefined): wc is WebContents {
    return !!wc && !wc.isDestroyed() && wc.hostWebContents?.id === s.window.webContents.id;
  }

  private static attachPage(s: SimSession, page: WebContents): void {
    s.page = page;
    try {
      if (typeof page.setBackgroundThrottling === 'function') {
        page.setBackgroundThrottling(false);
      }
    } catch {
      /* ignore if unsupported */
    }

    page.on('before-input-event', (event, input) => this.handleShortcut(s, event, input, 'page'));
    page.on('did-navigate', (_e, url) => {
      s.currentUrl = url;
      this.emitSession(s);
    });
    page.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) s.currentUrl = url;
    });
    page.on('did-start-navigation', (details: any, _url?: string, isInPlace?: boolean, isMainFrame?: boolean) => {
      const main = details?.isMainFrame ?? isMainFrame;
      const sameDocument = details?.isSameDocument ?? isInPlace;
      if (main && !sameDocument) s.reloadWatchdog.navigationStarted();
    });
    // A beforeunload handler (e.g. an "unsaved changes" guard) makes Electron
    // cancel the reload or navigation silently. Chrome asks — so do we.
    page.on('will-prevent-unload', event => {
      if (s.window.isDestroyed()) return;
      const choice = dialog.showMessageBoxSync(s.window, {
        type: 'question',
        buttons: ['Leave', 'Stay'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
        title: 'Leave site?',
        message: 'Leave site?',
        detail: 'Changes you made may not be saved.'
      });
      if (choice === 0) event.preventDefault();
    });
    // Ctrl+wheel: Electron only reports the request; the browser UI applies the zoom step.
    page.on('zoom-changed', (_event, direction) => this.sendCommand(s.projectId, { type: 'zoom', action: direction === 'in' ? 'in' : 'out' }));
    page.on('focus', () => this.sendCommand(s.projectId, { type: 'page-focused' }));
    page.on('devtools-closed', () => {
      if (s.reattachingDevTools || s.releasingDevTools || s.window.isDestroyed()) return;
      s.devtools = undefined;
      s.window.webContents.send(SIM_CHANNELS.DEVTOOLS_CLOSED);
    });
    page.setWindowOpenHandler(({ url }) => {
      if (!/^https?:/i.test(url)) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          width: 1100,
          height: 820,
          backgroundColor: '#ffffff',
          webPreferences: { partition: s.partition, nodeIntegration: false, contextIsolation: true, sandbox: true }
        }
      };
    });
    page.on('did-create-window', child => {
      child.setMenu(null);
      s.popups.add(child);
      child.once('closed', () => s.popups.delete(child));
    });
    page.once('destroyed', () => this.detach(s));
  }

  /**
   * Mouse back / forward buttons over the page. Chromium gives them to the page
   * as buttons 3 / 4 (Windows' WM_APPCOMMAND doesn't reliably reach the window),
   * so a listener in an isolated world — invisible to the page's own scripts —
   * reports them through a CDP binding.
   */
  private static async installMouseNav(dbg: Electron.Debugger): Promise<void> {
    const source = `addEventListener('mouseup', e => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      ${MOUSE_NAV_BINDING}(e.button === 3 ? 'back' : 'forward');
    }, true);`;
    try {
      await dbg.sendCommand('Runtime.addBinding', { name: MOUSE_NAV_BINDING, executionContextName: MOUSE_NAV_WORLD });
      await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source, worldName: MOUSE_NAV_WORLD, runImmediately: true });
    } catch (err) {
      console.warn('[Neemo] Mouse back/forward buttons unavailable in the page:', err);
    }
  }

  private static async attachDebugger(s: SimSession): Promise<void> {
    const page = s.page;
    if (!page || page.isDestroyed()) return;
    const dbg = page.debugger;
    s.debuggerCleanup?.();
    try {
      if (!dbg.isAttached()) dbg.attach('1.3');
    } catch (err) {
      console.error('[Neemo] Failed to attach the DevTools protocol:', err);
      return;
    }

    // Page-load ids keep increasing across re-attaches so "latest load" stays correct.
    const projectId = s.projectId;
    const recorder = new CdpSessionRecorder(projectId, (method, params) => dbg.sendCommand(method, params), sink, {
      initialLoadId: this.loadCounters.get(projectId) || 0,
      allocateLoadId: () => {
        const next = (this.loadCounters.get(projectId) || 0) + 1;
        this.loadCounters.set(projectId, next);
        return next;
      }
    });
    s.recorder?.dispose();
    s.recorder = recorder;
    s.cdpStyleSheets.clear();
    s.domAgentEnabled = false;
    s.cssAgentEnabled = false;

    const onMessage = (_event: unknown, method: string, params: any) => {
      if (method === 'Runtime.bindingCalled' && params?.name === MOUSE_NAV_BINDING) {
        const type = params.payload === 'forward' ? 'forward' : 'back';
        if (!s.window.isDestroyed()) s.window.webContents.send(SIM_CHANNELS.COMMAND, { type });
        return;
      }
      recorder.handle(method, params);
      if (method === 'CSS.styleSheetAdded' && params?.header?.styleSheetId) {
        const h = params.header;
        const label = h.sourceURL || h.title || (h.isInline ? '<inline>' : h.origin === 'user-agent' ? '<user-agent>' : '');
        s.cdpStyleSheets.set(String(h.styleSheetId), String(label));
      } else if (method === 'CSS.styleSheetRemoved' && params?.styleSheetId) {
        s.cdpStyleSheets.delete(String(params.styleSheetId));
      } else if (method === 'DOM.documentUpdated') {
        s.cdpStyleSheets.clear();
      }
      for (const listener of s.cdpListeners) {
        try {
          listener(method, params);
        } catch {
          /* ignore */
        }
      }
    };
    const cleanup = () => {
      dbg.removeListener('message', onMessage);
      dbg.removeListener('detach', onDetach);
      recorder.dispose();
      if (s.recorder === recorder) s.recorder = undefined;
      if (s.debuggerCleanup === cleanup) s.debuggerCleanup = undefined;
    };
    const onDetach = (_event: unknown, reason: string) => {
      console.log(`[Neemo] DevTools protocol detached from ${s.projectName}: ${reason}`);
      cleanup();
      NetworkTracker.setBodyFetcher(s.projectId, null);
      this.emitSession(s);
      // Re-attach unless the page went away or we detached on purpose.
      if (!s.intentionalDetach && reason !== 'target closed' && !page.isDestroyed() && !s.window.isDestroyed()) {
        setTimeout(() => this.attachDebugger(s).catch(() => undefined), 300);
      }
    };
    s.debuggerCleanup = cleanup;
    dbg.on('message', onMessage);
    dbg.on('detach', onDetach);

    await recorder.enable();
    await this.installMouseNav(dbg);
    NetworkTracker.setBodyFetcher(s.projectId, requestId => recorder.fetchResponseBody(requestId));
    this.emitSession(s);
  }

  // --------------------------------------------------------- DevTools view

  /**
   * DevTools lives in a native WebContentsView laid over the simulator's
   * DevTools pane (a frontend inside a <webview> only gets a stub
   * connection). The simulator page reports the pane's bounds.
   */
  private static createDevToolsView(s: SimSession): WebContentsView {
    const view = new WebContentsView();
    view.setBackgroundColor(s.light ? '#ffffff' : '#282828');
    view.setVisible(false);
    s.window.contentView.addChildView(view);
    s.devtoolsView = view;
    view.webContents.on('before-input-event', (event, input) => this.handleShortcut(s, event, input, 'devtools'));
    if (s.devtoolsBounds) this.applyDevToolsBounds(s);
    return view;
  }

  private static destroyDevToolsView(s: SimSession): void {
    const view = s.devtoolsView;
    s.devtoolsView = undefined;
    s.devtools = undefined;
    if (!view) return;
    try {
      if (!s.window.isDestroyed()) s.window.contentView.removeChildView(view);
    } catch {
      /* window already gone */
    }
    try {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    } catch {
      /* ignore */
    }
  }

  private static applyDevToolsBounds(s: SimSession): void {
    const view = s.devtoolsView;
    const b = s.devtoolsBounds;
    if (!view || !b || s.window.isDestroyed()) return;
    const visible = b.visible && b.width >= 2 && b.height >= 2;
    if (visible) {
      view.setBounds({ x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) });
    }
    view.setVisible(visible);
  }

  /** Open DevTools in the native view (re-creating the view if DevTools was closed). */
  private static async ensureDevTools(s: SimSession): Promise<boolean> {
    const page = s.page;
    if (!page || page.isDestroyed()) return false;
    if (s.devtools && !s.devtools.isDestroyed() && page.isDevToolsOpened()) return true;
    // A WebContents that already hosted a DevTools frontend cannot be reused.
    if (!s.devtoolsView || s.devtoolsView.webContents.isDestroyed() || s.devtoolsView.webContents.getURL()) {
      this.destroyDevToolsView(s);
      this.createDevToolsView(s);
    }
    return this.attachDevToolsFrontend(s, s.devtoolsView!.webContents);
  }

  /**
   * Point the page's DevTools at the given WebContents. Resolves once the
   * frontend is attached, so it records the page from the first request.
   */
  private static async attachDevToolsFrontend(s: SimSession, devtools: WebContents): Promise<boolean> {
    const page = s.page;
    if (!page || page.isDestroyed() || devtools.isDestroyed()) return false;
    s.reattachingDevTools = true;
    try {
      const opened = new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 5000);
        page.once('devtools-opened', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      if (page.isDevToolsOpened()) page.closeDevTools();
      page.setDevToolsWebContents(devtools);
      page.openDevTools();
      s.devtools = devtools;
      await opened;
      // Wait until the frontend has created its page target with a Network
      // model (i.e. sent Network.enable) so it records the very first request.
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && !devtools.isDestroyed()) {
        try {
          if (await devtools.executeJavaScript(DEVTOOLS_READY_SCRIPT, true)) break;
        } catch {
          /* frontend still booting */
        }
        await new Promise(r => setTimeout(r, 100));
      }
      await new Promise(r => setTimeout(r, 150));
      return true;
    } catch (err) {
      console.error('[Neemo] Failed to dock DevTools:', err);
      return false;
    } finally {
      s.reattachingDevTools = false;
    }
  }

  private static detach(s: SimSession): void {
    s.intentionalDetach = true;
    s.debuggerCleanup?.();
    s.recorder = undefined;
    NetworkTracker.setBodyFetcher(s.projectId, null);
    try {
      if (s.page && !s.page.isDestroyed() && s.page.debugger.isAttached()) s.page.debugger.detach();
    } catch {
      /* ignore */
    }
  }

  private static handleShortcut(s: SimSession, event: Electron.Event, input: Input, source: 'page' | 'devtools'): void {
    if (input.type !== 'keyDown') return;
    const key = input.key;
    const ctrl = input.control || input.meta;
    let cmd: SimCommand | null = null;

    if (key === 'F12' || (ctrl && input.shift && key.toLowerCase() === 'i')) cmd = { type: 'toggle-devtools' };
    else if (source === 'page' && ctrl && input.shift && key.toLowerCase() === 'j') cmd = { type: 'show-devtools', panel: 'console' };
    else if (source === 'page' && (key === 'F5' || (ctrl && key.toLowerCase() === 'r'))) {
      cmd = { type: input.shift || (ctrl && key === 'F5') ? 'hard-reload' : 'reload' };
    } else if (source === 'page' && ctrl && key.toLowerCase() === 'l') cmd = { type: 'focus-address' };
    // Find in page (DevTools keeps its own Ctrl+F search).
    else if (source === 'page' && ctrl && !input.shift && !input.alt && key.toLowerCase() === 'f') cmd = { type: 'find' };
    else if (source === 'page' && key === 'F3') cmd = { type: 'find-next', forward: !input.shift };
    else if (source === 'page' && ctrl && !input.shift && key.toLowerCase() === 'j') cmd = { type: 'downloads' };
    else if (source === 'page' && input.alt && key === 'ArrowLeft') cmd = { type: 'back' };
    else if (source === 'page' && input.alt && key === 'ArrowRight') cmd = { type: 'forward' };
    // Zoom steps live in the browser UI (Chrome's levels, remembered per project).
    else if (source === 'page' && ctrl && (key === '=' || key === '+')) cmd = { type: 'zoom', action: 'in' };
    else if (source === 'page' && ctrl && (key === '-' || key === '_')) cmd = { type: 'zoom', action: 'out' };
    else if (source === 'page' && ctrl && key === '0') cmd = { type: 'zoom', action: 'reset' };

    if (cmd) {
      event.preventDefault();
      if (!s.window.isDestroyed()) s.window.webContents.send(SIM_CHANNELS.COMMAND, cmd);
    }
  }

  // ------------------------------------------------------------------- IPC

  private static registerIpc(): void {
    if (this.ipcRegistered) return;
    this.ipcRegistered = true;

    ipcMain.handle(SIM_CHANNELS.GET_CONFIG, event => {
      const s = this.sessionForSender(event.sender);
      if (!s) return null;
      const project = StorageService.getProjects().find(p => p.id === s.projectId);
      const settings = StorageService.getSettings();
      return {
        projectId: s.projectId,
        projectName: s.projectName,
        initialUrl: s.initialUrl,
        port: s.port,
        partition: s.partition,
        status: project?.status || 'stopped',
        theme: settings.theme || 'dark'
      };
    });

    ipcMain.handle(SIM_CHANNELS.ATTACH, async (event, args: { pageId: number; devtools?: boolean }) => {
      const s = this.sessionForSender(event.sender);
      if (!s) return { ok: false, error: 'Unknown browser window' };
      const page = allWebContents.fromId(args?.pageId);
      if (!this.isGuestOf(s, page)) return { ok: false, error: 'Invalid page' };
      this.attachPage(s, page);
      // Order matters: Electron detaches webContents.debugger whenever DevTools
      // opens on the same page. Open DevTools first, then attach our protocol
      // session, and only then does the simulator load the page — so both
      // DevTools and Neemo see every request from the very first one.
      // With DevTools collapsed it isn't loaded at all (it costs a whole
      // renderer); opening it later goes through ATTACH_DEVTOOLS.
      if (args?.devtools !== false) await this.ensureDevTools(s);
      await this.attachDebugger(s);
      return { ok: !!s.recorder };
    });

    ipcMain.on(SIM_CHANNELS.DEVTOOLS_BOUNDS, (event, bounds: SimSession['devtoolsBounds']) => {
      const s = this.sessionForSender(event.sender);
      if (!s || !bounds) return;
      s.devtoolsBounds = bounds;
      this.applyDevToolsBounds(s);
    });

    ipcMain.handle(SIM_CHANNELS.ATTACH_DEVTOOLS, async event => {
      const s = this.sessionForSender(event.sender);
      if (!s || !s.page || s.page.isDestroyed()) return false;
      if (s.devtools && !s.devtools.isDestroyed() && s.page.isDevToolsOpened()) return true;
      // Re-opening DevTools would knock our session off: detach on purpose,
      // open DevTools, then re-attach right away.
      s.intentionalDetach = true;
      s.debuggerCleanup?.();
      try {
        if (s.page && !s.page.isDestroyed() && s.page.debugger.isAttached()) s.page.debugger.detach();
      } catch {
        /* ignore */
      }
      const ok = await this.ensureDevTools(s);
      s.intentionalDetach = false;
      await this.attachDebugger(s);
      return ok;
    });

    // DevTools stayed collapsed: close its frontend so its renderer process
    // exits (like closing DevTools with F12 in Chrome). The page's
    // devtools-closed event tells the simulator to re-create it on open.
    ipcMain.handle(SIM_CHANNELS.RELEASE_DEVTOOLS, async event => {
      const s = this.sessionForSender(event.sender);
      if (!s || s.reattachingDevTools) return false;
      const page = s.page;
      s.releasingDevTools = true;
      try {
        if (page && !page.isDestroyed() && page.isDevToolsOpened()) page.closeDevTools();
      } catch {
        /* already closed */
      }
      this.destroyDevToolsView(s);
      setTimeout(() => (s.releasingDevTools = false), 1000);
      return true;
    });

    ipcMain.handle(SIM_CHANNELS.SHOW_DEVTOOLS_PANEL, async (event, panel: string) => {
      const s = this.sessionForSender(event.sender);
      const devtools = s?.devtools;
      if (!devtools || devtools.isDestroyed() || !/^[a-z]+$/.test(panel)) return false;
      // The frontend may still be booting right after it was docked.
      for (let attempt = 0; attempt < 12; attempt++) {
        try {
          if (await devtools.executeJavaScript(showPanelScript(panel), true)) return true;
        } catch {
          /* frontend not ready yet */
        }
        await new Promise(r => setTimeout(r, 250));
        if (devtools.isDestroyed()) return false;
      }
      return false;
    });

    // The toolbar's dark/light switch changes Neemo's theme everywhere.
    ipcMain.handle(SIM_CHANNELS.SET_THEME, (_event, theme: ThemeSetting) => {
      if (theme !== 'dark' && theme !== 'light' && theme !== 'system') return null;
      const updated = StorageService.updateSettings({ theme });
      this.applyTheme(theme);
      const main = this.getMainWindow?.();
      if (main && !main.isDestroyed()) main.webContents.send(IPC_CHANNELS.EVENT_SETTINGS_CHANGED, updated);
      return theme;
    });

    ipcMain.handle(SIM_CHANNELS.DOWNLOADS_LIST, event => {
      const s = this.sessionForSender(event.sender);
      if (!s) return { items: [], directory: '' };
      return { items: DownloadManager.list(s.projectId, true), directory: DownloadManager.directory() };
    });

    ipcMain.handle(SIM_CHANNELS.DOWNLOADS_ACTION, async (event, args: { action: DownloadAction; id?: string }) => {
      const s = this.sessionForSender(event.sender);
      if (!s || !args?.action) return { ok: false, error: 'Unknown browser window' };
      return DownloadManager.act(s.projectId, args.action, args.id, s.window);
    });

    ipcMain.handle(SIM_CHANNELS.CAPTURE_PAGE, async event => {
      const s = this.sessionForSender(event.sender);
      if (!s?.page || s.page.isDestroyed()) return { ok: false, error: 'The page is not loaded' };
      try {
        const image = await s.page.capturePage();
        if (image.isEmpty()) return { ok: false, error: 'The page has nothing to capture yet' };
        // DevTools is a separate native view, so it is captured on its own; the simulator puts the two together.
        const view = s.devtoolsView;
        const dt = s.devtoolsBounds?.visible && view && !view.webContents.isDestroyed() ? await view.webContents.capturePage() : null;
        return { ok: true, dataUrl: image.toDataURL(), devtoolsDataUrl: dt && !dt.isEmpty() ? dt.toDataURL() : undefined, url: s.page.getURL() };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });

    ipcMain.handle(SIM_CHANNELS.COPY_IMAGE, (_event, dataUrl: string) => {
      const image = typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,') ? nativeImage.createFromDataURL(dataUrl) : null;
      if (!image || image.isEmpty()) return false;
      clipboard.writeImage(image);
      return true;
    });

    ipcMain.handle(SIM_CHANNELS.SAVE_IMAGE, async (event, args: { dataUrl: string; name?: string }) => {
      const s = this.sessionForSender(event.sender);
      const prefix = 'data:image/png;base64,';
      if (!s || typeof args?.dataUrl !== 'string' || !args.dataUrl.startsWith(prefix)) return { ok: false };
      const safe = String(args.name || 'screenshot').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
      const result = await dialog.showSaveDialog(s.window, {
        title: 'Save screenshot',
        defaultPath: path.join(app.getPath('pictures'), `${safe}.png`),
        filters: [{ name: 'PNG image', extensions: ['png'] }]
      });
      if (result.canceled || !result.filePath) return { ok: false, canceled: true };
      await fs.promises.writeFile(result.filePath, Buffer.from(args.dataUrl.slice(prefix.length), 'base64'));
      return { ok: true, path: result.filePath };
    });

    ipcMain.handle(SIM_CHANNELS.OPEN_EXTERNAL, async (_event, url: string) => {
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) await shell.openExternal(url);
    });

    ipcMain.handle(SIM_CHANNELS.PROBE, (_event, url: string) => probeUrl(url));

    ipcMain.handle(SIM_CHANNELS.START_PROJECT, async event => {
      const s = this.sessionForSender(event.sender);
      if (!s || !this.startProjectHandler) return { success: false, error: 'Unavailable' };
      return this.startProjectHandler(s.projectId);
    });

    ipcMain.handle(SIM_CHANNELS.FOCUS_MAIN, () => {
      const win = this.getMainWindow?.();
      if (win && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
    });

    ipcMain.handle(
      SIM_CHANNELS.RESOLVE_APPROVAL,
      (
        _event,
        args: { approvalId?: string; approved?: boolean; alwaysAllowScope?: 'tool' | 'tool_package' | 'tool_project' }
      ) => {
        if (!args?.approvalId || !this.approvalResolver) return false;
        return this.approvalResolver(args.approvalId, Boolean(args.approved), args.alwaysAllowScope);
      }
    );
  }
}

/** Resolve true as soon as anything answers HTTP on the URL's origin. */
export function probeUrl(url: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise(resolve => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      resolve(false);
      return;
    }
    if (!/^https?:$/.test(target.protocol)) {
      resolve(false);
      return;
    }
    const mod = target.protocol === 'https:' ? https : http;
    const req = mod.request(
      {
        hostname: target.hostname.replace(/^\[|\]$/g, ''),
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: '/',
        method: 'GET',
        timeout: timeoutMs,
        rejectUnauthorized: !isLocalHost(target.hostname),
        headers: { 'User-Agent': 'Neemo-Probe/1.0', Accept: '*/*' }
      },
      res => {
        res.resume();
        res.destroy();
        resolve(true);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

export { isLocalHost };
