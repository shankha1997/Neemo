import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../shared/ipc-events';
import { exposeWindowControls } from './window-controls';
import {
  ProjectMetadata,
  ProjectOverrideConfig,
  AppSettings,
  PortForwardEntry,
  TunnelStatus,
  StartupStatus,
  LogEntry,
  NetworkRequestEntry,
  NetworkEntryDetails,
  ConsoleEntry,
  PageLoadInfo,
  BrowserSessionInfo,
  PortConnectionInfo,
  HttpPingResult,
  StartProjectResult,
  DeviceSnapshot,
  DeviceActionResult,
  EmulatorInfo,
  QrPairingSession,
  QrPairingStatus,
  DeviceRunState,
  MobileDevAction
} from '../shared/types';

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: unknown, payload: T) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const themeArg = process.argv.find(a => a.startsWith('--neemo-theme='));

export const projectHubAPI = {
  /** Theme resolved by the main process at window creation (avoids a flash). */
  initialTheme: (themeArg ? themeArg.split('=')[1] : 'dark') as 'dark' | 'light',

  // Projects
  scanProjects: (rootPath?: string): Promise<ProjectMetadata[]> => ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_SCAN, rootPath),
  getAllProjects: (): Promise<ProjectMetadata[]> => ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_GET_ALL),
  getProjectById: (id: string): Promise<ProjectMetadata | null> => ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_GET_BY_ID, id),
  startProject: (id: string, options?: { port?: number }): Promise<StartProjectResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_START, id, options),
  resolvePortConflict: (projectId: string, killExisting: boolean): Promise<StartProjectResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_RESOLVE_PORT_CONFLICT, projectId, killExisting),
  stopProject: (id: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_STOP, id),
  restartProject: (id: string): Promise<{ success: boolean; port?: number; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_RESTART, id),
  updateProjectConfig: (id: string, config: ProjectOverrideConfig): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_UPDATE_CONFIG, id, config),
  openFolder: (path: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_OPEN_FOLDER, path),
  openBrowser: (url: string, projectId?: string, useExternal?: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_OPEN_BROWSER, url, projectId, useExternal),
  openDevTools: (projectId: string, panel?: 'console' | 'network'): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_OPEN_DEVTOOLS, projectId, panel),
  openTerminal: (path: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_OPEN_TERMINAL, path),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, url),
  pingHttp: (url: string): Promise<HttpPingResult> => ipcRenderer.invoke(IPC_CHANNELS.PROJECTS_PING_HTTP, url),

  // Ports & sharing
  getPortForwards: (): Promise<PortForwardEntry[]> => ipcRenderer.invoke(IPC_CHANNELS.PORTS_GET_FORWARDS),
  startPortForward: (
    projectId: string,
    mode: 'localhost' | 'lan' | 'public' = 'localhost'
  ): Promise<{ success: boolean; entry?: PortForwardEntry; error?: string; offline?: boolean }> =>
    ipcRenderer.invoke(IPC_CHANNELS.PORTS_START_FORWARD, projectId, mode),
  stopPortForward: (projectId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.PORTS_STOP_FORWARD, projectId),
  getTunnelStatus: (refresh?: boolean): Promise<TunnelStatus> => ipcRenderer.invoke(IPC_CHANNELS.TUNNEL_GET_STATUS, refresh),
  signInTunnel: (): Promise<{ success: boolean; error?: string; offline?: boolean }> => ipcRenderer.invoke(IPC_CHANNELS.TUNNEL_SIGN_IN),
  cancelTunnelSignIn: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.TUNNEL_CANCEL_SIGN_IN),
  signOutTunnel: (): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke(IPC_CHANNELS.TUNNEL_SIGN_OUT),
  checkPortAvailability: (port: number): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.PORTS_CHECK_AVAILABILITY, port),
  findPortProcess: (port: number): Promise<{ pid: number; processName: string } | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.PORTS_FIND_PROCESS, port),
  getPortConnections: (port: number): Promise<PortConnectionInfo[]> => ipcRenderer.invoke(IPC_CHANNELS.PORTS_GET_CONNECTIONS, port),
  getActivePortAllocations: (): Promise<Record<number, string>> => ipcRenderer.invoke(IPC_CHANNELS.PORTS_GET_ACTIVE_ALLOCATIONS),
  killPortProcess: (port: number): Promise<{ success: boolean; pid?: number; processName?: string; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.PORTS_KILL_PROCESS, port),

  // Network & console captured from the Neemo browser
  getNetworkRequests: (projectId: string): Promise<NetworkRequestEntry[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.NETWORK_GET_REQUESTS, projectId),
  clearNetworkRequests: (projectId?: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.NETWORK_CLEAR_REQUESTS, projectId),
  getNetworkDetails: (projectId: string, id: string): Promise<NetworkEntryDetails> =>
    ipcRenderer.invoke(IPC_CHANNELS.NETWORK_GET_DETAILS, projectId, id),
  getPageLoads: (projectId: string): Promise<PageLoadInfo[]> => ipcRenderer.invoke(IPC_CHANNELS.NETWORK_GET_PAGE_LOADS, projectId),
  getConsole: (projectId: string): Promise<ConsoleEntry[]> => ipcRenderer.invoke(IPC_CHANNELS.CONSOLE_GET, projectId),
  clearConsole: (projectId?: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.CONSOLE_CLEAR, projectId),
  getBrowserSessions: (): Promise<BrowserSessionInfo[]> => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_GET_SESSIONS),
  /** Projects whose live network / console batches this window wants pushed. */
  watchFeeds: (watch: { network?: string[]; console?: string[] }): void => ipcRenderer.send(IPC_CHANNELS.FEEDS_WATCH, watch),

  // Settings & dialogs
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
  saveSettings: (settings: Partial<AppSettings>): Promise<AppSettings> => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SAVE, settings),
  selectDirectory: (): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.DIALOG_SELECT_DIRECTORY),
  /** Open Neemo when the user signs in to Windows. */
  getStartup: (): Promise<StartupStatus> => ipcRenderer.invoke(IPC_CHANNELS.STARTUP_GET),
  setStartup: (enabled: boolean): Promise<StartupStatus> => ipcRenderer.invoke(IPC_CHANNELS.STARTUP_SET, enabled),
  /** Tries to reach the internet for real (navigator.onLine only knows the adapter is up). */
  checkOnline: (): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.NET_CHECK_ONLINE),

  // Mobile devices (Android, through adb)
  getDevices: (): Promise<DeviceSnapshot> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_GET),
  listEmulators: (): Promise<EmulatorInfo[]> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_LIST_EMULATORS),
  launchEmulator: (name: string): Promise<DeviceActionResult> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_LAUNCH_EMULATOR, name),
  pairDevice: (address: string, code: string): Promise<DeviceActionResult> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_PAIR, address, code),
  connectDevice: (address: string): Promise<DeviceActionResult> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_CONNECT, address),
  disconnectDevice: (serial: string): Promise<DeviceActionResult> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_DISCONNECT, serial),
  enableDeviceWifi: (serial: string): Promise<DeviceActionResult> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_ENABLE_WIFI, serial),
  startQrPairing: (): Promise<QrPairingSession> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_QR_START),
  cancelQrPairing: (id?: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_QR_CANCEL, id),
  runOnDevice: (projectId: string, serial: string): Promise<DeviceActionResult> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_RUN, projectId, serial),
  cancelDeviceRun: (projectId: string): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_RUN_CANCEL, projectId),
  mobileDevAction: (projectId: string, action: MobileDevAction): Promise<DeviceActionResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.DEVICES_DEV_ACTION, projectId, action),
  getDeviceRuns: (projectId?: string): Promise<DeviceRunState[]> => ipcRenderer.invoke(IPC_CHANNELS.DEVICES_RUN_GET, projectId),

  // Terminal output
  getLogs: (projectId?: string): Promise<LogEntry[]> => ipcRenderer.invoke(IPC_CHANNELS.LOGS_GET_BY_PROJECT, projectId),
  clearLogs: (projectId?: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.LOGS_CLEAR_BY_PROJECT, projectId),
  clearAllLogs: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.LOGS_CLEAR_ALL),

  // Push events
  onProjectStatus: (cb: (project: ProjectMetadata) => void) => subscribe(IPC_CHANNELS.EVENT_PROJECT_STATUS, cb),
  onProjectLogs: (cb: (logs: LogEntry[]) => void) => subscribe(IPC_CHANNELS.EVENT_PROJECT_LOG_BATCH, cb),
  onPortForwardUpdated: (cb: (entry: PortForwardEntry) => void) => subscribe(IPC_CHANNELS.EVENT_PORT_FORWARD_UPDATED, cb),
  onTunnelStatus: (cb: (status: TunnelStatus) => void) => subscribe(IPC_CHANNELS.EVENT_TUNNEL_STATUS, cb),
  onDevicePairing: (cb: (status: QrPairingStatus) => void) => subscribe(IPC_CHANNELS.EVENT_DEVICE_PAIRING, cb),
  onDeviceRun: (cb: (state: DeviceRunState) => void) => subscribe(IPC_CHANNELS.EVENT_DEVICE_RUN, cb),
  onNetworkBatch: (cb: (entries: NetworkRequestEntry[]) => void) => subscribe(IPC_CHANNELS.EVENT_NETWORK_BATCH, cb),
  onNetworkCleared: (cb: (projectId: string | null) => void) => subscribe(IPC_CHANNELS.EVENT_NETWORK_CLEARED, cb),
  onConsoleBatch: (cb: (entries: ConsoleEntry[]) => void) => subscribe(IPC_CHANNELS.EVENT_CONSOLE_BATCH, cb),
  onPageLoad: (cb: (info: PageLoadInfo) => void) => subscribe(IPC_CHANNELS.EVENT_PAGE_LOAD, cb),
  onBrowserSession: (cb: (info: BrowserSessionInfo) => void) => subscribe(IPC_CHANNELS.EVENT_BROWSER_SESSION, cb),
  onSettingsChanged: (cb: (settings: AppSettings) => void) => subscribe(IPC_CHANNELS.EVENT_SETTINGS_CHANGED, cb),
  onScanProgress: (cb: (data: { currentPath: string; discoveredCount: number }) => void) =>
    subscribe(IPC_CHANNELS.EVENT_SCAN_PROGRESS, cb)
};

contextBridge.exposeInMainWorld('projectHubAPI', projectHubAPI);
exposeWindowControls();

export type ProjectHubAPI = typeof projectHubAPI;
