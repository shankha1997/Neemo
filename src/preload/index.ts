import { contextBridge, ipcRenderer, webUtils } from 'electron';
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
  StartPortForwardResult,
  DeviceSnapshot,
  DeviceActionResult,
  EmulatorInfo,
  QrPairingSession,
  QrPairingStatus,
  DeviceRunState,
  MobileDevAction,
  McpToolAllowRule,
  ReverseTetherActionResult,
  ReverseTetherStatus,
  ResourceSnapshot
} from '../shared/types';
import type { ApiRequestSpec, ApiResponse } from '../shared/api-client';
import type {
  AgentApprovalRequest,
  AgentPolicyState,
  AgentVisualEffect,
  AndroidKeyCode,
  CursorGlobalInstallResult,
  GlobalAllClientsInstallResult,
  GlobalClientDetectionStatus,
  GlobalClientInstallResult,
  KeyInputCommand,
  LiveSnapshotReply,
  LiveSnapshotRequest,
  LogcatEntry,
  LogcatFilter,
  McpServerStatus,
  McpToolInvocationRecord,
  MirrorDeviceInfo,
  MirrorSessionConfigInput,
  ScreenshotImage,
  ScrollInputCommand,
  StreamMetrics,
  StreamSessionState,
  SupportedIdeClient,
  TouchInputCommand,
  TransferResult
} from '../shared/mirror-types';

// Forward main-process MessageChannelMain video/audio ports cleanly into the page world.
ipcRenderer.on(IPC_CHANNELS.MIRROR_FRAME_PORT, (event, deviceId: string) => {
  const port = event.ports[0];
  if (!port) return;
  window.postMessage({ __neemoMirrorFramePort: true, deviceId }, '*', [port]);
});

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
  ): Promise<StartPortForwardResult> =>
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
  /** Every listening port on this machine with its process command line (empty when Windows does not share it). */
  listListeningPorts: (): Promise<{ port: number; pid: number; command: string; self: boolean }[]> => ipcRenderer.invoke(IPC_CHANNELS.PORTS_LIST_LISTENING),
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

  // API client
  apiSend: (sendId: string, request: ApiRequestSpec): Promise<ApiResponse> => ipcRenderer.invoke(IPC_CHANNELS.API_SEND, sendId, request),
  apiCancel: (sendId: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.API_CANCEL, sendId),
  apiPickFile: (): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.API_PICK_FILE),

  // Resource usage (sampled only while watched)
  watchResources: (on: boolean): void => ipcRenderer.send(IPC_CHANNELS.RESOURCES_WATCH, on),
  onResourceSample: (cb: (snap: ResourceSnapshot) => void) => subscribe(IPC_CHANNELS.EVENT_RESOURCE_SAMPLE, cb),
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
  startReverseTether: (deviceId: string, port?: number): Promise<ReverseTetherActionResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.DEVICES_REVERSE_TETHER_START, deviceId, port),
  stopReverseTether: (deviceId: string): Promise<ReverseTetherActionResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.DEVICES_REVERSE_TETHER_STOP, deviceId),
  getReverseTetherStatus: (deviceId?: string): Promise<ReverseTetherStatus> =>
    ipcRenderer.invoke(IPC_CHANNELS.DEVICES_REVERSE_TETHER_STATUS, deviceId),

  // Device Mirror
  mirrorStart: (config: MirrorSessionConfigInput): Promise<StreamSessionState> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_START, config),
  mirrorStop: (deviceId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_STOP, deviceId),
  mirrorAttachPort: (deviceId: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_ATTACH_PORT, deviceId),
  mirrorSetBitrate: (deviceId: string, bitrateMbps: number): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_BITRATE, deviceId, bitrateMbps),
  mirrorRequestKeyframe: (deviceId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_KEYFRAME, deviceId),
  mirrorScreenshot: (deviceId: string): Promise<ScreenshotImage> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_SCREENSHOT, deviceId),
  mirrorGetSessions: (): Promise<StreamSessionState[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_GET_SESSIONS),
  mirrorGetDeviceDetails: (deviceId: string): Promise<MirrorDeviceInfo> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_DEVICE_DETAILS, deviceId),
  mirrorSendTouch: (cmd: TouchInputCommand): void =>
    ipcRenderer.send(IPC_CHANNELS.MIRROR_INPUT_TOUCH, cmd),
  mirrorSendScroll: (cmd: ScrollInputCommand): void =>
    ipcRenderer.send(IPC_CHANNELS.MIRROR_INPUT_SCROLL, cmd),
  mirrorSendKey: (cmd: KeyInputCommand): void =>
    ipcRenderer.send(IPC_CHANNELS.MIRROR_INPUT_KEY, cmd),
  mirrorPressAndroidKey: (deviceId: string, key: AndroidKeyCode): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_ANDROID_KEY, deviceId, key),
  mirrorRotate: (deviceId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_ROTATE, deviceId),
  mirrorExpandNotifications: (deviceId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_EXPAND_NOTIFICATIONS, deviceId),
  mirrorClipboardToDevice: (deviceId: string, text: string, paste = false): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_CLIPBOARD_TO_DEVICE, deviceId, text, paste),
  mirrorInstallApk: (deviceId: string, localPath: string): Promise<TransferResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_INSTALL_APK, deviceId, localPath),
  mirrorPushFile: (deviceId: string, localPath: string, remotePath: string): Promise<TransferResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_PUSH_FILE, deviceId, localPath, remotePath),
  mirrorPullFile: (deviceId: string, remotePath: string): Promise<{ canceled: boolean; result?: TransferResult }> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_PULL_FILE, deviceId, remotePath),
  mirrorSaveBinary: (payload: {
    defaultName: string;
    filters?: Array<{ name: string; extensions: string[] }>;
    data: Uint8Array;
  }): Promise<{ canceled: boolean; path?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_SAVE_BINARY, payload),
  mirrorReadLogcat: (deviceId: string, filter?: LogcatFilter): Promise<readonly LogcatEntry[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_LOGCAT_READ, deviceId, filter),
  mirrorStartLogcat: (deviceId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_LOGCAT_START, deviceId),
  mirrorStopLogcat: (deviceId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_LOGCAT_STOP, deviceId),
  mirrorShell: (deviceId: string, command: string): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_SHELL, deviceId, command),
  mirrorPopOut: (deviceId: string, title: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MIRROR_POPOUT_OPEN, deviceId, title),
  mirrorClosePopOut: (deviceId: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.MIRROR_POPOUT_CLOSE, deviceId),
  mirrorGetPopOuts: (): Promise<string[]> => ipcRenderer.invoke(IPC_CHANNELS.MIRROR_POPOUT_LIST),
  mirrorCopyImage: (data: Uint8Array): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.MIRROR_COPY_IMAGE, data),
  onMirrorPopOuts: (cb: (deviceIds: string[]) => void) => subscribe(IPC_CHANNELS.EVENT_MIRROR_POPOUTS, cb),
  mirrorReplySnapshot: (reply: LiveSnapshotReply): void =>
    ipcRenderer.send(IPC_CHANNELS.MIRROR_LIVE_SNAPSHOT_REPLY, reply),
  getPathForDroppedFile: (file: File): string => webUtils.getPathForFile(file),

  // Embedded MCP server & AI Agents
  mcpGetStatus: (): Promise<McpServerStatus> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_GET_STATUS),
  mcpUpdateConfig: (patch: { enabled?: boolean; port?: number; bearerToken?: string }): Promise<McpServerStatus> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_UPDATE_CONFIG, patch),
  mcpSetPaused: (paused: boolean): Promise<AgentPolicyState> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_SET_PAUSED, paused),
  mcpSetSensitiveGate: (enabled: boolean): Promise<AgentPolicyState> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_SET_SENSITIVE_GATE, enabled),
  mcpSetRecording: (active: boolean): Promise<AgentPolicyState> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_SET_RECORDING, active),
  mcpExportRecording: (format: 'json' | 'ts'): Promise<{ canceled: boolean; path?: string; content: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_EXPORT_RECORDING, format),
  mcpClearRecords: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_CLEAR_RECORDS),
  mcpGetRecords: (): Promise<readonly McpToolInvocationRecord[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_GET_RECORDS),
  mcpResolveApproval: (
    approvalId: string,
    approved: boolean,
    alwaysAllowScope?: 'tool' | 'tool_package' | 'tool_project'
  ): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.MCP_RESOLVE_APPROVAL, approvalId, approved, alwaysAllowScope),
  mcpUpdatePolicySettings: (patch: {
    alwaysAllowReadOnly?: boolean;
    allowedTools?: string[];
    allowRules?: McpToolAllowRule[];
  }): Promise<AgentPolicyState> => ipcRenderer.invoke(IPC_CHANNELS.MCP_UPDATE_POLICY_SETTINGS, patch),
  mcpListTools: (): Promise<ReadonlyArray<{ name: string; description: string; inputSchema: unknown }>> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_LIST_TOOLS),
  mcpInstallCursorGlobal: (transport: 'http' | 'stdio' = 'http'): Promise<CursorGlobalInstallResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_INSTALL_CURSOR_GLOBAL, transport),
  mcpInstallClientGlobal: (
    clientId: SupportedIdeClient,
    options?: {
      readonly transport?: 'http' | 'stdio';
      readonly mode?: 'install_if_missing' | 'sync' | 'overwrite';
    }
  ): Promise<GlobalClientInstallResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_INSTALL_CLIENT_GLOBAL, clientId, options),
  mcpInstallAllClients: (options?: {
    readonly transport?: 'http' | 'stdio';
    readonly mode?: 'install_if_missing' | 'sync' | 'overwrite';
    readonly onlyDetected?: boolean;
  }): Promise<GlobalAllClientsInstallResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_INSTALL_ALL_CLIENTS, options),
  mcpGetClientStatuses: (): Promise<readonly GlobalClientDetectionStatus[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_GET_CLIENT_STATUSES),

  // Terminal output
  getLogs: (projectId?: string): Promise<LogEntry[]> => ipcRenderer.invoke(IPC_CHANNELS.LOGS_GET_BY_PROJECT, projectId),
  clearLogs: (projectId?: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.LOGS_CLEAR_BY_PROJECT, projectId),
  clearAllLogs: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.LOGS_CLEAR_ALL),

  // Push events
  onProjectStatus: (cb: (project: ProjectMetadata) => void) => subscribe(IPC_CHANNELS.EVENT_PROJECT_STATUS, cb),
  onProjectsUpdated: (cb: (projects: ProjectMetadata[]) => void) => subscribe(IPC_CHANNELS.EVENT_PROJECTS_UPDATED, cb),
  onProjectLogs: (cb: (logs: LogEntry[]) => void) => subscribe(IPC_CHANNELS.EVENT_PROJECT_LOG_BATCH, cb),
  onPortForwardUpdated: (cb: (entry: PortForwardEntry) => void) => subscribe(IPC_CHANNELS.EVENT_PORT_FORWARD_UPDATED, cb),
  onTunnelStatus: (cb: (status: TunnelStatus) => void) => subscribe(IPC_CHANNELS.EVENT_TUNNEL_STATUS, cb),
  onAppNavigate: (cb: (direction: 'back' | 'forward') => void) => subscribe(IPC_CHANNELS.EVENT_APP_NAVIGATE, cb),
  onDevicePairing: (cb: (status: QrPairingStatus) => void) => subscribe(IPC_CHANNELS.EVENT_DEVICE_PAIRING, cb),
  onDeviceRun: (cb: (state: DeviceRunState) => void) => subscribe(IPC_CHANNELS.EVENT_DEVICE_RUN, cb),
  onReverseTetherStatus: (cb: (status: ReverseTetherStatus) => void) =>
    subscribe(IPC_CHANNELS.EVENT_REVERSE_TETHER_STATUS, cb),
  onNetworkBatch: (cb: (entries: NetworkRequestEntry[]) => void) => subscribe(IPC_CHANNELS.EVENT_NETWORK_BATCH, cb),
  onNetworkCleared: (cb: (projectId: string | null) => void) => subscribe(IPC_CHANNELS.EVENT_NETWORK_CLEARED, cb),
  onConsoleBatch: (cb: (entries: ConsoleEntry[]) => void) => subscribe(IPC_CHANNELS.EVENT_CONSOLE_BATCH, cb),
  onPageLoad: (cb: (info: PageLoadInfo) => void) => subscribe(IPC_CHANNELS.EVENT_PAGE_LOAD, cb),
  onBrowserSession: (cb: (info: BrowserSessionInfo) => void) => subscribe(IPC_CHANNELS.EVENT_BROWSER_SESSION, cb),
  onSettingsChanged: (cb: (settings: AppSettings) => void) => subscribe(IPC_CHANNELS.EVENT_SETTINGS_CHANGED, cb),
  onScanProgress: (cb: (data: { currentPath: string; discoveredCount: number }) => void) =>
    subscribe(IPC_CHANNELS.EVENT_SCAN_PROGRESS, cb),
  onMirrorState: (cb: (state: StreamSessionState) => void) => subscribe(IPC_CHANNELS.EVENT_MIRROR_STATE, cb),
  onMirrorMetrics: (cb: (metrics: StreamMetrics) => void) => subscribe(IPC_CHANNELS.EVENT_MIRROR_METRICS, cb),
  onMirrorClipboard: (cb: (payload: { deviceId: string; text: string }) => void) =>
    subscribe(IPC_CHANNELS.EVENT_MIRROR_CLIPBOARD, cb),
  onMirrorLogcat: (cb: (payload: { deviceId: string; entry: LogcatEntry }) => void) =>
    subscribe(IPC_CHANNELS.EVENT_MIRROR_LOGCAT, cb),
  onMirrorSnapshotRequest: (cb: (req: LiveSnapshotRequest) => void) =>
    subscribe(IPC_CHANNELS.MIRROR_REQUEST_LIVE_SNAPSHOT, cb),
  onMcpInvocation: (cb: (record: McpToolInvocationRecord) => void) =>
    subscribe(IPC_CHANNELS.EVENT_MCP_INVOCATION, cb),
  onMcpVisualEffect: (cb: (effect: AgentVisualEffect) => void) =>
    subscribe(IPC_CHANNELS.EVENT_MCP_VISUAL_EFFECT, cb),
  onMcpApprovalRequested: (cb: (req: AgentApprovalRequest) => void) =>
    subscribe(IPC_CHANNELS.EVENT_MCP_APPROVAL_REQUESTED, cb),
  onMcpApprovalResolved: (cb: (payload: { approvalId: string; approved: boolean }) => void) =>
    subscribe(IPC_CHANNELS.EVENT_MCP_APPROVAL_RESOLVED, cb),
  onMcpPolicyChanged: (cb: (policy: AgentPolicyState) => void) =>
    subscribe(IPC_CHANNELS.EVENT_MCP_POLICY_CHANGED, cb),
  onMcpStatus: (cb: (status: McpServerStatus) => void) =>
    subscribe(IPC_CHANNELS.EVENT_MCP_STATUS, cb)
};

contextBridge.exposeInMainWorld('projectHubAPI', projectHubAPI);
exposeWindowControls();

export type ProjectHubAPI = typeof projectHubAPI;
