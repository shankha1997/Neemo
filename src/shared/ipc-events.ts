export const IPC_CHANNELS = {
  // Project operations
  PROJECTS_SCAN: 'projects:scan',
  PROJECTS_GET_ALL: 'projects:get-all',
  PROJECTS_GET_BY_ID: 'projects:get-by-id',
  PROJECTS_START: 'projects:start',
  PROJECTS_STOP: 'projects:stop',
  PROJECTS_RESTART: 'projects:restart',
  PROJECTS_UPDATE_CONFIG: 'projects:update-config',
  PROJECTS_OPEN_FOLDER: 'projects:open-folder',
  PROJECTS_OPEN_BROWSER: 'projects:open-browser',
  PROJECTS_OPEN_DEVTOOLS: 'projects:open-devtools',
  PROJECTS_OPEN_TERMINAL: 'projects:open-terminal',
  PROJECTS_RESOLVE_PORT_CONFLICT: 'projects:resolve-port-conflict',
  PROJECTS_PING_HTTP: 'projects:ping-http',

  // Port forwarding operations
  PORTS_GET_FORWARDS: 'ports:get-forwards',
  PORTS_START_FORWARD: 'ports:start-forward',
  PORTS_STOP_FORWARD: 'ports:stop-forward',
  PORTS_CHECK_AVAILABILITY: 'ports:check-availability',
  PORTS_GET_ACTIVE_ALLOCATIONS: 'ports:get-active-allocations',
  PORTS_KILL_PROCESS: 'ports:kill-process',
  PORTS_GET_CONNECTIONS: 'ports:get-connections',
  PORTS_FIND_PROCESS: 'ports:find-process',
  PORTS_LIST_LISTENING: 'ports:list-listening',

  // Public links: Neemo's bundled dev tunnel CLI and its GitHub sign-in
  TUNNEL_GET_STATUS: 'tunnel:get-status',
  TUNNEL_SIGN_IN: 'tunnel:sign-in',
  TUNNEL_CANCEL_SIGN_IN: 'tunnel:cancel-sign-in',
  TUNNEL_SIGN_OUT: 'tunnel:sign-out',

  // Mobile devices (Android, through adb)
  DEVICES_GET: 'devices:get',
  DEVICES_LIST_EMULATORS: 'devices:list-emulators',
  DEVICES_LAUNCH_EMULATOR: 'devices:launch-emulator',
  DEVICES_PAIR: 'devices:pair',
  DEVICES_CONNECT: 'devices:connect',
  DEVICES_DISCONNECT: 'devices:disconnect',
  /** Switch a USB device to Wi-Fi debugging (adb tcpip 5555, then connect to its Wi-Fi address). */
  DEVICES_ENABLE_WIFI: 'devices:enable-wifi',
  /** "Pair device with QR code": returns the QR text, then pushes EVENT_DEVICE_PAIRING. */
  DEVICES_QR_START: 'devices:qr-start',
  DEVICES_QR_CANCEL: 'devices:qr-cancel',
  /** Build, install and launch a mobile project on a device (output goes to the project's Terminal). */
  DEVICES_RUN: 'devices:run',
  DEVICES_RUN_CANCEL: 'devices:run-cancel',
  DEVICES_RUN_GET: 'devices:run-get',
  /** Reload / dev menu / React Native DevTools / inspect the WebView (MobileDevAction). */
  DEVICES_DEV_ACTION: 'devices:dev-action',
  /** USB reverse tethering (share PC internet with a USB-connected Android device). */
  DEVICES_REVERSE_TETHER_START: 'devices:reverse-tether-start',
  DEVICES_REVERSE_TETHER_STOP: 'devices:reverse-tether-stop',
  DEVICES_REVERSE_TETHER_STATUS: 'devices:reverse-tether-status',

  // Device Mirror (WebCodecs/WebGL2 streaming, HID input, ADB sync & logcat)
  MIRROR_START: 'mirror:start',
  MIRROR_STOP: 'mirror:stop',
  MIRROR_ATTACH_PORT: 'mirror:attach-port',
  MIRROR_BITRATE: 'mirror:bitrate',
  MIRROR_KEYFRAME: 'mirror:keyframe',
  MIRROR_SCREENSHOT: 'mirror:screenshot',
  MIRROR_GET_SESSIONS: 'mirror:get-sessions',
  MIRROR_DEVICE_DETAILS: 'mirror:device-details',
  MIRROR_FRAME_PORT: 'mirror:frame-port',
  MIRROR_REQUEST_LIVE_SNAPSHOT: 'mirror:request-live-snapshot',
  MIRROR_LIVE_SNAPSHOT_REPLY: 'mirror:live-snapshot-reply',
  MIRROR_INPUT_TOUCH: 'mirror:input-touch',
  MIRROR_INPUT_SCROLL: 'mirror:input-scroll',
  MIRROR_INPUT_KEY: 'mirror:input-key',
  MIRROR_ANDROID_KEY: 'mirror:android-key',
  MIRROR_ROTATE: 'mirror:rotate',
  MIRROR_EXPAND_NOTIFICATIONS: 'mirror:expand-notifications',
  MIRROR_CLIPBOARD_TO_DEVICE: 'mirror:clipboard-to-device',
  MIRROR_INSTALL_APK: 'mirror:install-apk',
  MIRROR_PUSH_FILE: 'mirror:push-file',
  MIRROR_PULL_FILE: 'mirror:pull-file',
  MIRROR_SAVE_BINARY: 'mirror:save-binary',
  MIRROR_LOGCAT_READ: 'mirror:logcat-read',
  MIRROR_LOGCAT_START: 'mirror:logcat-start',
  MIRROR_LOGCAT_STOP: 'mirror:logcat-stop',
  MIRROR_SHELL: 'mirror:shell',
  MIRROR_POPOUT_OPEN: 'mirror:popout-open',
  MIRROR_POPOUT_CLOSE: 'mirror:popout-close',
  MIRROR_POPOUT_LIST: 'mirror:popout-list',
  MIRROR_COPY_IMAGE: 'mirror:copy-image',

  // Embedded MCP server & AI agent safety controls
  MCP_GET_STATUS: 'mcp:get-status',
  MCP_UPDATE_CONFIG: 'mcp:update-config',
  MCP_SET_PAUSED: 'mcp:set-paused',
  MCP_SET_SENSITIVE_GATE: 'mcp:set-sensitive-gate',
  MCP_SET_RECORDING: 'mcp:set-recording',
  MCP_EXPORT_RECORDING: 'mcp:export-recording',
  MCP_CLEAR_RECORDS: 'mcp:clear-records',
  MCP_GET_RECORDS: 'mcp:get-records',
  MCP_RESOLVE_APPROVAL: 'mcp:resolve-approval',
  MCP_UPDATE_POLICY_SETTINGS: 'mcp:update-policy-settings',
  MCP_LIST_TOOLS: 'mcp:list-tools',
  MCP_INSTALL_CURSOR_GLOBAL: 'mcp:install-cursor-global',
  MCP_INSTALL_CLIENT_GLOBAL: 'mcp:install-client-global',
  MCP_INSTALL_ALL_CLIENTS: 'mcp:install-all-clients',
  MCP_GET_CLIENT_STATUSES: 'mcp:get-client-statuses',

  // Settings & Storage
  SETTINGS_GET: 'settings:get',
  SETTINGS_SAVE: 'settings:save',
  DIALOG_SELECT_DIRECTORY: 'dialog:select-directory',
  /** API Client: send a request from the main process / cancel it / pick a file for a form-data field. */
  API_SEND: 'api:send',
  API_CANCEL: 'api:cancel',
  API_PICK_FILE: 'api:pick-file',
  /** Renderer → main (send): start / stop resource sampling for this window (Resources view). */
  RESOURCES_WATCH: 'resources:watch',
  SHELL_OPEN_EXTERNAL: 'shell:open-external',
  /** Open Neemo when the user signs in to Windows: read / change (StartupStatus). */
  STARTUP_GET: 'startup:get',
  STARTUP_SET: 'startup:set',
  /** Really tries to reach the internet (boolean) — navigator.onLine only knows about the adapter. */
  NET_CHECK_ONLINE: 'net:check-online',

  // Logs
  LOGS_GET_BY_PROJECT: 'logs:get-by-project',
  LOGS_CLEAR_BY_PROJECT: 'logs:clear-by-project',
  LOGS_CLEAR_ALL: 'logs:clear-all',

  // Network traffic captured from the Neemo browser (Chrome DevTools Protocol)
  NETWORK_GET_REQUESTS: 'network:get-requests',
  NETWORK_CLEAR_REQUESTS: 'network:clear-requests',
  NETWORK_GET_DETAILS: 'network:get-details',
  NETWORK_GET_PAGE_LOADS: 'network:get-page-loads',

  // Browser console captured from the Neemo browser
  CONSOLE_GET: 'console:get',
  CONSOLE_CLEAR: 'console:clear',

  /**
   * Renderer → main (send): the projects whose network / console feeds the
   * app window is showing. Batches for other projects are not pushed — the
   * window loads a project's history when it starts showing it.
   */
  FEEDS_WATCH: 'feeds:watch',

  // Browser sessions
  BROWSER_GET_SESSIONS: 'browser:get-sessions',

  // Push notifications (Main -> Renderer)
  EVENT_PROJECT_STATUS: 'event:project-status',
  EVENT_PROJECTS_UPDATED: 'event:projects-updated',
  EVENT_PROJECT_LOG_BATCH: 'event:project-log-batch',
  EVENT_PORT_FORWARD_UPDATED: 'event:port-forward-updated',
  EVENT_TUNNEL_STATUS: 'event:tunnel-status',
  /** Mouse back / forward buttons (Windows app-command) pressed over the app window: 'back' | 'forward'. */
  EVENT_APP_NAVIGATE: 'event:app-navigate',
  /** ResourceSnapshot: per-project CPU / memory / I/O, every 2 s while watched. */
  EVENT_RESOURCE_SAMPLE: 'event:resource-sample',
  EVENT_SCAN_PROGRESS: 'event:scan-progress',
  EVENT_DEVICE_PAIRING: 'event:device-pairing',
  EVENT_DEVICE_RUN: 'event:device-run',
  EVENT_REVERSE_TETHER_STATUS: 'event:reverse-tether-status',
  EVENT_NETWORK_BATCH: 'event:network-batch',
  EVENT_NETWORK_CLEARED: 'event:network-cleared',
  EVENT_CONSOLE_BATCH: 'event:console-batch',
  EVENT_PAGE_LOAD: 'event:page-load',
  EVENT_BROWSER_SESSION: 'event:browser-session',
  /** Settings changed outside the app window (e.g. the Neemo browser's theme switch). */
  EVENT_SETTINGS_CHANGED: 'event:settings-changed',
  EVENT_MIRROR_STATE: 'event:mirror-state',
  EVENT_MIRROR_METRICS: 'event:mirror-metrics',
  EVENT_MIRROR_CLIPBOARD: 'event:mirror-clipboard',
  EVENT_MIRROR_LOGCAT: 'event:mirror-logcat',
  /** Device serials whose mirror is open in its own window. */
  EVENT_MIRROR_POPOUTS: 'event:mirror-popouts',
  EVENT_MCP_INVOCATION: 'event:mcp-invocation',
  EVENT_MCP_VISUAL_EFFECT: 'event:mcp-visual-effect',
  EVENT_MCP_APPROVAL_REQUESTED: 'event:mcp-approval-requested',
  EVENT_MCP_APPROVAL_RESOLVED: 'event:mcp-approval-resolved',
  EVENT_MCP_POLICY_CHANGED: 'event:mcp-policy-changed',
  EVENT_MCP_STATUS: 'event:mcp-status'
} as const;

/**
 * Channels used by the Neemo browser window (simulator.html + preload/simulator.ts).
 */
export const SIM_CHANNELS = {
  GET_CONFIG: 'sim:get-config',
  ATTACH: 'sim:attach',
  ATTACH_DEVTOOLS: 'sim:attach-devtools',
  /** Close the DevTools frontend (it has been collapsed for a while) to free its memory. */
  RELEASE_DEVTOOLS: 'sim:release-devtools',
  DEVTOOLS_BOUNDS: 'sim:devtools-bounds',
  SHOW_DEVTOOLS_PANEL: 'sim:show-devtools-panel',
  OPEN_EXTERNAL: 'sim:open-external',
  PROBE: 'sim:probe',
  START_PROJECT: 'sim:start-project',
  FOCUS_MAIN: 'sim:focus-main',
  /** Toolbar dark/light switch — saves Neemo's theme setting. */
  SET_THEME: 'sim:set-theme',
  /** Download manager: list ({ items, directory }) and actions on one item or the list. */
  DOWNLOADS_LIST: 'sim:downloads-list',
  DOWNLOADS_ACTION: 'sim:downloads-action',
  /** Screenshot of the visible page (PNG data URL), then copy / save the annotated result. */
  CAPTURE_PAGE: 'sim:capture-page',
  COPY_IMAGE: 'sim:copy-image',
  SAVE_IMAGE: 'sim:save-image',
  RESOLVE_APPROVAL: 'sim:resolve-approval',
  /** main -> simulator */
  COMMAND: 'sim:command',
  STATS: 'sim:stats',
  PROJECT: 'sim:project',
  DEVTOOLS_CLOSED: 'sim:devtools-closed',
  /** Neemo's theme setting changed ('dark' | 'light' | 'system'). */
  THEME: 'sim:theme',
  /** The project's download list changed (DownloadEntry[]). */
  DOWNLOADS: 'sim:downloads',
  /** Pending MCP sensitive action approval requested / resolved. */
  MCP_APPROVAL: 'sim:mcp-approval'
} as const;

/** Neemo's own window buttons (any Neemo window ↔ main); each acts on the window that sent it. */
export const WINDOW_CHANNELS = {
  MINIMIZE: 'window:minimize',
  TOGGLE_MAXIMIZE: 'window:toggle-maximize',
  CLOSE: 'window:close',
  IS_MAXIMIZED: 'window:is-maximized',
  /** main -> window: it was maximized or restored (boolean). */
  MAXIMIZED_CHANGED: 'event:window-maximized'
} as const;
