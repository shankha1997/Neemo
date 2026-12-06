import { app, BrowserWindow, shell, nativeImage, Menu, nativeTheme } from 'electron';
import { fitWindow, registerWindowControls, trackWindowState, windowBackground } from './window-chrome';
import path from 'path';
import fs from 'fs';
import { IPC_CHANNELS } from '../shared/ipc-events';
import { StorageService } from './services/storage-service';
import { ProcessManager } from './services/process-manager';
import { PortForwardingService } from './services/forwarding-service';
import { registerIpcHandlers } from './ipc-handlers';
import { DeviceManager } from './services/device-manager';
import { ReverseTetherService } from './services/reverse-tether-service';
import { ChromiumBrowserManager } from './services/chromium-browser';
import { MirrorManager } from './services/mirror/mirror-manager';
import { McpService } from './services/mcp/mcp-service';
import { ResourceMonitor } from './services/resource-monitor';

// Set application identity for Windows taskbar and notifications
app.setName('Neemo');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.neemo.desktop');
}

const SHUTDOWN_LIMIT_MS = 8000;
let mainWindow: BrowserWindow | null = null;
let shuttingDown = false;
let cleanupDone = false;

const hasCustomUserDataDir = process.argv.some(
  arg => arg === '--user-data-dir' || arg.startsWith('--user-data-dir=')
);
const allowMultiInstance = hasCustomUserDataDir || process.env['NEEMO_ALLOW_MULTI_INSTANCE'] === '1';
const gotSingleInstanceLock = allowMultiInstance ? true : app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  cleanupDone = true;
  app.quit();
} else {
  app.on('second-instance', () => {
    if (shuttingDown) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    } else if (app.isReady()) {
      void createWindow();
    }
  });
}

// Electron prints "Electron Security Warning" into every unpackaged renderer —
// including the apps shown in the Neemo browser, where Chrome would show
// nothing. Keep the inspected app's console identical to Chrome's.
process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

// Disable hardware acceleration issues on some Windows systems
app.commandLine.appendSwitch('disable-color-correct-rendering');

// Disable native menu bar (File, Edit, View, Window, Help) across all windows
Menu.setApplicationMenu(null);

// Dev servers started with --ssl use self-signed certificates. Trust them for
// loopback hosts only (the same exception Chrome offers with a click-through).
app.on('certificate-error', (event, _webContents, url, _error, _certificate, callback) => {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost')) {
      event.preventDefault();
      callback(true);
      return;
    }
  } catch {
    /* fall through */
  }
  callback(false);
});

async function createWindow() {
  Menu.setApplicationMenu(null);
  StorageService.initialize();
  PortForwardingService.initialize();
  void ReverseTetherService.initialize();

  const settings = StorageService.getSettings();
  const bounds = settings.windowBounds || { width: 1360, height: 860 };

  const iconCandidates = [
    path.join(process.resourcesPath || '', 'neemo.ico'),
    path.join(__dirname, '../../neemo.ico'),
    path.join(__dirname, '../../../neemo.ico'),
    path.join(app.getAppPath(), 'neemo.ico'),
    path.join(process.resourcesPath || '', 'neemo.png'),
    path.join(__dirname, '../../neemo.png'),
    path.join(app.getAppPath(), 'neemo.png')
  ];
  const iconPath = iconCandidates.find(p => fs.existsSync(p));
  const appIcon = iconPath ? nativeImage.createFromPath(iconPath) : undefined;

  const prefersLight =
    settings.theme === 'light' || (settings.theme === 'system' && !nativeTheme.shouldUseDarkColors);

  const fit = fitWindow(bounds);
  mainWindow = new BrowserWindow({
    width: fit.width,
    height: fit.height,
    x: fit.x,
    y: fit.y,
    minWidth: 1024,
    minHeight: 640,
    title: 'Neemo',
    icon: appIcon || iconPath,
    backgroundColor: windowBackground('app', prefersLight),
    show: false,
    autoHideMenuBar: true,
    // No native title bar: the app's top bar is the title bar and draws its own
    // window buttons (see window-chrome.ts).
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // The app's inputs are search boxes, paths and ports: no spellchecker
      // (it loads Hunspell dictionaries and checks every keystroke).
      spellcheck: false,
      // Lets the page paint the right theme before React boots.
      additionalArguments: [`--neemo-theme=${prefersLight ? 'light' : 'dark'}`]
    }
  });

  if (appIcon) {
    mainWindow.setIcon(appIcon);
  }

  // Enforce permanent window title as strictly "Neemo"
  mainWindow.setTitle('Neemo');
  mainWindow.on('page-title-updated', (e) => {
    e.preventDefault();
    mainWindow?.setTitle('Neemo');
  });

  if (bounds.isMaximized || fit.maximize) {
    mainWindow.maximize();
  }

  // Register all secure IPC channels
  registerIpcHandlers(mainWindow);
  void McpService.initialize();
  registerWindowControls();
  trackWindowState(mainWindow);
  // Mouse back / forward buttons arrive as Windows app commands, not DOM events.
  mainWindow.on('app-command', (_e, command) => {
    const direction = command === 'browser-backward' ? 'back' : command === 'browser-forward' ? 'forward' : null;
    if (direction && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_CHANNELS.EVENT_APP_NAVIGATE, direction);
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // Track window bounds
  mainWindow.on('close', () => {
    if (mainWindow) {
      const isMaximized = mainWindow.isMaximized();
      if (!isMaximized) {
        const currentBounds = mainWindow.getBounds();
        StorageService.updateSettings({
          windowBounds: {
            ...currentBounds,
            isMaximized: false
          }
        });
      } else {
        StorageService.updateSettings({
          windowBounds: {
            width: bounds.width,
            height: bounds.height,
            isMaximized: true
          }
        });
      }
    }
  });

  // Neemo browser windows (and pages' popups) belong to the main window: close them with
  // it. destroy(), not close(): a page's "Leave site?" guard would otherwise put a prompt
  // on a window behind the user's back and keep Neemo running in the background.
  mainWindow.on('closed', () => {
    mainWindow = null;
    ChromiumBrowserManager.closeAll();
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.destroy();
    }
  });

  // Prevent opening untrusted external links inside the Electron window
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http:') || url.startsWith('https:')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    await mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    await mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }
}

// App lifecycle
if (gotSingleInstanceLock) {
  app.whenReady().then(createWindow);
}

/**
 * Stops dev servers, forwards and device runs, then exits. Runs once; a cleanup step that
 * hangs (a stuck taskkill, a tunnel CLI that won't die) can't keep Neemo alive in the
 * background: after SHUTDOWN_LIMIT_MS the app exits anyway.
 */
function shutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  StorageService.flush();
  ResourceMonitor.stop();
  const limit = setTimeout(() => {
    console.warn('[Neemo] Cleanup took too long; exiting anyway.');
    StorageService.flush();
    app.exit(0);
  }, SHUTDOWN_LIMIT_MS);
  Promise.allSettled([
    ProcessManager.stopAll(),
    PortForwardingService.stopAll(),
    ReverseTetherService.stopAll(),
    DeviceManager.stopAll(),
    MirrorManager.stopAll(),
    McpService.stop()
  ]).then(() => {
    clearTimeout(limit);
    cleanupDone = true;
    StorageService.flush();
    app.quit();
  });
}

app.on('window-all-closed', () => {
  // macOS apps stay open without windows; everywhere else closing Neemo quits it.
  if (process.platform !== 'darwin') shutdown();
});

// Quitting by other means (taskbar "Close window", a second shutdown path): clean up first.
app.on('before-quit', event => {
  if (cleanupDone) return;
  event.preventDefault();
  shutdown();
});

// State writes are coalesced; make sure the last one reaches the disk.
app.on('will-quit', () => StorageService.flush());

app.on('activate', () => {
  if (gotSingleInstanceLock && BrowserWindow.getAllWindows().length === 0 && !shuttingDown) {
    createWindow();
  }
});
