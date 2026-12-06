import { app, ipcMain, dialog, shell, net, BrowserWindow, clipboard, nativeImage } from 'electron';
import { closeMirrorPopout, initMirrorPopouts, openMirrorPopout, popoutContents, poppedOutDevices } from './mirror-popout';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { IPC_CHANNELS } from '../shared/ipc-events';
import {
  ProjectMetadata,
  ProjectOverrideConfig,
  AppSettings,
  LogEntry,
  StartProjectResult,
  MobileDevAction,
  McpToolAllowRule
} from '../shared/types';
import type {
  AndroidKeyCode,
  KeyInputCommand,
  LiveSnapshotReply,
  LogcatFilter,
  MirrorSessionConfigInput,
  ScrollInputCommand,
  SupportedIdeClient,
  TouchInputCommand
} from '../shared/mirror-types';
import { DiscoveryEngine } from './services/discovery-engine';
import { PortManager } from './services/port-manager';
import { ProcessManager } from './services/process-manager';
import { PortForwardingService } from './services/forwarding-service';
import { StorageService } from './services/storage-service';
import { ConfigManager } from './services/config-manager';
import { LoggerService } from './services/logger-service';
import { NetworkTracker } from './services/network-tracker';
import { ConsoleService } from './services/console-service';
import { ChromiumBrowserManager } from './services/chromium-browser';
import { DeviceManager } from './services/device-manager';
import { ReverseTetherService } from './services/reverse-tether-service';
import { MirrorManager } from './services/mirror/mirror-manager';
import { McpService } from './services/mcp/mcp-service';
import { isNetworkError } from './services/tunnel-cli';
import { checkInternet } from './services/connectivity';
import { getStartupStatus, setStartup } from './startup';
import { ApiClientService } from './services/api-client-service';
import { ResourceMonitor } from './services/resource-monitor';
import type { ApiRequestSpec } from '../shared/api-client';

/**
 * Start a project on its designated port. When the port is busy a conflict is
 * returned (Neemo never silently moves a project to another port) together
 * with a suggested free port the user can opt into.
 */
export async function startProjectById(
  id: string,
  options: { port?: number; onConflict?: 'fail' | 'use_suggested' | 'kill_existing' } = {}
): Promise<StartProjectResult> {
  if (!id || typeof id !== 'string') {
    return { success: false, error: 'Invalid project ID provided.' };
  }
  const projects = StorageService.getProjects();
  const stored = projects.find(p => p.id === id);
  if (!stored) return { success: false, error: `Project not found with ID ${id}` };
  const project = ConfigManager.applyOverrides([stored])[0];

  if (!fs.existsSync(project.path)) {
    return { success: false, error: `Project directory does not exist: ${project.path}` };
  }
  if (ProcessManager.isProjectRunning(project.id)) {
    return { success: false, error: `${project.name} is already running.` };
  }

  const requested = typeof options.port === 'number' && options.port > 0 && options.port <= 65535 ? options.port : undefined;
  let port = requested || project.preferredPort || project.configuredPort || 3000;
  const isFree = (await PortManager.isPortAvailable(port)) && !(await PortManager.isPortListening(port, 300));

  if (!isFree) {
    const onConflict = options.onConflict ?? 'fail';
    const procInfo = await PortManager.findProcessOnPort(port);
    const suggestedPort = await PortManager.suggestFreePort(project, port);
    const conflict = {
      hasConflict: true,
      port,
      pid: procInfo?.pid,
      processName: procInfo?.processName || 'Another process',
      projectId: project.id,
      projectName: project.customDisplayName || project.name,
      suggestedPort
    };

    if (onConflict === 'use_suggested') {
      if (!suggestedPort) {
        return {
          success: false,
          conflict,
          error: `Port ${port} is in use and no free suggested port could be found.`
        };
      }
      port = suggestedPort;
    } else if (onConflict === 'kill_existing') {
      const ownerRunning = ProcessManager.getAllRunning().find(r => r.allocatedPort === port);
      if (ownerRunning && ownerRunning.project.id !== project.id) {
        await PortForwardingService.stopForwarding(
          ownerRunning.project.id,
          `Port ${port} reassigned to ${project.customDisplayName || project.name}`
        ).catch(() => false);
        await ProcessManager.stopProject(ownerRunning.project.id, true);
        ChromiumBrowserManager.closeBrowser(ownerRunning.project.id, true);
      }

      const freedByStop = (await PortManager.isPortAvailable(port)) && !(await PortManager.isPortListening(port, 150));
      if (!freedByStop) {
        const killRes = await PortManager.killProcessOnPort(port);
        if (!killRes.success) {
          return {
            success: false,
            conflict,
            error: killRes.error || `Failed to free port ${port}.`
          };
        }
      }

      for (let i = 0; i < 10; i++) {
        if ((await PortManager.isPortAvailable(port)) && !(await PortManager.isPortListening(port, 150))) break;
        await new Promise(r => setTimeout(r, 200));
      }
      if (!(await PortManager.isPortAvailable(port)) || (await PortManager.isPortListening(port, 150))) {
        return {
          success: false,
          conflict,
          error: `Port ${port} is still in use after stopping the blocking process.`
        };
      }
    } else {
      return {
        success: false,
        conflict,
        error: `Port ${port} is in use by ${procInfo?.processName || 'another process'}${procInfo?.pid ? ` (PID ${procInfo.pid})` : ''}.`
      };
    }
  }

  PortManager.registerPort(port, project.id);
  return ProcessManager.startProject(project, port);
}

export function registerIpcHandlers(mainWindow: BrowserWindow): void {
  const send = (channel: string, payload: unknown) => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
    // Popped-out Device Mirror windows need the mirror and MCP pushes too.
    if (channel.startsWith('event:mirror') || channel.startsWith('event:mcp')) {
      for (const wc of popoutContents()) wc.send(channel, payload);
    }
  };
  initMirrorPopouts(() => (mainWindow.isDestroyed() ? null : mainWindow));

  ChromiumBrowserManager.init({
    startProject: id => startProjectById(id),
    getMainWindow: () => (mainWindow.isDestroyed() ? null : mainWindow)
  });

  MirrorManager.init({
    getMainWindow: () => (mainWindow.isDestroyed() ? null : mainWindow)
  });

  McpService.setProjectStarter((id, options) => startProjectById(id, options));

  // ------------------------------------------------------------ push events

  ProcessManager.onStatusChange((project: ProjectMetadata) => {
    send(IPC_CHANNELS.EVENT_PROJECT_STATUS, project);
    ChromiumBrowserManager.notifyProjectStatus(project);
  });

  // Dev servers can print hundreds of lines per second: coalesce them.
  let pendingLogs: LogEntry[] = [];
  let logTimer: ReturnType<typeof setTimeout> | null = null;
  ProcessManager.onLog(log => {
    pendingLogs.push(log);
    if (!logTimer) {
      logTimer = setTimeout(() => {
        logTimer = null;
        const batch = pendingLogs;
        pendingLogs = [];
        send(IPC_CHANNELS.EVENT_PROJECT_LOG_BATCH, batch);
      }, 80);
    }
  });

  PortForwardingService.onForwardChanged(entry => send(IPC_CHANNELS.EVENT_PORT_FORWARD_UPDATED, entry));
  PortForwardingService.onTunnelStatus(status => send(IPC_CHANNELS.EVENT_TUNNEL_STATUS, status));
  DeviceManager.onPairingStatus(status => send(IPC_CHANNELS.EVENT_DEVICE_PAIRING, status));
  DeviceManager.onRunChange(state => send(IPC_CHANNELS.EVENT_DEVICE_RUN, state));
  ReverseTetherService.onStatusChanged(status => send(IPC_CHANNELS.EVENT_REVERSE_TETHER_STATUS, status));

  MirrorManager.onStateChanged(state => send(IPC_CHANNELS.EVENT_MIRROR_STATE, state));
  MirrorManager.onMetrics(metrics => send(IPC_CHANNELS.EVENT_MIRROR_METRICS, metrics));
  MirrorManager.onClipboardFromDevice(payload => send(IPC_CHANNELS.EVENT_MIRROR_CLIPBOARD, payload));
  MirrorManager.onLogcat(payload => send(IPC_CHANNELS.EVENT_MIRROR_LOGCAT, payload));

  McpService.onToolInvocation(record => send(IPC_CHANNELS.EVENT_MCP_INVOCATION, record));
  McpService.onVisualEffect(effect => send(IPC_CHANNELS.EVENT_MCP_VISUAL_EFFECT, effect));
  McpService.onApprovalRequested(req => send(IPC_CHANNELS.EVENT_MCP_APPROVAL_REQUESTED, req));
  McpService.onApprovalResolved(payload => send(IPC_CHANNELS.EVENT_MCP_APPROVAL_RESOLVED, payload));
  McpService.onPolicyChanged(policy => send(IPC_CHANNELS.EVENT_MCP_POLICY_CHANGED, policy));
  McpService.onStatusChanged(status => send(IPC_CHANNELS.EVENT_MCP_STATUS, status));
  McpService.onProjectsUpdated(projects => send(IPC_CHANNELS.EVENT_PROJECTS_UPDATED, projects));
  // Network / console batches only go to the app window for projects it is
  // showing (it says which via FEEDS_WATCH). A page making hundreds of
  // requests no longer costs the app window anything while it shows
  // something else; it reads the history when it starts showing the project.
  const watched = { network: new Set<string>(), console: new Set<string>() };
  ipcMain.on(IPC_CHANNELS.FEEDS_WATCH, (event, w: { network?: unknown; console?: unknown }) => {
    if (mainWindow.isDestroyed() || event.sender.id !== mainWindow.webContents.id || !w) return;
    const ids = (v: unknown) => new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    if (w.network !== undefined) watched.network = ids(w.network);
    if (w.console !== undefined) watched.console = ids(w.console);
  });
  // A reloaded window starts watching nothing until it says otherwise.
  mainWindow.webContents.on('did-start-navigation', (details: any, _url?: string, isInPlace?: boolean, isMainFrame?: boolean) => {
    const main = details?.isMainFrame ?? isMainFrame;
    const sameDocument = details?.isSameDocument ?? isInPlace;
    if (main && !sameDocument) {
      watched.network.clear();
      watched.console.clear();
      ResourceMonitor.setWatching(mainWindow.webContents.id, false);
    }
  });
  const pushWatched = <T extends { projectId: string }>(channel: string, set: Set<string>, entries: T[]) => {
    if (!set.size) return;
    const wanted = entries.filter(e => set.has(e.projectId));
    if (wanted.length) send(channel, wanted);
  };

  NetworkTracker.onBatch(entries => pushWatched(IPC_CHANNELS.EVENT_NETWORK_BATCH, watched.network, entries));
  NetworkTracker.onCleared(projectId => send(IPC_CHANNELS.EVENT_NETWORK_CLEARED, projectId ?? null));
  NetworkTracker.onPageLoad(info => send(IPC_CHANNELS.EVENT_PAGE_LOAD, info));
  ConsoleService.onBatch(entries => pushWatched(IPC_CHANNELS.EVENT_CONSOLE_BATCH, watched.console, entries));
  ChromiumBrowserManager.onSessionChanged(info => send(IPC_CHANNELS.EVENT_BROWSER_SESSION, info));

  // Detect processes started outside Neemo (e.g. `ng serve` in a terminal)
  // and keep their status in sync. Each check runs netstat, so the pace
  // follows what the user can see: fast while a Neemo window has focus,
  // slower while Neemo is only visible, slowest while it is minimized — and
  // an immediate check when focus comes back.
  const POLL_FOCUSED_MS = 2000;
  const POLL_VISIBLE_MS = 5000;
  const POLL_HIDDEN_MS = 15000;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let polling = false;
  let lastPollAt = 0;

  const pollDelay = (): number => {
    const windows = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
    if (windows.some(w => w.isFocused())) return POLL_FOCUSED_MS;
    if (windows.some(w => w.isVisible() && !w.isMinimized())) return POLL_VISIBLE_MS;
    return POLL_HIDDEN_MS;
  };
  const schedulePoll = (delay: number) => {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = mainWindow.isDestroyed() ? null : setTimeout(runPoll, delay);
  };
  const runPoll = async () => {
    pollTimer = null;
    if (mainWindow.isDestroyed()) return;
    if (!polling) {
      polling = true;
      try {
        await syncExternalProjects();
      } finally {
        polling = false;
        lastPollAt = Date.now();
      }
    }
    schedulePoll(pollDelay());
  };
  app.on('browser-window-focus', () => {
    if (!polling && Date.now() - lastPollAt > 1000) schedulePoll(120);
  });
  mainWindow.on('closed', () => {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  });

  async function syncExternalProjects(): Promise<void> {
    try {
      const projects = StorageService.getProjects();
      const external = projects.filter(p => !ProcessManager.isProjectRunning(p.id));
      // Nothing that could be running outside Neemo: skip netstat entirely.
      if (!external.some(p => p.allocatedPort || p.preferredPort || p.configuredPort)) return;
      const listeningPorts = await PortManager.getAllListeningPorts();
      // Several projects can share a default port: only the real owner is marked running.
      const owners = await PortManager.resolveListeningProjects(external, listeningPorts, ProcessManager.getNeemoPorts());
      // A server that just appeared (or was replaced) gets its real start time.
      const appeared = external.filter(p => {
        const owner = owners.get(p.id);
        return owner && (p.status !== 'running' || p.pid !== owner.pid);
      });
      const startTimes = appeared.length ? await PortManager.getProcessStartTimes(appeared.map(p => owners.get(p.id)!.pid)) : new Map<number, number>();
      let hasChanges = false;

      for (const p of external) {
        if (ProcessManager.isProjectRunning(p.id)) continue;
        const owner = owners.get(p.id);
        if (owner) {
          if (p.status !== 'running' || p.pid !== owner.pid || p.allocatedPort !== owner.port) {
            if (p.status !== 'running' || p.pid !== owner.pid) p.lastStarted = startTimes.get(owner.pid) ?? Date.now();
            p.status = 'running';
            p.allocatedPort = owner.port;
            p.pid = owner.pid;
            hasChanges = true;
            send(IPC_CHANNELS.EVENT_PROJECT_STATUS, ConfigManager.applyOverrides([p])[0]);
            ChromiumBrowserManager.notifyProjectStatus(p);
          }
        } else if (p.status === 'running') {
          p.status = 'stopped';
          p.pid = null;
          p.allocatedPort = null;
          hasChanges = true;
          send(IPC_CHANNELS.EVENT_PROJECT_STATUS, p);
          ChromiumBrowserManager.notifyProjectStatus(p);
        }
      }

      if (hasChanges) StorageService.setProjects(projects);
    } catch {
      /* netstat hiccup — try again on the next tick */
    }
  }
  schedulePoll(POLL_FOCUSED_MS);

  // --------------------------------------------------------------- projects

  ipcMain.handle(IPC_CHANNELS.PROJECTS_SCAN, async (_event, rootPath?: string) => {
    const settings = StorageService.getSettings();
    const targetDir = rootPath || settings.activeRootDirectory;
    if (!targetDir) return [];

    // One progress message per directory visited would flood the renderer:
    // a few updates per second read just as well.
    let lastProgressAt = 0;
    const discovered = await DiscoveryEngine.scan(targetDir, settings.maxScanDepth, progress => {
      const now = Date.now();
      if (now - lastProgressAt < 150) return;
      lastProgressAt = now;
      send(IPC_CHANNELS.EVENT_SCAN_PROGRESS, progress);
    });

    const withOverrides = ConfigManager.applyOverrides(discovered);
    const synced = await ProcessManager.syncLiveProcesses(withOverrides);
    StorageService.setProjects(synced);

    if (rootPath) {
      StorageService.updateSettings({
        rootDirectories: settings.rootDirectories.includes(rootPath)
          ? settings.rootDirectories
          : [...settings.rootDirectories, rootPath],
        activeRootDirectory: rootPath
      });
    }
    return synced;
  });

  ipcMain.handle(IPC_CHANNELS.PROJECTS_GET_ALL, async () => {
    let projects = StorageService.getProjects();
    // Filter out legacy class libraries if present from earlier scans
    projects = projects.filter(p => {
      if (p.framework === 'dotnet' && p.path) {
        const base = p.path.split(/[\\/]/).pop() || '';
        if (/\.(Domain|Foundation|Infrastructure|Logic|Proxy|Repository)$/i.test(base)) return false;
      }
      return true;
    });
    projects = await ProcessManager.syncLiveProcesses(projects);
    StorageService.setProjects(projects);
    return ConfigManager.applyOverrides(projects);
  });

  ipcMain.handle(IPC_CHANNELS.PROJECTS_GET_BY_ID, async (_event, id: string) => {
    if (!id || typeof id !== 'string') return null;
    const found = StorageService.getProjects().find(p => p.id === id);
    return found ? ConfigManager.applyOverrides([found])[0] : null;
  });

  ipcMain.handle(
    IPC_CHANNELS.PROJECTS_START,
    async (_event, id: string, options?: { port?: number; onConflict?: 'fail' | 'use_suggested' | 'kill_existing' }) =>
      startProjectById(id, options || {})
  );

  ipcMain.handle(IPC_CHANNELS.PROJECTS_RESOLVE_PORT_CONFLICT, async (_event, projectId: string, killExisting: boolean) => {
    if (!projectId || typeof projectId !== 'string') return { success: false, error: 'Invalid project ID.' };
    const project = StorageService.getProjects().find(p => p.id === projectId);
    if (!project) return { success: false, error: `Project not found with ID ${projectId}` };
    const designatedPort = ConfigManager.applyOverrides([project])[0].preferredPort || project.configuredPort || 3000;

    if (!killExisting) {
      // Adopt the process that is already serving this port.
      const procInfo = await PortManager.findProcessOnPort(designatedPort);
      const startedAt = procInfo?.pid ? (await PortManager.getProcessStartTimes([procInfo.pid])).get(procInfo.pid) : undefined;
      project.status = 'running';
      project.allocatedPort = designatedPort;
      project.pid = procInfo?.pid || null;
      project.lastStarted = startedAt ?? Date.now();
      project.lastUsed = Date.now();
      PortManager.registerPort(designatedPort, project.id);
      StorageService.updateProject(project);
      send(IPC_CHANNELS.EVENT_PROJECT_STATUS, project);
      ChromiumBrowserManager.notifyProjectStatus(project);
      return { success: true, port: designatedPort, pid: project.pid };
    }

    const killRes = await PortManager.killProcessOnPort(designatedPort);
    if (!killRes.success) {
      return { success: false, error: killRes.error || `Failed to free port ${designatedPort}.` };
    }
    // Give the OS a moment to release the socket.
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 200));
      if (await PortManager.isPortAvailable(designatedPort)) break;
    }
    if (!(await PortManager.isPortAvailable(designatedPort))) {
      return { success: false, error: `Port ${designatedPort} is still in use. Close the application using it and try again.` };
    }
    PortManager.registerPort(designatedPort, project.id);
    return ProcessManager.startProject(project, designatedPort);
  });

  ipcMain.handle(IPC_CHANNELS.PROJECTS_STOP, async (_event, id: string) => {
    if (!id || typeof id !== 'string') return { success: false, error: 'Invalid ID' };
    const success = await ProcessManager.stopProject(id);
    // The page can't work without its server: close the project's Neemo browser too.
    // (Restart and "stop the other process and start" keep it open: it reconnects.)
    ChromiumBrowserManager.closeBrowser(id, true);
    return { success };
  });

  ipcMain.handle(IPC_CHANNELS.PROJECTS_RESTART, async (_event, id: string) => {
    if (!id || typeof id !== 'string') return { success: false, error: 'Invalid ID' };
    return ProcessManager.restartProject(id);
  });

  ipcMain.handle(IPC_CHANNELS.PROJECTS_UPDATE_CONFIG, async (_event, id: string, config: ProjectOverrideConfig) => {
    if (!id || typeof id !== 'string') return false;
    ConfigManager.setProjectOverride(id, config);
    return true;
  });

  ipcMain.handle(IPC_CHANNELS.PROJECTS_OPEN_FOLDER, async (_event, dirPath: string) => {
    if (dirPath && typeof dirPath === 'string') await shell.openPath(dirPath);
  });

  ipcMain.handle(IPC_CHANNELS.PROJECTS_OPEN_BROWSER, async (_event, url: string, projectId?: string, useExternal = false) => {
    if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
    if (useExternal) await shell.openExternal(url);
    else await ChromiumBrowserManager.openBrowser(projectId || 'default', url);
  });

  ipcMain.handle(IPC_CHANNELS.PROJECTS_OPEN_DEVTOOLS, async (_event, projectId: string, panel?: 'console' | 'network') => {
    if (!projectId || typeof projectId !== 'string') return false;
    return ChromiumBrowserManager.openDevTools(projectId, panel);
  });

  ipcMain.handle(IPC_CHANNELS.PROJECTS_OPEN_TERMINAL, async (_event, dirPath: string) => {
    if (!dirPath || typeof dirPath !== 'string' || !fs.existsSync(dirPath)) return;
    if (process.platform === 'win32') {
      // detached gives cmd.exe its own console window; no shell string parsing.
      const child = spawn('cmd.exe', [], { cwd: dirPath, detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      spawn('open', ['-a', 'Terminal', dirPath], { detached: true, stdio: 'ignore' }).unref();
    }
  });

  ipcMain.handle(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, async (_event, url: string) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) await shell.openExternal(url);
  });

  // ------------------------------------------------------------------ ports

  ipcMain.handle(IPC_CHANNELS.PORTS_GET_FORWARDS, async () => PortForwardingService.getAllForwards());

  // Public links and the GitHub sign-in need the internet. `offline: true` on a
  // failed result tells the app to show its offline screen, not the raw error.
  const NO_INTERNET = { success: false, offline: true, error: 'No internet connection.' };
  const flagOffline = <T extends { success: boolean; error?: string }>(res: T): T & { offline?: boolean } =>
    !res.success && isNetworkError(res.error) ? { ...res, offline: true } : res;

  ipcMain.handle(IPC_CHANNELS.PORTS_START_FORWARD, async (_event, projectId: string, mode: 'localhost' | 'lan' | 'public' = 'localhost') => {
    if (!projectId || typeof projectId !== 'string') return { success: false, error: 'Invalid project ID for port forward.' };
    if (mode !== 'public') return PortForwardingService.startForwarding(projectId, mode);
    // No adapter connected: don't make the user wait for the CLI to time out.
    if (!net.isOnline()) return NO_INTERNET;
    return flagOffline(await PortForwardingService.startForwarding(projectId, mode, { waitForSignIn: true }));
  });

  ipcMain.handle(IPC_CHANNELS.PORTS_STOP_FORWARD, async (_event, projectId: string) => {
    if (!projectId || typeof projectId !== 'string') return { success: false, error: 'Invalid project ID.' };
    const success = await PortForwardingService.stopForwarding(projectId, 'User requested');
    return { success };
  });

  // ---------------------------------------------------------- mobile devices

  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  ipcMain.handle(IPC_CHANNELS.DEVICES_GET, async () => DeviceManager.getSnapshot());
  ipcMain.handle(IPC_CHANNELS.DEVICES_LIST_EMULATORS, async () => DeviceManager.listEmulators());
  ipcMain.handle(IPC_CHANNELS.DEVICES_LAUNCH_EMULATOR, async (_event, name: string) => DeviceManager.launchEmulator(str(name)));
  ipcMain.handle(IPC_CHANNELS.DEVICES_PAIR, async (_event, address: string, code: string) => DeviceManager.pairWithCode(str(address), str(code)));
  ipcMain.handle(IPC_CHANNELS.DEVICES_CONNECT, async (_event, address: string) => DeviceManager.connect(str(address)));
  ipcMain.handle(IPC_CHANNELS.DEVICES_DISCONNECT, async (_event, serial: string) => DeviceManager.disconnect(str(serial)));
  ipcMain.handle(IPC_CHANNELS.DEVICES_ENABLE_WIFI, async (_event, serial: string) => DeviceManager.enableWifi(str(serial)));
  ipcMain.handle(IPC_CHANNELS.DEVICES_QR_START, async () => DeviceManager.startQrPairing());
  ipcMain.handle(IPC_CHANNELS.DEVICES_QR_CANCEL, async (_event, id?: string) => DeviceManager.cancelQrPairing(str(id) || undefined));
  ipcMain.handle(IPC_CHANNELS.DEVICES_RUN, async (_event, projectId: string, serial: string) => DeviceManager.runOnDevice(str(projectId), str(serial)));
  ipcMain.handle(IPC_CHANNELS.DEVICES_RUN_CANCEL, async (_event, projectId: string) => DeviceManager.cancelRun(str(projectId)));
  ipcMain.handle(IPC_CHANNELS.DEVICES_DEV_ACTION, async (_event, projectId: string, action: MobileDevAction) => DeviceManager.devAction(str(projectId), action));
  ipcMain.handle(IPC_CHANNELS.DEVICES_RUN_GET, async (_event, projectId?: string) => DeviceManager.getRuns(str(projectId) || undefined));
  ipcMain.handle(IPC_CHANNELS.DEVICES_REVERSE_TETHER_START, async (_event, deviceId: string, port?: number) => {
    try {
      const result = await ReverseTetherService.start(str(deviceId), typeof port === 'number' ? port : undefined);
      return { success: true, ...result };
    } catch (err) {
      return {
        success: false,
        deviceId: str(deviceId),
        error: err instanceof Error ? err.message : String(err)
      };
    }
  });
  ipcMain.handle(IPC_CHANNELS.DEVICES_REVERSE_TETHER_STOP, async (_event, deviceId: string) => {
    try {
      return await ReverseTetherService.stop(str(deviceId));
    } catch (err) {
      return {
        success: false,
        deviceId: str(deviceId),
        stopped: false,
        restoredProxy: null,
        proxyStopped: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  });
  ipcMain.handle(IPC_CHANNELS.DEVICES_REVERSE_TETHER_STATUS, async (_event, deviceId?: string) =>
    ReverseTetherService.getStatus(str(deviceId) || undefined)
  );

  // ------------------------------------------------ device mirror & embedded mcp

  ipcMain.handle(IPC_CHANNELS.MIRROR_START, async (event, config: MirrorSessionConfigInput) =>
    MirrorManager.startMirroring(config, event.sender)
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_STOP, async (_event, deviceId: string) =>
    MirrorManager.stopMirroring(str(deviceId))
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_ATTACH_PORT, async (event, deviceId: string) =>
    MirrorManager.attachPortToSender(str(deviceId), event.sender)
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_BITRATE, async (_event, deviceId: string, bitrateMbps: number) =>
    MirrorManager.reconfigureBitrate(str(deviceId), Number(bitrateMbps) || 8)
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_KEYFRAME, async (_event, deviceId: string) =>
    MirrorManager.requestKeyFrame(str(deviceId))
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_SCREENSHOT, async (_event, deviceId: string) =>
    MirrorManager.captureScreenshot(str(deviceId))
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_GET_SESSIONS, async () => MirrorManager.getSessions());
  ipcMain.handle(IPC_CHANNELS.MIRROR_DEVICE_DETAILS, async (_event, deviceId: string) =>
    MirrorManager.getDeviceDetails(str(deviceId))
  );
  ipcMain.on(IPC_CHANNELS.MIRROR_LIVE_SNAPSHOT_REPLY, (_event, reply: LiveSnapshotReply) => {
    MirrorManager.handleSnapshotReply(reply);
  });
  ipcMain.on(IPC_CHANNELS.MIRROR_INPUT_TOUCH, (_event, cmd: TouchInputCommand) => {
    MirrorManager.sendTouch(cmd);
  });
  ipcMain.on(IPC_CHANNELS.MIRROR_INPUT_SCROLL, (_event, cmd: ScrollInputCommand) => {
    MirrorManager.sendScroll(cmd);
  });
  ipcMain.on(IPC_CHANNELS.MIRROR_INPUT_KEY, (_event, cmd: KeyInputCommand) => {
    MirrorManager.sendKey(cmd);
  });
  ipcMain.handle(IPC_CHANNELS.MIRROR_ANDROID_KEY, async (_event, deviceId: string, key: AndroidKeyCode) =>
    MirrorManager.pressAndroidKey(str(deviceId), key)
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_ROTATE, async (_event, deviceId: string) =>
    MirrorManager.rotateDevice(str(deviceId))
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_EXPAND_NOTIFICATIONS, async (_event, deviceId: string) =>
    MirrorManager.expandNotifications(str(deviceId))
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_CLIPBOARD_TO_DEVICE, async (_event, deviceId: string, text: string, paste = false) =>
    MirrorManager.syncClipboardToDevice(str(deviceId), str(text), Boolean(paste))
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_INSTALL_APK, async (_event, deviceId: string, localPath: string) => {
    if (!localPath || !fs.existsSync(localPath)) {
      throw new Error(`APK file not found: ${localPath}`);
    }
    return MirrorManager.installApk(str(deviceId), localPath);
  });
  ipcMain.handle(IPC_CHANNELS.MIRROR_PUSH_FILE, async (_event, deviceId: string, localPath: string, remotePath: string) => {
    if (!localPath || !fs.existsSync(localPath)) {
      throw new Error(`Local file not found: ${localPath}`);
    }
    return MirrorManager.pushFile(str(deviceId), localPath, str(remotePath));
  });
  ipcMain.handle(IPC_CHANNELS.MIRROR_PULL_FILE, async (_event, deviceId: string, remotePath: string) => {
    const remote = str(remotePath);
    const saveRes = await dialog.showSaveDialog(mainWindow, {
      title: 'Save Pulled Device File',
      defaultPath: path.basename(remote) || 'pulled-file'
    });
    if (saveRes.canceled || !saveRes.filePath) return { canceled: true };
    const result = await MirrorManager.pullFile(str(deviceId), remote, saveRes.filePath);
    return { canceled: false, result };
  });
  ipcMain.handle(
    IPC_CHANNELS.MIRROR_SAVE_BINARY,
    async (
      _event,
      payload: {
        readonly defaultName: string;
        readonly filters?: Array<{ name: string; extensions: string[] }>;
        readonly data: Uint8Array;
      }
    ) => {
      const saveRes = await dialog.showSaveDialog(mainWindow, {
        title: 'Save Mirror Capture',
        defaultPath: payload.defaultName || 'capture.bin',
        ...(payload.filters ? { filters: payload.filters } : {})
      });
      if (saveRes.canceled || !saveRes.filePath) return { canceled: true };
      await fs.promises.writeFile(saveRes.filePath, Buffer.from(payload.data));
      return { canceled: false, path: saveRes.filePath };
    }
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_LOGCAT_READ, async (_event, deviceId: string, filter?: LogcatFilter) =>
    MirrorManager.readLogs(str(deviceId), filter)
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_LOGCAT_START, async (_event, deviceId: string) => {
    MirrorManager.startLogcat(str(deviceId));
  });
  ipcMain.handle(IPC_CHANNELS.MIRROR_LOGCAT_STOP, async (_event, deviceId: string) => {
    MirrorManager.stopLogcat(str(deviceId));
  });
  ipcMain.handle(IPC_CHANNELS.MIRROR_POPOUT_OPEN, async (_event, deviceId: string, title: string) =>
    openMirrorPopout(str(deviceId), str(title))
  );
  ipcMain.handle(IPC_CHANNELS.MIRROR_POPOUT_CLOSE, async (_event, deviceId: string) => closeMirrorPopout(str(deviceId)));
  ipcMain.handle(IPC_CHANNELS.MIRROR_POPOUT_LIST, async () => poppedOutDevices());
  ipcMain.handle(IPC_CHANNELS.MIRROR_COPY_IMAGE, async (_event, data: Uint8Array) => {
    const img = nativeImage.createFromBuffer(Buffer.from(data));
    if (img.isEmpty()) throw new Error('Could not read the screenshot image');
    clipboard.writeImage(img);
  });
  ipcMain.handle(IPC_CHANNELS.MIRROR_SHELL, async (_event, deviceId: string, command: string) =>
    MirrorManager.runShell(str(deviceId), str(command))
  );

  ipcMain.handle(IPC_CHANNELS.MCP_GET_STATUS, async () => McpService.getStatus());
  ipcMain.handle(
    IPC_CHANNELS.MCP_UPDATE_CONFIG,
    async (_event, patch: { enabled?: boolean; port?: number; bearerToken?: string }) => McpService.updateConfig(patch || {})
  );
  ipcMain.handle(IPC_CHANNELS.MCP_SET_PAUSED, async (_event, paused: boolean) =>
    McpService.safetyPolicy.setPaused(Boolean(paused))
  );
  ipcMain.handle(IPC_CHANNELS.MCP_SET_SENSITIVE_GATE, async (_event, enabled: boolean) =>
    McpService.safetyPolicy.setSensitiveGateEnabled(Boolean(enabled))
  );
  ipcMain.handle(IPC_CHANNELS.MCP_SET_RECORDING, async (_event, active: boolean) =>
    active ? McpService.safetyPolicy.startRecording() : McpService.safetyPolicy.stopRecording()
  );
  ipcMain.handle(IPC_CHANNELS.MCP_EXPORT_RECORDING, async (_event, format: 'json' | 'ts') => {
    const content =
      format === 'ts'
        ? McpService.safetyPolicy.exportRecordingAsTypeScript(McpService.getStatus().url)
        : McpService.safetyPolicy.exportRecordingAsJson();
    const saveRes = await dialog.showSaveDialog(mainWindow, {
      title: format === 'ts' ? 'Export Replay Script' : 'Export Action Recording',
      defaultPath: format === 'ts' ? 'neemo-replay.ts' : 'neemo-actions.json',
      filters: [{ name: format === 'ts' ? 'TypeScript' : 'JSON', extensions: [format === 'ts' ? 'ts' : 'json'] }]
    });
    if (saveRes.canceled || !saveRes.filePath) {
      return { canceled: true, content };
    }
    await fs.promises.writeFile(saveRes.filePath, content, 'utf8');
    return { canceled: false, path: saveRes.filePath, content };
  });
  ipcMain.handle(IPC_CHANNELS.MCP_CLEAR_RECORDS, async () => {
    McpService.clearRecords();
  });
  ipcMain.handle(IPC_CHANNELS.MCP_GET_RECORDS, async () => McpService.getRecords());
  ipcMain.handle(
    IPC_CHANNELS.MCP_RESOLVE_APPROVAL,
    async (_event, approvalId: string, approved: boolean, alwaysAllowScope?: 'tool' | 'tool_package' | 'tool_project') => {
      const ok = McpService.safetyPolicy.resolveApproval(str(approvalId), Boolean(approved), alwaysAllowScope);
      if (ok && approved && alwaysAllowScope) {
        send(IPC_CHANNELS.EVENT_SETTINGS_CHANGED, StorageService.getSettings());
      }
      return ok;
    }
  );
  ipcMain.handle(
    IPC_CHANNELS.MCP_UPDATE_POLICY_SETTINGS,
    async (
      _event,
      patch: { alwaysAllowReadOnly?: boolean; allowedTools?: string[]; allowRules?: McpToolAllowRule[] }
    ) => {
      const next = McpService.updatePolicySettings(patch || {});
      send(IPC_CHANNELS.EVENT_SETTINGS_CHANGED, StorageService.getSettings());
      return next;
    }
  );
  ipcMain.handle(IPC_CHANNELS.MCP_LIST_TOOLS, async () => McpService.listTools());
  ipcMain.handle(IPC_CHANNELS.MCP_INSTALL_CURSOR_GLOBAL, async (_event, transport: 'http' | 'stdio' = 'http') =>
    McpService.installCursorGlobalConfig(transport === 'stdio' ? 'stdio' : 'http')
  );
  const validClients = new Set<SupportedIdeClient>(['antigravity', 'claude-code', 'cursor', 'grok-build', 'vscode']);
  ipcMain.handle(
    IPC_CHANNELS.MCP_INSTALL_CLIENT_GLOBAL,
    async (
      _event,
      clientId: SupportedIdeClient,
      options?: { readonly transport?: 'http' | 'stdio'; readonly mode?: 'install_if_missing' | 'sync' | 'overwrite' }
    ) => {
      if (!validClients.has(clientId)) {
        throw new Error(`Unsupported AI client: "${String(clientId)}"`);
      }
      return McpService.installClientGlobal(clientId, options);
    }
  );
  ipcMain.handle(
    IPC_CHANNELS.MCP_INSTALL_ALL_CLIENTS,
    async (
      _event,
      options?: {
        readonly transport?: 'http' | 'stdio';
        readonly mode?: 'install_if_missing' | 'sync' | 'overwrite';
        readonly onlyDetected?: boolean;
      }
    ) => McpService.installAllClients(options)
  );
  ipcMain.handle(IPC_CHANNELS.MCP_GET_CLIENT_STATUSES, async () => McpService.getClientStatuses());

  ipcMain.handle(IPC_CHANNELS.TUNNEL_GET_STATUS, async (_event, refresh?: boolean) =>
    refresh ? PortForwardingService.refreshTunnelAccount() : PortForwardingService.getTunnelStatus()
  );
  ipcMain.handle(IPC_CHANNELS.TUNNEL_SIGN_IN, async () =>
    net.isOnline() ? flagOffline(await PortForwardingService.signInTunnel()) : NO_INTERNET
  );
  ipcMain.handle(IPC_CHANNELS.TUNNEL_CANCEL_SIGN_IN, async () => PortForwardingService.cancelTunnelSignIn());
  ipcMain.handle(IPC_CHANNELS.TUNNEL_SIGN_OUT, async () => PortForwardingService.signOutTunnel());

  ipcMain.handle(IPC_CHANNELS.PORTS_CHECK_AVAILABILITY, async (_event, port: number) => {
    if (typeof port !== 'number' || port <= 0 || port > 65535) return false;
    return (await PortManager.isPortAvailable(port)) && !(await PortManager.isPortListening(port, 300));
  });

  ipcMain.handle(IPC_CHANNELS.PORTS_LIST_LISTENING, async () => {
    const ports = await PortManager.getAllListeningPorts(1500);
    const info = await PortManager.getProcessInfo([...new Set(ports.values())]);
    return [...ports].map(([port, pid]) => ({ port, pid, command: info.get(pid)?.cmd ?? '', self: pid === process.pid })).sort((a, b) => a.port - b.port);
  });

  ipcMain.handle(IPC_CHANNELS.PORTS_FIND_PROCESS, async (_event, port: number) => {
    if (typeof port !== 'number' || port <= 0 || port > 65535) return null;
    return PortManager.findProcessOnPort(port);
  });

  ipcMain.handle(IPC_CHANNELS.PORTS_KILL_PROCESS, async (_event, port: number) => {
    if (typeof port !== 'number' || port <= 0 || port > 65535) return { success: false, error: 'Invalid port' };
    return PortManager.killProcessOnPort(port);
  });

  ipcMain.handle(IPC_CHANNELS.PORTS_GET_ACTIVE_ALLOCATIONS, async () => PortManager.getActiveAllocations());

  ipcMain.handle(IPC_CHANNELS.PORTS_GET_CONNECTIONS, async (_event, port: number) => {
    if (typeof port !== 'number' || port <= 0 || port > 65535) return [];
    return PortManager.getPortConnections(port);
  });

  // HTTP endpoint tester (a request made by Neemo itself, not the browser).
  ipcMain.handle(IPC_CHANNELS.PROJECTS_PING_HTTP, async (_event, url: string) => {
    if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      return { success: false, error: 'Enter a full http:// or https:// URL', timeMs: 0 };
    }
    const start = Date.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'manual' });
      const timeMs = Date.now() - start;
      const text = await res.text();
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k] = v;
      });
      return {
        success: res.status > 0 && res.status < 500,
        statusCode: res.status,
        statusText: res.statusText,
        timeMs,
        headers,
        bodySnippet: text.slice(0, 4000)
      };
    } catch (err: any) {
      const cause = err?.cause?.code || err?.cause?.message;
      return { success: false, error: cause ? `${err.message} (${cause})` : err.message || 'Request failed', timeMs: Date.now() - start };
    }
  });

  // ---------------------------------------------------- browser capture data

  ipcMain.handle(IPC_CHANNELS.NETWORK_GET_REQUESTS, async (_event, projectId: string) => {
    if (!projectId || typeof projectId !== 'string') return [];
    NetworkTracker.flush();
    return NetworkTracker.getRequests(projectId);
  });

  ipcMain.handle(IPC_CHANNELS.NETWORK_CLEAR_REQUESTS, async (_event, projectId?: string) => {
    NetworkTracker.clearRequests(projectId);
  });

  ipcMain.handle(IPC_CHANNELS.NETWORK_GET_DETAILS, async (_event, projectId: string, id: string) => {
    if (!projectId || !id) return { id: id || '', responseBodyError: 'Invalid request' };
    return NetworkTracker.getDetails(projectId, id);
  });

  ipcMain.handle(IPC_CHANNELS.NETWORK_GET_PAGE_LOADS, async (_event, projectId: string) => {
    if (!projectId) return [];
    return NetworkTracker.getPageLoads(projectId);
  });

  ipcMain.handle(IPC_CHANNELS.CONSOLE_GET, async (_event, projectId: string) => {
    if (!projectId) return [];
    ConsoleService.flush();
    return ConsoleService.get(projectId);
  });

  ipcMain.handle(IPC_CHANNELS.CONSOLE_CLEAR, async (_event, projectId?: string) => {
    ConsoleService.clear(projectId);
  });

  ipcMain.handle(IPC_CHANNELS.BROWSER_GET_SESSIONS, async () => ChromiumBrowserManager.getSessions());

  // --------------------------------------------------------------- settings

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, async () => StorageService.getSettings());

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SAVE, async (_event, partial: Partial<AppSettings>) => {
    const updated = StorageService.updateSettings(partial);
    if (partial.theme) ChromiumBrowserManager.applyTheme(updated.theme);
    if (
      partial.mcpEnabled !== undefined ||
      partial.mcpPort !== undefined ||
      partial.mcpBearerToken !== undefined
    ) {
      void McpService.updateConfig({
        ...(partial.mcpEnabled !== undefined ? { enabled: partial.mcpEnabled } : {}),
        ...(partial.mcpPort !== undefined ? { port: partial.mcpPort } : {}),
        ...(partial.mcpBearerToken !== undefined ? { bearerToken: partial.mcpBearerToken } : {})
      });
    }
    if (
      partial.mcpAlwaysAllowReadOnly !== undefined ||
      partial.mcpAllowedTools !== undefined ||
      partial.mcpAllowRules !== undefined
    ) {
      McpService.syncPolicyFromSettings();
    }
    return updated;
  });

  ipcMain.handle(IPC_CHANNELS.STARTUP_GET, async () => getStartupStatus());
  ipcMain.handle(IPC_CHANNELS.STARTUP_SET, async (_event, enabled: boolean) => setStartup(enabled === true));

  ipcMain.handle(IPC_CHANNELS.NET_CHECK_ONLINE, async () => (net.isOnline() ? checkInternet() : false));

  // ------------------------------------------------------------ API client

  ipcMain.handle(IPC_CHANNELS.API_SEND, async (_event, sendId: string, req: ApiRequestSpec) => ApiClientService.send(String(sendId), req));
  ipcMain.handle(IPC_CHANNELS.API_CANCEL, async (_event, sendId: string) => ApiClientService.cancel(String(sendId)));
  ipcMain.handle(IPC_CHANNELS.API_PICK_FILE, async () => {
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], title: 'Choose a file to send' });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // ------------------------------------------------------- resource usage

  ResourceMonitor.onSample(snap => send(IPC_CHANNELS.EVENT_RESOURCE_SAMPLE, snap));
  ipcMain.on(IPC_CHANNELS.RESOURCES_WATCH, (event, on: boolean) => {
    const id = event.sender.id;
    ResourceMonitor.setWatching(id, on === true);
    if (on === true) event.sender.once('destroyed', () => ResourceMonitor.setWatching(id, false));
  });

  ipcMain.handle(IPC_CHANNELS.DIALOG_SELECT_DIRECTORY, async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
      title: 'Choose the folder that contains your projects'
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // ------------------------------------------------------------------- logs

  ipcMain.handle(IPC_CHANNELS.LOGS_GET_BY_PROJECT, async (_event, projectId?: string) => LoggerService.getLogs(projectId, 2000));

  ipcMain.handle(IPC_CHANNELS.LOGS_CLEAR_BY_PROJECT, async (_event, projectId?: string) => {
    LoggerService.clearLogs(projectId);
  });

  ipcMain.handle(IPC_CHANNELS.LOGS_CLEAR_ALL, async () => {
    LoggerService.clearLogs();
  });
}
