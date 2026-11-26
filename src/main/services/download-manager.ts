import { app, BrowserWindow, dialog, DownloadItem, Session, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import { DownloadAction, DownloadEntry } from '../../shared/types';
import { isActiveDownload, isExecutableFile, sanitizeFileName, uniqueFileName } from '../../shared/download-utils';

const MAX_PER_PROJECT = 100;
const PROGRESS_PUSH_MS = 250;

/**
 * Files downloaded by each project's Neemo browser. Like Chrome, downloads go
 * straight to the user's Downloads folder (with `name (1).ext` on clashes)
 * and are listed per project while Neemo runs.
 */
export class DownloadManager {
  /** projectId → entries, newest first */
  private static entries = new Map<string, DownloadEntry[]>();
  /** entry id → live Electron item (only while downloading) */
  private static items = new Map<string, DownloadItem>();
  private static sessions = new Map<string, Session>();
  /** Lower-cased save paths of downloads still being written. */
  private static reserved = new Set<string>();
  private static listeners = new Set<(projectId: string) => void>();
  private static timers = new Map<string, ReturnType<typeof setTimeout>>();
  private static tracked = new WeakSet<Session>();
  private static seq = 0;

  public static onChange(cb: (projectId: string) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Record every download started from this project's browser session. */
  public static track(ses: Session, projectId: string): void {
    this.sessions.set(projectId, ses);
    if (this.tracked.has(ses)) return;
    this.tracked.add(ses);
    ses.on('will-download', (_event, item) => this.begin(projectId, item));
  }

  /** The user's Downloads folder (NEEMO_DOWNLOADS_DIR overrides it, e.g. for test runs). */
  public static directory(): string {
    return process.env.NEEMO_DOWNLOADS_DIR || app.getPath('downloads');
  }

  private static diskCheckedAt = new Map<string, number>();

  /**
   * Current entries (newest first); completed files are re-checked on disk —
   * at most every couple of seconds, since progress ticks list them several
   * times a second while a download runs.
   */
  public static list(projectId: string, fresh = false): DownloadEntry[] {
    const list = this.entries.get(projectId) || [];
    const now = Date.now();
    if (fresh || now - (this.diskCheckedAt.get(projectId) || 0) > 2000) {
      this.diskCheckedAt.set(projectId, now);
      for (const e of list) {
        if (e.state === 'completed') e.missing = !fs.existsSync(e.savePath);
      }
    }
    return list.map(e => ({ ...e }));
  }

  public static async act(
    projectId: string,
    action: DownloadAction,
    id?: string,
    parent?: BrowserWindow | null
  ): Promise<{ ok: boolean; error?: string }> {
    if (action === 'open-folder') {
      const dir = this.directory();
      const error = await shell.openPath(dir);
      return error ? { ok: false, error } : { ok: true };
    }
    if (action === 'clear-finished') {
      const list = this.entries.get(projectId) || [];
      this.entries.set(
        projectId,
        list.filter(e => isActiveDownload(e) || this.items.has(e.id))
      );
      this.changed(projectId, true);
      return { ok: true };
    }

    const entry = (this.entries.get(projectId) || []).find(e => e.id === id);
    if (!entry) return { ok: false, error: 'This download is no longer in the list.' };
    const item = this.items.get(entry.id);

    switch (action) {
      case 'pause':
        if (item && !item.isPaused()) item.pause();
        break;
      case 'resume':
        if (item && item.canResume()) item.resume();
        else return { ok: false, error: 'This download can no longer be resumed — retry it instead.' };
        break;
      case 'cancel':
        item?.cancel();
        break;
      case 'open': {
        if (!fs.existsSync(entry.savePath)) {
          entry.missing = true;
          this.changed(projectId, true);
          return { ok: false, error: 'The file was moved or deleted.' };
        }
        if (isExecutableFile(entry.savePath) && parent && !parent.isDestroyed()) {
          const { response } = await dialog.showMessageBox(parent, {
            type: 'warning',
            buttons: ['Open', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
            title: 'Open file?',
            message: `Open ${entry.filename}?`,
            detail: 'This type of file can run code on your computer. Only open it if you trust where it came from.'
          });
          if (response !== 0) return { ok: true };
        }
        const error = await shell.openPath(entry.savePath);
        if (error) return { ok: false, error };
        break;
      }
      case 'show':
        if (fs.existsSync(entry.savePath)) shell.showItemInFolder(entry.savePath);
        else await shell.openPath(path.dirname(entry.savePath));
        break;
      case 'retry': {
        const ses = this.sessions.get(projectId);
        if (!ses || /^blob:/i.test(entry.url)) return { ok: false, error: 'This download was generated by the page — trigger it from the page again.' };
        this.remove(projectId, entry.id);
        ses.downloadURL(entry.url);
        break;
      }
      case 'trash':
        if (fs.existsSync(entry.savePath)) {
          try {
            await shell.trashItem(entry.savePath);
          } catch (err) {
            return { ok: false, error: `Could not move the file to the Recycle Bin: ${(err as Error).message}` };
          }
        }
        this.remove(projectId, entry.id);
        break;
      case 'remove':
        if (item) item.cancel();
        this.remove(projectId, entry.id);
        break;
    }
    return { ok: true };
  }

  // ----------------------------------------------------------------- internal

  private static begin(projectId: string, item: DownloadItem): void {
    const dir = this.directory();
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* the save will fail and report itself */
    }
    const name = uniqueFileName(sanitizeFileName(item.getFilename()), candidate => {
      const full = path.join(dir, candidate);
      return this.reserved.has(full.toLowerCase()) || fs.existsSync(full);
    });
    const savePath = path.join(dir, name);
    // Setting the path here (synchronously) skips Electron's save dialog.
    item.setSavePath(savePath);
    this.reserved.add(savePath.toLowerCase());

    const entry: DownloadEntry = {
      id: `dl-${Date.now().toString(36)}-${++this.seq}`,
      projectId,
      url: item.getURL(),
      filename: name,
      savePath,
      mimeType: item.getMimeType(),
      totalBytes: item.getTotalBytes(),
      receivedBytes: item.getReceivedBytes(),
      state: 'progressing',
      startTime: Date.now(),
      canResume: false,
      speed: 0
    };
    const list = this.entries.get(projectId) || [];
    list.unshift(entry);
    // Drop the oldest finished entries past the cap.
    while (list.length > MAX_PER_PROJECT) {
      const idx = list.map(e => isActiveDownload(e)).lastIndexOf(false);
      if (idx < 0) break;
      list.splice(idx, 1);
    }
    this.entries.set(projectId, list);
    this.items.set(entry.id, item);

    item.on('updated', () => {
      this.sync(entry, item);
      this.changed(projectId);
    });
    item.once('done', (_event, state) => {
      this.sync(entry, item, state);
      entry.endTime = Date.now();
      entry.speed = 0;
      entry.canResume = false;
      this.items.delete(entry.id);
      this.reserved.delete(savePath.toLowerCase());
      this.changed(projectId, true);
    });
    this.changed(projectId, true);
  }

  private static sync(entry: DownloadEntry, item: DownloadItem, doneState?: 'completed' | 'cancelled' | 'interrupted'): void {
    entry.receivedBytes = item.getReceivedBytes();
    entry.totalBytes = item.getTotalBytes();
    const state = doneState ?? item.getState();
    entry.state = state === 'progressing' && item.isPaused() ? 'paused' : state;
    entry.canResume = !doneState && item.canResume();
    entry.speed = entry.state === 'progressing' ? item.getCurrentBytesPerSecond() : 0;
    const saved = item.getSavePath();
    if (saved) {
      entry.savePath = saved;
      entry.filename = path.basename(saved);
    }
  }

  private static remove(projectId: string, id: string): void {
    const list = this.entries.get(projectId) || [];
    this.entries.set(
      projectId,
      list.filter(e => e.id !== id)
    );
    this.changed(projectId, true);
  }

  /** Progress ticks are coalesced; state changes go out immediately. */
  private static changed(projectId: string, immediate = false): void {
    const pending = this.timers.get(projectId);
    if (immediate) {
      if (pending) clearTimeout(pending);
      this.timers.delete(projectId);
      this.emit(projectId);
      return;
    }
    if (pending) return;
    this.timers.set(
      projectId,
      setTimeout(() => {
        this.timers.delete(projectId);
        this.emit(projectId);
      }, PROGRESS_PUSH_MS)
    );
  }

  private static emit(projectId: string): void {
    for (const l of this.listeners) {
      try {
        l(projectId);
      } catch (err) {
        console.error('[Neemo] download listener failed', err);
      }
    }
  }
}
