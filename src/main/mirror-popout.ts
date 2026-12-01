import { BrowserWindow, nativeTheme } from 'electron';
import path from 'path';
import { IPC_CHANNELS } from '../shared/ipc-events';
import { StorageService } from './services/storage-service';
import { trackWindowState, windowBackground } from './window-chrome';

/**
 * Device Mirror popped out into its own window. The window loads the app page
 * with `?mirror=<serial>`; the renderer shows only the mirror panel there.
 * Whichever window attaches last receives the frame port, so the app window's
 * panel stands aside (shows "Mirroring in a separate window") while a pop-out
 * for that device is open, and takes the stream back when it closes.
 */
const popouts = new Map<string, BrowserWindow>();
let getMain: () => BrowserWindow | null = () => null;

export function initMirrorPopouts(mainWindowGetter: () => BrowserWindow | null): void {
  getMain = mainWindowGetter;
}

export function poppedOutDevices(): string[] {
  return [...popouts.keys()];
}

/** Every open pop-out's webContents, for mirror/MCP event pushes. */
export function popoutContents(): Electron.WebContents[] {
  return [...popouts.values()].filter(w => !w.isDestroyed()).map(w => w.webContents);
}

function broadcast(): void {
  const ids = poppedOutDevices();
  const targets = [getMain()?.webContents, ...popoutContents()];
  for (const wc of targets) {
    if (wc && !wc.isDestroyed()) wc.send(IPC_CHANNELS.EVENT_MIRROR_POPOUTS, ids);
  }
}

export async function openMirrorPopout(deviceId: string, title: string): Promise<void> {
  const existing = popouts.get(deviceId);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return;
  }

  const settings = StorageService.getSettings();
  const light = settings.theme === 'light' || (settings.theme === 'system' && !nativeTheme.shouldUseDarkColors);

  const win = new BrowserWindow({
    width: 460,
    height: 900,
    minWidth: 340,
    minHeight: 480,
    title: title || 'Device Mirror',
    backgroundColor: windowBackground('app', light),
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
      additionalArguments: [`--neemo-theme=${light ? 'light' : 'dark'}`]
    }
  });
  popouts.set(deviceId, win);
  trackWindowState(win);
  win.on('page-title-updated', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (popouts.get(deviceId) === win) popouts.delete(deviceId);
    broadcast();
  });
  broadcast();

  const query = { mirror: deviceId };
  if (process.env.VITE_DEV_SERVER_URL) {
    const url = new URL(process.env.VITE_DEV_SERVER_URL);
    url.searchParams.set('mirror', deviceId);
    await win.loadURL(url.toString());
  } else {
    await win.loadFile(path.join(__dirname, '../../dist/index.html'), { query });
  }
}

export function closeMirrorPopout(deviceId: string): void {
  const win = popouts.get(deviceId);
  if (win && !win.isDestroyed()) win.destroy();
}
