import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppSettings,
  BrowserSessionInfo,
  PortConflictInfo,
  PortForwardEntry,
  ProjectMetadata,
  ProjectOverrideConfig,
  StartProjectResult
} from '../../shared/types';
import { consoleFeed, logsFeed, networkFeed, pageLoadStore } from '../store/feeds';
import { connectivity } from '../store/connectivity';
import { forwardEvent, recordActivity, statusEvent } from '../store/activity';
import { ACCENT_VAR_NAMES, accentVars } from '../../shared/accents';
import { projectName, projectUrl } from '../lib/format';

/** 'terminal' and 'console' open the Logs tab filtered to that source. */
export type WorkspaceTab = 'overview' | 'logs' | 'terminal' | 'devices' | 'network' | 'console' | 'sharing' | 'settings';

export type ProjectFilter = 'all' | 'running' | 'stopped' | 'favorites' | 'error';

export type View =
  | { name: 'overview' }
  | { name: 'projects'; filter?: ProjectFilter }
  | { name: 'project'; projectId: string; tab: WorkspaceTab }
  | { name: 'ports' }
  | { name: 'logs'; projectId?: string }
  | { name: 'mcp' }
  | { name: 'api' }
  | { name: 'resources' }
  | { name: 'devices'; projectId?: string }
  | { name: 'settings' };

export type PendingAction = 'start' | 'stop' | 'restart';

export interface Toast {
  id: number;
  text: string;
  type: 'success' | 'error' | 'info';
  action?: { label: string; onClick: () => void };
}

const FRONTEND = new Set(['angular', 'react', 'nextjs', 'vue', 'vite', 'ionic', 'react-native']);

interface ProjectHubContextType {
  ready: boolean;
  projects: ProjectMetadata[];
  getProject: (id: string) => ProjectMetadata | undefined;
  settings: AppSettings | null;
  resolvedTheme: 'dark' | 'light';
  portForwards: PortForwardEntry[];
  browserSessions: Record<string, BrowserSessionInfo>;

  view: View;
  navigate: (view: View) => void;
  openProject: (projectId: string, tab?: WorkspaceTab) => void;
  goBack: () => void;
  goForward: () => void;
  canGoBack: boolean;

  isScanning: boolean;
  pending: Record<string, PendingAction>;
  portConflict: PortConflictInfo | null;
  setPortConflict: (c: PortConflictInfo | null) => void;
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;

  toast: (text: string, type?: Toast['type'], action?: Toast['action']) => void;
  dismissToast: (id: number) => void;

  scanProjects: (rootPath?: string, opts?: { silent?: boolean }) => Promise<void>;
  selectDirectory: () => Promise<string | null>;
  startProject: (id: string, opts?: { port?: number }) => Promise<StartProjectResult>;
  resolvePortConflict: (projectId: string, killExisting: boolean) => Promise<StartProjectResult>;
  stopProject: (id: string) => Promise<void>;
  restartProject: (id: string) => Promise<void>;
  toggleFavorite: (id: string) => Promise<void>;
  updateProjectConfig: (id: string, config: ProjectOverrideConfig) => Promise<boolean>;
  openInBrowser: (project: ProjectMetadata, opts?: { external?: boolean }) => Promise<void>;
  openDevTools: (projectId: string, panel?: 'console' | 'network') => Promise<void>;
  openFolder: (path: string) => void;
  openTerminal: (path: string) => void;
  openExternal: (url: string) => void;
  startPortForward: (projectId: string, mode: 'localhost' | 'lan' | 'public') => Promise<boolean>;
  stopPortForward: (projectId: string) => Promise<void>;
  saveSettings: (partial: Partial<AppSettings>, opts?: { silent?: boolean }) => Promise<void>;
  clearLogs: (projectId?: string) => Promise<void>;
  clearNetwork: (projectId: string) => Promise<void>;
  clearConsole: (projectId: string) => Promise<void>;
}

export type ScanProgress = { currentPath: string; discoveredCount: number };

/** The action functions: created once, so components that only act never re-render because of state changes. */
export type HubActions = Pick<
  ProjectHubContextType,
  | 'getProject'
  | 'navigate'
  | 'openProject'
  | 'goBack'
  | 'goForward'
  | 'setPortConflict'
  | 'setPaletteOpen'
  | 'toast'
  | 'dismissToast'
  | 'scanProjects'
  | 'selectDirectory'
  | 'startProject'
  | 'resolvePortConflict'
  | 'stopProject'
  | 'restartProject'
  | 'toggleFavorite'
  | 'updateProjectConfig'
  | 'openInBrowser'
  | 'openDevTools'
  | 'openFolder'
  | 'openTerminal'
  | 'openExternal'
  | 'startPortForward'
  | 'stopPortForward'
  | 'saveSettings'
  | 'clearLogs'
  | 'clearNetwork'
  | 'clearConsole'
>;

const ProjectHubContext = createContext<ProjectHubContextType | undefined>(undefined);
// Fast-changing or narrowly used state lives in its own contexts so a toast,
// a scan tick or a pending flag only re-renders what shows it.
const HubActionsContext = createContext<HubActions | undefined>(undefined);
const ToastsContext = createContext<Toast[]>([]);
const ScanProgressContext = createContext<ScanProgress | null>(null);
const PendingContext = createContext<Record<string, PendingAction>>({});

const api = () => window.projectHubAPI;

function systemTheme(): 'dark' | 'light' {
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export const ProjectHubProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [ready, setReady] = useState(false);
  const [projects, setProjects] = useState<ProjectMetadata[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [systemPref, setSystemPref] = useState<'dark' | 'light'>(systemTheme);
  const [portForwards, setPortForwards] = useState<PortForwardEntry[]>([]);
  const [browserSessions, setBrowserSessions] = useState<Record<string, BrowserSessionInfo>>({});
  // Back stack + forward stack in one state, so one update moves a view between them.
  const [nav, setNav] = useState<{ stack: View[]; future: View[] }>({ stack: [{ name: 'overview' }], future: [] });
  const history = nav.stack;
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [pending, setPending] = useState<Record<string, PendingAction>>({});
  const [portConflict, setPortConflict] = useState<PortConflictInfo | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const openWhenReady = useRef(new Set<string>());
  const toastSeq = useRef(0);

  const view = history[history.length - 1];

  // ------------------------------------------------------------ toasts

  const dismissToast = useCallback((id: number) => setToasts(prev => prev.filter(t => t.id !== id)), []);

  const toast = useCallback(
    (text: string, type: Toast['type'] = 'info', action?: Toast['action']) => {
      const id = ++toastSeq.current;
      setToasts(prev => [...prev.slice(-3), { id, text, type, action }]);
      window.setTimeout(() => dismissToast(id), type === 'error' ? 7000 : action ? 6000 : 3500);
    },
    [dismissToast]
  );

  // -------------------------------------------------------- navigation

  const navigate = useCallback((next: View) => {
    setNav(({ stack: prev, future }) => {
      const cur = prev[prev.length - 1];
      if (JSON.stringify(cur) === JSON.stringify(next)) return { stack: prev, future };
      // Switching tabs inside the same project replaces instead of stacking.
      if (cur.name === 'project' && next.name === 'project' && cur.projectId === next.projectId) {
        return { stack: [...prev.slice(0, -1), next], future };
      }
      return { stack: [...prev.slice(-30), next], future: [] };
    });
  }, []);

  const openProject = useCallback(
    (projectId: string, tab: WorkspaceTab = 'overview') => navigate({ name: 'project', projectId, tab }),
    [navigate]
  );

  const goBack = useCallback(
    () =>
      setNav(n => (n.stack.length > 1 ? { stack: n.stack.slice(0, -1), future: [n.stack[n.stack.length - 1], ...n.future] } : n)),
    []
  );
  const goForward = useCallback(
    () => setNav(n => (n.future.length ? { stack: [...n.stack, n.future[0]], future: n.future.slice(1) } : n)),
    []
  );

  // ------------------------------------------------------------- theme

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => setSystemPref(mq.matches ? 'light' : 'dark');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const resolvedTheme: 'dark' | 'light' =
    !settings || settings.theme === 'dark' ? 'dark' : settings.theme === 'light' ? 'light' : systemPref;

  const themeSettled = useRef(false);
  const settingsLoaded = !!settings;
  const accent = settings?.accent;
  useEffect(() => {
    // Until the settings load, the theme the preload painted (the saved one) stays as it is.
    if (!settingsLoaded) return;
    const root = document.documentElement;
    const first = !themeSettled.current;
    themeSettled.current = true;
    const applyAccent = () => {
      const vars = accentVars(accent, resolvedTheme);
      for (const name of ACCENT_VAR_NAMES) {
        if (vars) root.style.setProperty(name, vars[name]);
        else root.style.removeProperty(name);
      }
    };
    if (root.dataset.theme === resolvedTheme) {
      applyAccent();
      return;
    }
    const apply = () => {
      root.dataset.theme = resolvedTheme;
      applyAccent(); // the accent has a shade per theme: switch it inside the same reveal
    };
    // A theme switch reveals the new theme in a circle growing from the theme button
    // (see ::view-transition-new(root) in app.css). Never on startup, and never in a
    // hidden window: a view transition waits for the next frame, which a hidden
    // window does not draw, so the theme would not change until it is shown again.
    const animate =
      !first &&
      typeof document.startViewTransition === 'function' &&
      document.visibilityState === 'visible' &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (animate) document.startViewTransition(apply);
    else apply();
  }, [resolvedTheme, settingsLoaded, accent]);

  const reduceTransparency = !!settings?.reduceTransparency;
  useEffect(() => {
    if (reduceTransparency) document.documentElement.dataset.transparency = 'reduced';
    else delete document.documentElement.dataset.transparency;
  }, [reduceTransparency]);

  // ----------------------------------------------------------- loading

  const clearPending = useCallback((id: string) => {
    setPending(prev => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const scanProjects = useCallback(
    async (rootPath?: string, opts: { silent?: boolean } = {}) => {
      const a = api();
      if (!a) return;
      setIsScanning(true);
      setScanProgress(null);
      try {
        const results = await a.scanProjects(rootPath);
        setProjects(results);
        const s = await a.getSettings();
        setSettings(s);
        if (!opts.silent) toast(`Found ${results.length} ${results.length === 1 ? 'project' : 'projects'}`, 'success');
      } catch (err: any) {
        toast(`Scan failed: ${err?.message || err}`, 'error');
      } finally {
        setIsScanning(false);
        setScanProgress(null);
      }
    },
    [toast]
  );

  useEffect(() => {
    const a = api();
    if (!a) {
      setReady(true);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const [s, list, forwards, sessions, logs] = await Promise.all([
          a.getSettings(),
          a.getAllProjects(),
          a.getPortForwards(),
          a.getBrowserSessions(),
          a.getLogs()
        ]);
        if (cancelled) return;
        setSettings(s);
        setProjects(list);
        setPortForwards(forwards.filter(f => f.isActive));
        setBrowserSessions(Object.fromEntries(sessions.map(x => [x.projectId, x])));
        logsFeed.seedAll(logs);
        setReady(true);
        if (s.autoScanOnStartup && s.activeRootDirectory) scanProjects(undefined, { silent: true });
      } catch (err) {
        console.error('[Neemo] Failed to load initial state', err);
        setReady(true);
      }
    })();

    const offStatus = a.onProjectStatus(updated => {
      const prev = projectsRef.current.find(p => p.id === updated.id);
      recordActivity(statusEvent(prev?.status, updated));
      setProjects(list => list.map(p => (p.id === updated.id ? { ...p, ...updated } : p)));
      if (updated.status === 'running' || updated.status === 'stopped' || updated.status === 'error') clearPending(updated.id);

      const name = projectName(updated);
      if (prev && prev.status === 'starting' && updated.status === 'running') {
        const wanted = openWhenReady.current.delete(updated.id);
        const autoOpens = FRONTEND.has(updated.framework) && settingsRef.current?.openBrowserOnStart !== false;
        if (wanted && !autoOpens) a.openBrowser(projectUrl(updated), updated.id, false);
        toast(`${name} is ready on port ${updated.allocatedPort}`, 'success', {
          label: 'Open',
          onClick: () => a.openBrowser(projectUrl(updated), updated.id, false)
        });
      } else if (updated.status === 'error' && prev?.status !== 'error') {
        openWhenReady.current.delete(updated.id);
        toast(`${name} stopped unexpectedly`, 'error', {
          label: 'View output',
          onClick: () => setNav(n => ({ stack: [...n.stack, { name: 'project', projectId: updated.id, tab: 'terminal' }], future: [] }))
        });
      }
    });
    const offLogs = a.onProjectLogs(batch => logsFeed.push(batch));
    const offForward = a.onPortForwardUpdated(entry => {
      recordActivity(forwardEvent(entry));
      setPortForwards(prev => {
        const others = prev.filter(f => f.projectId !== entry.projectId);
        return entry.isActive ? [...others, entry] : others;
      });
    });
    const offNetwork = a.onNetworkBatch(batch => networkFeed.push(batch));
    const offNetworkCleared = a.onNetworkCleared(projectId => networkFeed.clear(projectId));
    const offConsole = a.onConsoleBatch(batch => consoleFeed.push(batch));
    const offPageLoad = a.onPageLoad(info => pageLoadStore.upsert(info));
    const offSession = a.onBrowserSession(info =>
      setBrowserSessions(prev => {
        const next = { ...prev };
        if (info.open) next[info.projectId] = info;
        else delete next[info.projectId];
        return next;
      })
    );
    const offScan = a.onScanProgress(p => setScanProgress(p));
    const offSettings = a.onSettingsChanged?.(s => setSettings(s));
    const offProjects = a.onProjectsUpdated?.(list => setProjects(list));

    return () => {
      offProjects?.();
      offSettings?.();
      cancelled = true;
      offStatus();
      offLogs();
      offForward();
      offNetwork();
      offNetworkCleared();
      offConsole();
      offPageLoad();
      offSession();
      offScan();
    };
  }, [clearPending, scanProjects, toast]);

  // ----------------------------------------------------------- actions

  const getProject = useCallback((id: string) => projectsRef.current.find(p => p.id === id), []);

  const selectDirectory = useCallback(async () => {
    const a = api();
    if (!a) return null;
    const dir = await a.selectDirectory();
    if (dir) await scanProjects(dir);
    return dir;
  }, [scanProjects]);

  const startProject = useCallback(
    async (id: string, opts?: { port?: number }): Promise<StartProjectResult> => {
      const a = api();
      if (!a) return { success: false, error: 'Neemo API unavailable' };
      setPending(prev => ({ ...prev, [id]: 'start' }));
      try {
        const res = await a.startProject(id, opts);
        if (!res.success) {
          clearPending(id);
          if (res.conflict) setPortConflict(res.conflict);
          else toast(res.error || 'Could not start the project', 'error');
        }
        return res;
      } catch (err: any) {
        clearPending(id);
        toast(err?.message || 'Could not start the project', 'error');
        return { success: false, error: err?.message };
      }
    },
    [clearPending, toast]
  );

  const resolvePortConflict = useCallback(
    async (projectId: string, killExisting: boolean): Promise<StartProjectResult> => {
      const a = api();
      if (!a) return { success: false };
      setPending(prev => ({ ...prev, [projectId]: 'start' }));
      const res = await a.resolvePortConflict(projectId, killExisting);
      if (res.success) {
        setPortConflict(null);
        if (!killExisting) {
          clearPending(projectId);
          toast(`Attached to the process already serving port ${res.port}`, 'success');
        }
      } else {
        clearPending(projectId);
        toast(res.error || 'Could not free the port', 'error');
      }
      return res;
    },
    [clearPending, toast]
  );

  const stopProject = useCallback(
    async (id: string) => {
      const a = api();
      if (!a) return;
      setPending(prev => ({ ...prev, [id]: 'stop' }));
      openWhenReady.current.delete(id);
      try {
        const res = await a.stopProject(id);
        if (!res.success) toast(res.error || 'Could not stop the project', 'error');
      } finally {
        clearPending(id);
      }
    },
    [clearPending, toast]
  );

  const restartProject = useCallback(
    async (id: string) => {
      const a = api();
      if (!a) return;
      setPending(prev => ({ ...prev, [id]: 'restart' }));
      const res = await a.restartProject(id);
      if (!res.success) {
        clearPending(id);
        toast(res.error || 'Could not restart the project', 'error');
      }
    },
    [clearPending, toast]
  );

  const updateProjectConfig = useCallback(async (id: string, config: ProjectOverrideConfig) => {
    const a = api();
    if (!a) return false;
    const ok = await a.updateProjectConfig(id, config);
    if (ok) {
      const list = await a.getAllProjects();
      setProjects(list);
    }
    return ok;
  }, []);

  const toggleFavorite = useCallback(
    async (id: string) => {
      const project = projectsRef.current.find(p => p.id === id);
      if (!project) return;
      const isFavorite = !project.isFavorite;
      setProjects(prev => prev.map(p => (p.id === id ? { ...p, isFavorite } : p)));
      await api()?.updateProjectConfig(id, { isFavorite });
    },
    []
  );

  const openInBrowser = useCallback(
    async (project: ProjectMetadata, opts: { external?: boolean } = {}) => {
      const a = api();
      if (!a) return;
      if (project.status === 'running' || project.status === 'starting') {
        if (project.status === 'starting' && !opts.external) {
          await a.openBrowser(projectUrl(project), project.id, false);
          return;
        }
        await a.openBrowser(projectUrl(project), project.id, !!opts.external);
        return;
      }
      openWhenReady.current.add(project.id);
      const res = await startProject(project.id);
      if (res.success) toast(`Starting ${projectName(project)} — the browser opens when it is ready`, 'info');
      else openWhenReady.current.delete(project.id);
    },
    [startProject, toast]
  );

  const openDevTools = useCallback(async (projectId: string, panel?: 'console' | 'network') => {
    const ok = await api()?.openDevTools(projectId, panel);
    if (!ok) toast('Start the project first to open its DevTools', 'info');
  }, [toast]);

  const openFolder = useCallback((path: string) => {
    api()?.openFolder(path);
  }, []);
  const openTerminal = useCallback((path: string) => {
    api()?.openTerminal(path);
  }, []);
  const openExternal = useCallback((url: string) => {
    api()?.openExternal(url);
  }, []);

  const startPortForward = useCallback(
    async (projectId: string, mode: 'localhost' | 'lan' | 'public') => {
      const a = api();
      if (!a) return false;
      // A public link needs the internet: show the offline screen, not a network error.
      if (mode === 'public' && !connectivity.isOnline()) {
        connectivity.showOffline();
        return false;
      }
      const res = await a.startPortForward(projectId, mode);
      if (res.success && res.entry) {
        const entry = res.entry;
        setPortForwards(prev => [...prev.filter(f => f.projectId !== projectId), entry]);
        toast(`Sharing on ${entry.publicUrl || entry.networkUrl || entry.localUrl}`, 'success');
        return true;
      }
      if (res.offline) {
        connectivity.reportFailure();
        connectivity.showOffline();
        return false;
      }
      toast(res.error || 'Could not start sharing', 'error');
      return false;
    },
    [toast]
  );

  const stopPortForward = useCallback(async (projectId: string) => {
    const a = api();
    if (!a) return;
    await a.stopPortForward(projectId);
    setPortForwards(prev => prev.filter(f => f.projectId !== projectId));
  }, []);

  const saveSettings = useCallback(
    async (partial: Partial<AppSettings>, opts: { silent?: boolean } = {}) => {
      const a = api();
      if (!a) return;
      const updated = await a.saveSettings(partial);
      setSettings(updated);
      if (!opts.silent) toast('Settings saved', 'success');
    },
    [toast]
  );

  const clearLogs = useCallback(async (projectId?: string) => {
    await api()?.clearLogs(projectId);
    logsFeed.clear(projectId);
  }, []);

  const clearNetwork = useCallback(async (projectId: string) => {
    // Clear locally first: clearing after the round trip could drop a batch of
    // new requests that arrived in between. Main's "cleared" event follows.
    networkFeed.clear(projectId);
    await api()?.clearNetworkRequests(projectId);
  }, []);

  const clearConsole = useCallback(async (projectId: string) => {
    await api()?.clearConsole(projectId);
    consoleFeed.clear(projectId);
  }, []);

  const value = useMemo<ProjectHubContextType>(
    () => ({
      ready,
      projects,
      getProject,
      settings,
      resolvedTheme,
      portForwards,
      browserSessions,
      view,
      navigate,
      openProject,
      goBack,
      goForward,
      canGoBack: history.length > 1,
      isScanning,
      pending,
      portConflict,
      setPortConflict,
      paletteOpen,
      setPaletteOpen,
      toast,
      dismissToast,
      scanProjects,
      selectDirectory,
      startProject,
      resolvePortConflict,
      stopProject,
      restartProject,
      toggleFavorite,
      updateProjectConfig,
      openInBrowser,
      openDevTools,
      openFolder,
      openTerminal,
      openExternal,
      startPortForward,
      stopPortForward,
      saveSettings,
      clearLogs,
      clearNetwork,
      clearConsole
    }),
    [
      ready,
      projects,
      getProject,
      settings,
      resolvedTheme,
      portForwards,
      browserSessions,
      view,
      navigate,
      openProject,
      goBack,
      goForward,
      history.length,
      isScanning,
      pending,
      portConflict,
      paletteOpen,
      toast,
      dismissToast,
      scanProjects,
      selectDirectory,
      startProject,
      resolvePortConflict,
      stopProject,
      restartProject,
      toggleFavorite,
      updateProjectConfig,
      openInBrowser,
      openDevTools,
      openFolder,
      openTerminal,
      openExternal,
      startPortForward,
      stopPortForward,
      saveSettings,
      clearLogs,
      clearNetwork,
      clearConsole
    ]
  );

  const actions = useMemo<HubActions>(
    () => ({
      getProject,
      navigate,
      openProject,
      goBack,
      goForward,
      setPortConflict,
      setPaletteOpen,
      toast,
      dismissToast,
      scanProjects,
      selectDirectory,
      startProject,
      resolvePortConflict,
      stopProject,
      restartProject,
      toggleFavorite,
      updateProjectConfig,
      openInBrowser,
      openDevTools,
      openFolder,
      openTerminal,
      openExternal,
      startPortForward,
      stopPortForward,
      saveSettings,
      clearLogs,
      clearNetwork,
      clearConsole
    }),
    [
      getProject,
      navigate,
      openProject,
      goBack,
      goForward,
      toast,
      dismissToast,
      scanProjects,
      selectDirectory,
      startProject,
      resolvePortConflict,
      stopProject,
      restartProject,
      toggleFavorite,
      updateProjectConfig,
      openInBrowser,
      openDevTools,
      openFolder,
      openTerminal,
      openExternal,
      startPortForward,
      stopPortForward,
      saveSettings,
      clearLogs,
      clearNetwork,
      clearConsole
    ]
  );

  return (
    <HubActionsContext.Provider value={actions}>
      <PendingContext.Provider value={pending}>
        <ScanProgressContext.Provider value={scanProgress}>
          <ToastsContext.Provider value={toasts}>
            <ProjectHubContext.Provider value={value}>{children}</ProjectHubContext.Provider>
          </ToastsContext.Provider>
        </ScanProgressContext.Provider>
      </PendingContext.Provider>
    </HubActionsContext.Provider>
  );
};

export const useProjectHub = () => {
  const ctx = useContext(ProjectHubContext);
  if (!ctx) throw new Error('useProjectHub must be used within a ProjectHubProvider');
  return ctx;
};

/** Stable action functions only — never re-renders the caller on state changes. */
export const useHubActions = (): HubActions => {
  const ctx = useContext(HubActionsContext);
  if (!ctx) throw new Error('useHubActions must be used within a ProjectHubProvider');
  return ctx;
};

export const useToasts = (): Toast[] => useContext(ToastsContext);

export const useScanProgress = (): ScanProgress | null => useContext(ScanProgressContext);

/** The in-flight action for one project (start / stop / restart), if any. */
export const usePendingAction = (projectId: string): PendingAction | undefined => useContext(PendingContext)[projectId];
