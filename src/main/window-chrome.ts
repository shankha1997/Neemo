import { BrowserWindow, ipcMain, screen } from 'electron';
import { WINDOW_CHANNELS } from '../shared/ipc-events';

/**
 * Neemo's windows have no native title bar (`titleBarStyle: 'hidden'`): the
 * app's own top bar is the title bar (a drag region in CSS), and the minimize /
 * maximize / close buttons are Neemo's own (`WindowControls` in the renderer),
 * which call the channels registered here. Windows' own caption buttons cannot
 * be made smaller or restyled, which is why they are not used.
 */
export type WindowKind = 'app' | 'browser';

/** Colour behind each window's top bar (`--chrome` / `--bg-elevated` in tokens.css). */
const BACKGROUND: Record<WindowKind, { light: string; dark: string }> = {
  app: { light: '#eef0f8', dark: '#08080f' },
  browser: { light: '#ffffff', dark: '#1c1c1c' }
};

/** Also the window background, so resizing never flashes another colour. */
export function windowBackground(kind: WindowKind, light: boolean): string {
  return light ? BACKGROUND[kind].light : BACKGROUND[kind].dark;
}

/** Recolour a window's background after a theme change. */
export function applyWindowChrome(win: BrowserWindow | null | undefined, kind: WindowKind, light: boolean): void {
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(windowBackground(kind, light));
}

export interface FittedBounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
  /** Open the window maximized; the size above is what Restore returns to. */
  maximize: boolean;
}

/**
 * Bounds to create a window with. A size that leaves room on the screen is
 * kept. A size that covers (nearly) the whole work area is not: it gives a
 * window that looks maximized without being maximized — rounded corners,
 * "Maximize" still offered, and Restore from a real maximize changes nothing
 * visible. That window opens maximized instead, with a smaller centred size to
 * restore to.
 */
export function fitWindow(size: { width: number; height: number; x?: number; y?: number }): FittedBounds {
  const display =
    size.x !== undefined && size.y !== undefined
      ? screen.getDisplayMatching({ x: size.x, y: size.y, width: size.width, height: size.height })
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const area = display.workArea;
  const nearlyAll = 0.96;
  if (size.width < area.width * nearlyAll || size.height < area.height * nearlyAll) {
    return { width: size.width, height: size.height, x: size.x, y: size.y, maximize: false };
  }
  const width = Math.round(area.width * 0.86);
  const height = Math.round(area.height * 0.88);
  return {
    width,
    height,
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
    maximize: true
  };
}

let registered = false;

/** Handlers behind the renderer's window buttons. They act on whichever window asked. */
export function registerWindowControls(): void {
  if (registered) return;
  registered = true;
  const from = (event: Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(event.sender);

  ipcMain.handle(WINDOW_CHANNELS.MINIMIZE, event => from(event)?.minimize());
  ipcMain.handle(WINDOW_CHANNELS.TOGGLE_MAXIMIZE, event => {
    const win = from(event);
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });
  ipcMain.handle(WINDOW_CHANNELS.CLOSE, event => from(event)?.close());
  ipcMain.handle(WINDOW_CHANNELS.IS_MAXIMIZED, event => !!from(event)?.isMaximized());
}

/** Tell a window's page when it is maximized or restored, so its button shows the right icon. */
export function trackWindowState(win: BrowserWindow): void {
  const push = () => {
    if (!win.isDestroyed()) win.webContents.send(WINDOW_CHANNELS.MAXIMIZED_CHANGED, win.isMaximized());
  };
  win.on('maximize', push);
  win.on('unmaximize', push);
}
