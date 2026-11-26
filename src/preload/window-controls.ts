import { contextBridge, ipcRenderer } from 'electron';
import { WINDOW_CHANNELS } from '../shared/ipc-events';

/** Minimize / maximize / close for the window this page is in (used by `WindowControls`). */
const neemoWindow = {
  minimize: (): Promise<void> => ipcRenderer.invoke(WINDOW_CHANNELS.MINIMIZE),
  toggleMaximize: (): Promise<boolean> => ipcRenderer.invoke(WINDOW_CHANNELS.TOGGLE_MAXIMIZE),
  close: (): Promise<void> => ipcRenderer.invoke(WINDOW_CHANNELS.CLOSE),
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke(WINDOW_CHANNELS.IS_MAXIMIZED),
  onMaximizedChange(callback: (maximized: boolean) => void): () => void {
    const listener = (_e: unknown, maximized: boolean) => callback(maximized);
    ipcRenderer.on(WINDOW_CHANNELS.MAXIMIZED_CHANGED, listener);
    return () => {
      ipcRenderer.removeListener(WINDOW_CHANNELS.MAXIMIZED_CHANGED, listener);
    };
  }
};

export type NeemoWindowAPI = typeof neemoWindow;

/** Both preloads (app and Neemo browser) call this, so both pages get `window.neemoWindow`. */
export function exposeWindowControls(): void {
  contextBridge.exposeInMainWorld('neemoWindow', neemoWindow);
}
