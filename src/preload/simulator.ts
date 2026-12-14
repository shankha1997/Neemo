import { contextBridge, ipcRenderer } from 'electron';
import { SIM_CHANNELS } from '../shared/ipc-events';
import { exposeWindowControls } from './window-controls';
import type { DownloadAction, DownloadEntry } from '../shared/types';
import type { AgentApprovalRequest } from '../shared/mirror-types';

export interface SimConfig {
  projectId: string;
  projectName: string;
  initialUrl: string;
  port: number;
  partition: string;
  status: string;
  theme: 'dark' | 'light' | 'system';
}

export interface SimStats {
  requests: number;
  failed: number;
  errors: number;
  warnings: number;
}

export interface SimProjectState {
  status: string;
  port?: number;
  name?: string;
}

type SimEvent = 'command' | 'stats' | 'project' | 'devtools-closed' | 'theme' | 'downloads' | 'mcp-approval';

const EVENT_CHANNELS: Record<SimEvent, string> = {
  command: SIM_CHANNELS.COMMAND,
  stats: SIM_CHANNELS.STATS,
  project: SIM_CHANNELS.PROJECT,
  'devtools-closed': SIM_CHANNELS.DEVTOOLS_CLOSED,
  theme: SIM_CHANNELS.THEME,
  downloads: SIM_CHANNELS.DOWNLOADS,
  'mcp-approval': SIM_CHANNELS.MCP_APPROVAL
};

const themeArg = process.argv.find(a => a.startsWith('--neemo-theme='));

const neemoSim = {
  initialTheme: (themeArg ? themeArg.split('=')[1] : 'dark') as 'dark' | 'light',
  getConfig: (): Promise<SimConfig | null> => ipcRenderer.invoke(SIM_CHANNELS.GET_CONFIG),
  /**
   * Attach capture (+ docked DevTools when `devtools` is true) to the page
   * webview. Resolves before the page should load.
   */
  attach: (pageId: number, opts: { devtools?: boolean } = {}): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(SIM_CHANNELS.ATTACH, { pageId, devtools: opts.devtools !== false }),
  /** Make sure DevTools is open (re-creates it if it was closed). */
  attachDevTools: (): Promise<boolean> => ipcRenderer.invoke(SIM_CHANNELS.ATTACH_DEVTOOLS),
  /** Close the DevTools frontend to free its memory (opening DevTools again re-creates it). */
  releaseDevTools: (): Promise<boolean> => ipcRenderer.invoke(SIM_CHANNELS.RELEASE_DEVTOOLS),
  /** Where the native DevTools view should be drawn (window coordinates, DIP). */
  setDevToolsBounds: (bounds: { x: number; y: number; width: number; height: number; visible: boolean }): void =>
    ipcRenderer.send(SIM_CHANNELS.DEVTOOLS_BOUNDS, bounds),
  showDevToolsPanel: (panel: 'console' | 'network' | 'elements'): Promise<boolean> =>
    ipcRenderer.invoke(SIM_CHANNELS.SHOW_DEVTOOLS_PANEL, panel),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke(SIM_CHANNELS.OPEN_EXTERNAL, url),
  probe: (url: string): Promise<boolean> => ipcRenderer.invoke(SIM_CHANNELS.PROBE, url),
  startProject: (): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke(SIM_CHANNELS.START_PROJECT),
  focusMain: (): Promise<void> => ipcRenderer.invoke(SIM_CHANNELS.FOCUS_MAIN),
  /** Save Neemo's theme (applies to the app and every Neemo browser window). */
  setTheme: (theme: 'dark' | 'light' | 'system'): Promise<string | null> => ipcRenderer.invoke(SIM_CHANNELS.SET_THEME, theme),
  /** This project's downloads (newest first) and the folder they are saved to. */
  listDownloads: (): Promise<{ items: DownloadEntry[]; directory: string }> => ipcRenderer.invoke(SIM_CHANNELS.DOWNLOADS_LIST),
  downloadAction: (action: DownloadAction, id?: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(SIM_CHANNELS.DOWNLOADS_ACTION, { action, id }),
  /** Screenshot of the visible page as a PNG data URL. */
  capturePage: (): Promise<{ ok: boolean; dataUrl?: string; devtoolsDataUrl?: string; url?: string; error?: string }> => ipcRenderer.invoke(SIM_CHANNELS.CAPTURE_PAGE),
  copyImage: (dataUrl: string): Promise<boolean> => ipcRenderer.invoke(SIM_CHANNELS.COPY_IMAGE, dataUrl),
  saveImage: (dataUrl: string, name?: string): Promise<{ ok: boolean; path?: string; canceled?: boolean }> =>
    ipcRenderer.invoke(SIM_CHANNELS.SAVE_IMAGE, { dataUrl, name }),
  resolveApproval: (
    approvalId: string,
    approved: boolean,
    alwaysAllowScope?: 'tool' | 'tool_package' | 'tool_project'
  ): Promise<boolean> => ipcRenderer.invoke(SIM_CHANNELS.RESOLVE_APPROVAL, { approvalId, approved, alwaysAllowScope }),
  on: (event: SimEvent, callback: (payload: any) => void): (() => void) => {
    const channel = EVENT_CHANNELS[event];
    const listener = (_e: unknown, payload: any) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  }
};

contextBridge.exposeInMainWorld('neemoSim', neemoSim);
exposeWindowControls();

export type NeemoSimAPI = typeof neemoSim;
