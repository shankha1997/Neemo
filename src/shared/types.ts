export type SupportedFramework =
  | 'angular'
  | 'react'
  | 'nextjs'
  | 'vue'
  | 'vite'
  | 'ionic'
  | 'react-native'
  | 'nodejs'
  | 'express'
  | 'nestjs'
  | 'dotnet'
  | 'python-django'
  | 'python-flask'
  | 'python-fastapi'
  | 'java-spring'
  | 'unknown';

export type RuntimeType = 'node' | 'dotnet' | 'python' | 'java' | 'binary' | 'unknown';

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun' | 'dotnet' | 'pip' | 'poetry' | 'maven' | 'gradle' | 'none';

export type ProjectStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'error';

export interface ProjectMetadata {
  id: string;
  name: string;
  customDisplayName?: string;
  isFavorite?: boolean;
  path: string;
  framework: SupportedFramework;
  technology: string;
  runtime: RuntimeType;
  packageManager: PackageManager;
  availableScripts: Record<string, string>;
  defaultScript: string;
  customCommand?: string;
  configuredPort: number;
  preferredPort: number;
  allocatedPort: number | null;
  fallbackPorts: number[];
  status: ProjectStatus;
  pid: number | null;
  lastStarted: number | null;
  lastUsed: number | null;
  errorMessage?: string;
  uptimeSeconds: number;
  env?: Record<string, string>;
  dependencies?: Record<string, string>;
  description?: string;
  /** Mobile projects: command that builds and runs the app on a device (override). */
  deviceRunCommand?: string;
  /** Optional Android applicationId / package name associated with this project for WebView & MCP rules. */
  androidPackage?: string;
  /** Per-project MCP tool allow list (e.g. `manage_app:launch`, `manage_app:force_stop`, `webview_eval`, `*`). */
  mcpAllowedTools?: string[];
  /** Allow MCP tools to return cookies, localStorage, and Authorization/Cookie/Set-Cookie headers for this project. */
  mcpAllowSensitiveData?: boolean;
}

export interface ProjectOverrideConfig {
  customDisplayName?: string;
  isFavorite?: boolean;
  preferredPort?: number;
  fallbackPorts?: number[];
  customCommand?: string;
  env?: Record<string, string>;
  defaultScript?: string;
  /** Mobile projects: command that builds and runs the app on a device; `{device}` = adb serial, `{port}` = Metro port. Empty = automatic. */
  deviceRunCommand?: string;
  /** Optional Android applicationId / package name associated with this project for WebView & MCP rules. */
  androidPackage?: string;
  /** Per-project MCP tool allow list (e.g. `manage_app:launch`, `manage_app:force_stop`, `webview_eval`, `*`). */
  mcpAllowedTools?: string[];
  /** Allow MCP tools to return cookies, localStorage, and Authorization/Cookie/Set-Cookie headers for this project. */
  mcpAllowSensitiveData?: boolean;
}

export interface PortConnectionInfo {
  protocol: string;
  localAddress: string;
  foreignAddress: string;
  state: string;
  pid: number;
}

export interface HttpPingResult {
  success: boolean;
  statusCode?: number;
  statusText?: string;
  timeMs: number;
  headers?: Record<string, string>;
  bodySnippet?: string;
  error?: string;
}

export interface PortConflictInfo {
  hasConflict: boolean;
  port: number;
  pid?: number;
  processName?: string;
  projectId: string;
  projectName: string;
  /** A free port Neemo can start the project on instead */
  suggestedPort?: number;
}

export interface StartProjectResult {
  success: boolean;
  port?: number;
  pid?: number;
  error?: string;
  conflict?: PortConflictInfo;
}

export interface PortAllocationResult {
  success: boolean;
  port: number | null;
  reason?: string;
  isFallback: boolean;
  attemptedPorts: number[];
}

export interface PortForwardEntry {
  projectId: string;
  projectName: string;
  targetPort: number;
  forwardedPort: number;
  mode: 'localhost' | 'lan' | 'public';
  isActive: boolean;
  localUrl: string;
  networkUrl?: string;
  publicUrl?: string;
  createdAt: number;
}

export interface StartPortForwardResult {
  success: boolean;
  entry?: PortForwardEntry;
  error?: string;
  offline?: boolean;
  needsSignIn?: boolean;
  verificationUri?: string;
  userCode?: string;
  state?: TunnelStatus['state'];
  message?: string;
}

/**
 * State of Neemo's bundled dev tunnel CLI (public links). `login` is set while the CLI
 * waits for a GitHub device-code sign-in, so the app can show the code to the user.
 */
export interface TunnelStatus {
  /** The bundled `bin/code-tunnel.exe` was found. */
  available: boolean;
  exePath?: string;
  state: 'unknown' | 'checking' | 'signed-out' | 'signing-in' | 'signed-in' | 'connecting' | 'connected' | 'error';
  /** Account description reported by the CLI, e.g. "GitHub Account". */
  account?: string;
  login?: { verificationUri: string; userCode: string; startedAt: number };
  error?: string;
  /** `error` is a network failure: the internet or the tunnel service could not be reached. */
  offline?: boolean;
}

/** Whether Neemo opens when the user signs in to Windows (a "Startup app"). */
export interface StartupStatus {
  /** False where Neemo cannot register itself (not Windows). */
  supported: boolean;
  /** Registered, and not switched off in Windows' own Startup apps list. */
  enabled: boolean;
}

export interface LogEntry {
  id: string;
  projectId: string;
  projectName: string;
  timestamp: number;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
  isError: boolean;
}

export interface DashboardMetrics {
  totalProjects: number;
  runningProjects: number;
  stoppedProjects: number;
  activePorts: number;
  activeForwards: number;
}

export interface McpToolAllowRule {
  /** Tool name (e.g. 'manage_app', 'webview_eval', 'tap') or '*' for any tool. */
  tool: string;
  /** Optional sub-action (e.g. 'launch', 'force_stop' for manage_app). */
  action?: string;
  /** Optional Android package name (e.g. 'com.example.app') or '*' for any app. */
  packageName?: string;
  /** Optional Neemo project ID or '*' for any project. */
  projectId?: string;
}

export interface AppSettings {
  rootDirectories: string[];
  activeRootDirectory: string;
  theme: 'dark' | 'light' | 'system';
  /** Solid panels instead of glass (app window only) */
  reduceTransparency?: boolean;
  /** Accent colour id from shared/accents.ts (app window only); unset = Sushi red */
  accent?: string;
  autoScanOnStartup: boolean;
  maxScanDepth: number;
  portRangeStart: number;
  portRangeEnd: number;
  defaultForwardMode: 'localhost' | 'lan';
  /** Open the Neemo browser automatically once a frontend dev server starts listening */
  openBrowserOnStart?: boolean;
  /** Embedded MCP server settings for connecting external AI tools to Neemo */
  mcpEnabled?: boolean;
  mcpPort?: number;
  mcpBearerToken?: string;
  /** Automatically sync user-global MCP configs & instructions for supported AI tools. */
  mcpAutoConfigureClients?: boolean;
  /** Always allow read-only MCP tools without prompting (enabled by default). */
  mcpAlwaysAllowReadOnly?: boolean;
  /** Per-tool allow list (e.g. 'manage_app:launch', 'manage_app:force_stop', 'webview_eval'). */
  mcpAllowedTools?: string[];
  /** Structured per-tool / per-app / per-project allow rules. */
  mcpAllowRules?: McpToolAllowRule[];
  projectOverrides: Record<string, ProjectOverrideConfig>;
  windowBounds: {
    width: number;
    height: number;
    x?: number;
    y?: number;
    isMaximized?: boolean;
  };
}

export interface SystemProcessInfo {
  pid: number;
  name: string;
  port?: number;
  cpu?: number;
  memoryMb?: number;
}

export type NetworkResourceType =
  | 'all'
  | 'fetch'
  | 'doc'
  | 'css'
  | 'js'
  | 'font'
  | 'img'
  | 'media'
  | 'manifest'
  | 'socket'
  | 'wasm'
  | 'other';

export interface NetworkTiming {
  queueing?: number;
  stalled?: number;
  dns?: number;
  initialConnection?: number;
  ssl?: number;
  requestSent?: number;
  waitingTTFB?: number;
  contentDownload?: number;
}

/**
 * A single network request captured from the Neemo browser through the
 * Chrome DevTools Protocol. Everything here is real data reported by Chromium;
 * nothing is estimated or synthesised. Bodies are not part of this summary
 * object (they can be large) and are fetched on demand via NetworkEntryDetails.
 */
export interface NetworkRequestEntry {
  id: string;
  projectId: string;
  /** CDP requestId (shared by all hops of a redirect chain) */
  requestId?: string;
  /** Increments on every main-frame navigation; used for "Preserve log" */
  loadId?: number;
  name: string;
  url: string;
  method: string;
  /** 0 while pending or when the request failed */
  status: number;
  statusText: string;
  type: NetworkResourceType;
  /** Raw Chromium resource type (Document, XHR, Fetch, Script, Preflight…) */
  resourceType?: string;
  /** Decoded resource size in bytes */
  sizeBytes: number;
  /** Bytes on the wire including headers */
  transferredBytes: number;
  timeMs: number;
  /** Start offset (ms) relative to the start of the page load it belongs to */
  startTimeOffsetMs: number;
  /** Wall-clock start time (epoch ms) */
  timestamp: number;
  protocol?: string;
  mimeType?: string;
  initiator?: string;
  initiatorUrl?: string;
  initiatorStack?: string[];
  remoteAddress?: string;
  referrerPolicy?: string;
  /** 'memory' | 'disk' | 'service-worker' | 'prefetch' when served from a cache */
  fromCache?: string;
  /** Actual headers sent on the wire (includes Cookie when Chromium reports it) */
  headers?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  hasRequestBody?: boolean;
  requestBodySize?: number;
  /** Request has completed (finished, failed or socket closed) */
  finished?: boolean;
  failed?: boolean;
  /**
   * Chromium reported the load as canceled (net::ERR_ABORTED). With `failed`, no
   * response arrived: "(canceled)". Without it, the page aborted after the
   * response headers came in — the status code stands, as in Chrome DevTools.
   */
  canceled?: boolean;
  errorText?: string;
  blockedReason?: string;
  /** WebSocket frame count */
  frameCount?: number;
  timing?: NetworkTiming;
  /** Present only on entries passed to code generators (curl/fetch) */
  requestBody?: string;
}

export interface WebSocketFrame {
  direction: 'sent' | 'received';
  opcode: number;
  data: string;
  timestamp: number;
  truncated?: boolean;
}

export interface NetworkEntryDetails {
  id: string;
  requestBody?: string;
  /** True when requestBody is base64 (binary upload) */
  requestBodyBase64?: boolean;
  responseBody?: string;
  responseBase64?: boolean;
  responseBodyError?: string;
  frames?: WebSocketFrame[];
}

export type ConsoleLevel = 'verbose' | 'info' | 'warning' | 'error';

export interface ConsoleEntry {
  id: string;
  projectId: string;
  loadId?: number;
  timestamp: number;
  level: ConsoleLevel;
  /** console API method (log, warn, table…) when source === 'console' */
  kind?: string;
  source: 'console' | 'exception' | 'network' | 'browser' | 'navigation' | 'security' | 'violation' | 'other';
  text: string;
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  stack?: string;
}

export interface PageLoadInfo {
  projectId: string;
  loadId: number;
  url: string;
  startedAt: number;
  domContentLoadedMs?: number;
  loadMs?: number;
}

export interface BrowserSessionInfo {
  projectId: string;
  open: boolean;
  attached: boolean;
  url?: string;
}

/** 'paused' is a progressing download the user paused; 'interrupted' is a failure. */
export type DownloadState = 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted';

/** A file downloaded by a project's Neemo browser (kept in memory while Neemo runs). */
export interface DownloadEntry {
  id: string;
  projectId: string;
  url: string;
  filename: string;
  savePath: string;
  mimeType: string;
  /** 0 when the server did not send a length. */
  totalBytes: number;
  receivedBytes: number;
  state: DownloadState;
  startTime: number;
  endTime?: number;
  /** The live download can still be resumed (paused, or interrupted but resumable). */
  canResume: boolean;
  /** Bytes per second while progressing. */
  speed?: number;
  /** The completed file is no longer on disk. */
  missing?: boolean;
}

export type DownloadAction = 'pause' | 'resume' | 'cancel' | 'open' | 'show' | 'retry' | 'trash' | 'remove' | 'clear-finished' | 'open-folder';


// ------------------------------------------------------------------ mobile devices (Android, via adb)

/** How an Android device reaches adb. */
export type DeviceConnection = 'usb' | 'wifi' | 'emulator';

/** A device listed by `adb devices -l`. */
export interface MobileDevice {
  serial: string;
  /** adb state: 'device' (ready), 'unauthorized', 'offline', 'authorizing', 'connecting', … */
  state: string;
  connection: DeviceConnection;
  /** Friendly name: "Samsung SM-S918B", or the AVD name for an emulator. */
  name: string;
  model?: string;
  manufacturer?: string;
  androidVersion?: string;
  sdk?: number;
  /** AVD name when the device is an emulator. */
  avd?: string;
  /** host:port for a Wi-Fi device connected by address. */
  address?: string;
}

/** A device advertising wireless debugging on the network (adb mDNS discovery). */
export interface DiscoveredDevice {
  /** mDNS instance name, e.g. "adb-R58M12345AB-x1y2z3". */
  name: string;
  /** 'pairing' = the phone's "Pair device" screen is open; 'connect' = wireless debugging is on. */
  kind: 'pairing' | 'connect';
  address: string;
}

export interface DeviceToolStatus {
  available: boolean;
  adbPath?: string;
  /** Android SDK folder the tools were found in. */
  sdkPath?: string;
  emulatorPath?: string;
  error?: string;
}

export interface DeviceSnapshot {
  tools: DeviceToolStatus;
  devices: MobileDevice[];
  discovered: DiscoveredDevice[];
}

export interface DeviceActionResult {
  success: boolean;
  message?: string;
  error?: string;
  /** The device serial a connect produced. */
  serial?: string;
  /** Pairing worked but no connect address was found: ask for the one on the phone's Wireless debugging screen. */
  needsConnectAddress?: boolean;
}

export interface EmulatorInfo {
  name: string;
  /** Serial of the running emulator for this AVD. */
  runningSerial?: string;
}

/** "Pair device with QR code": the QR text to show, and the progress pushed while the phone pairs. */
export interface QrPairingSession {
  id: string;
  qrText: string;
}

export interface QrPairingStatus {
  id: string;
  state: 'waiting' | 'pairing' | 'connecting' | 'connected' | 'failed' | 'cancelled' | 'expired';
  message?: string;
  serial?: string;
}

/** Developer actions on a running mobile app: React Native (through Metro) or a WebView app on the device. */
export type MobileDevAction = 'reload' | 'dev-menu' | 'devtools' | 'inspect-webview';

/** A build + install + launch of a mobile project on one device. */
export interface DeviceRunState {
  projectId: string;
  serial: string;
  deviceName: string;
  state: 'running' | 'succeeded' | 'failed' | 'cancelled';
  command: string;
  startedAt: number;
  endedAt?: number;
  error?: string;
}

/** Persisted USB reverse-tethering session (saved before setting http_proxy for crash recovery). */
export interface ReverseTetherPersistedSession {
  deviceId: string;
  port: number;
  /** Original `settings get global http_proxy` value before Neemo changed it (`null` if unset). */
  previousProxy: string | null;
  startedAt: number;
}

export interface ReverseTetherDeviceSession extends ReverseTetherPersistedSession {
  deviceName?: string;
  /** Live `settings get global http_proxy` currently observed on the device. */
  currentDeviceProxy?: string | null;
}

export interface ReverseTetherStartResult {
  deviceId: string;
  port: number;
  previousProxy: string | null;
}

export interface ReverseTetherStopResult {
  success: boolean;
  deviceId: string;
  stopped: boolean;
  restoredProxy: string | null;
  proxyStopped: boolean;
  pendingCleanup?: boolean;
  message?: string;
}

export interface ReverseTetherActionResult {
  success: boolean;
  deviceId: string;
  port?: number;
  previousProxy?: string | null;
  stopped?: boolean;
  restoredProxy?: string | null;
  proxyStopped?: boolean;
  pendingCleanup?: boolean;
  message?: string;
  error?: string;
}

export interface ReverseTetherStatus {
  running: boolean;
  host: '127.0.0.1';
  port: number | null;
  activeConnections: number;
  totalConnections: number;
  bytesUp: number;
  bytesDown: number;
  totalBytes: number;
  activeDevices: ReverseTetherDeviceSession[];
  pendingRecovery: ReverseTetherPersistedSession[];
  lastError?: string;
  limits: readonly string[];
  /** Populated when queried for a specific `deviceId`. */
  deviceId?: string;
  active?: boolean;
  currentProxy?: string | null;
  previousProxy?: string | null;
}

/** One project's resource use at one moment (its whole process tree). */
export interface ProjectResourceSample {
  /** Share of the whole machine's CPU (all cores = 100), like Task Manager. */
  cpuPercent: number;
  /** Working set (RAM in use). */
  memoryBytes: number;
  /** Private bytes (memory committed only to these processes). */
  privateBytes: number;
  /** I/O read / write rate (bytes per second; Windows counts file, network and device I/O). */
  readBps: number;
  writeBps: number;
  /** I/O read / written since the processes started. */
  readTotal: number;
  writeTotal: number;
  processCount: number;
}

/** Pushed on `event:resource-sample` while a window watches resources. */
export interface ResourceSnapshot {
  at: number;
  intervalMs: number;
  cores: number;
  totalMemBytes: number;
  usedMemBytes: number;
  systemCpuPercent: number;
  projects: Record<string, ProjectResourceSample>;
}
