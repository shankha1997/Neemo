import { DownloadEntry } from './types';

/** Extensions that run code when opened — opening one asks first. */
const EXECUTABLE_EXTENSIONS = new Set([
  'exe', 'msi', 'msix', 'appx', 'bat', 'cmd', 'com', 'scr', 'pif', 'ps1', 'psm1', 'vbs', 'vbe',
  'js', 'jse', 'wsf', 'wsh', 'hta', 'cpl', 'msc', 'jar', 'lnk', 'reg', 'url'
]);

const DOUBLE_EXTENSIONS = ['.tar.gz', '.tar.bz2', '.tar.xz', '.tar.zst'];

const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Make a server-suggested file name safe to create on Windows. */
export function sanitizeFileName(name: string): string {
  let clean = (name || '')
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim();
  if (!clean || /^_+$/.test(clean)) clean = 'download';
  if (RESERVED_NAMES.test(clean)) clean = `_${clean}`;
  return clean.length > 200 ? clean.slice(0, 200) : clean;
}

function splitExtension(name: string): [string, string] {
  const lower = name.toLowerCase();
  const double = DOUBLE_EXTENSIONS.find(ext => lower.endsWith(ext) && lower.length > ext.length);
  if (double) return [name.slice(0, -double.length), name.slice(-double.length)];
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return [name, ''];
  return [name.slice(0, dot), name.slice(dot)];
}

/** Chrome-style unique name: `report.xlsx` → `report (1).xlsx` while `taken` says the name is in use. */
export function uniqueFileName(name: string, taken: (candidate: string) => boolean): string {
  if (!taken(name)) return name;
  const [base, ext] = splitExtension(name);
  for (let n = 1; n < 10000; n++) {
    const candidate = `${base} (${n})${ext}`;
    if (!taken(candidate)) return candidate;
  }
  return `${base} (${Date.now()})${ext}`;
}

export function fileExtension(name: string): string {
  const [, ext] = splitExtension(name);
  return ext.replace(/^\./, '').toLowerCase();
}

export function isExecutableFile(name: string): boolean {
  return EXECUTABLE_EXTENSIONS.has(fileExtension(name));
}

export function formatSize(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} kB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTimeLeft(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s left`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min left`;
  return `${Math.round(seconds / 3600)} h left`;
}

export function isActiveDownload(e: Pick<DownloadEntry, 'state' | 'canResume'>): boolean {
  return e.state === 'progressing' || e.state === 'paused';
}

/** 0–1, or null when the size is unknown. */
export function downloadProgress(e: Pick<DownloadEntry, 'totalBytes' | 'receivedBytes' | 'state'>): number | null {
  if (e.state === 'completed') return 1;
  if (!e.totalBytes) return null;
  return Math.min(1, Math.max(0, e.receivedBytes / e.totalBytes));
}

/** The status line shown under a download's name. */
export function downloadStatusText(e: DownloadEntry): string {
  const ofTotal = e.totalBytes ? `${formatSize(e.receivedBytes)} of ${formatSize(e.totalBytes)}` : formatSize(e.receivedBytes);
  switch (e.state) {
    case 'progressing': {
      const parts = [ofTotal];
      if (e.speed && e.speed > 0) {
        if (e.totalBytes > e.receivedBytes) parts.push(formatTimeLeft((e.totalBytes - e.receivedBytes) / e.speed));
        else parts.push(`${formatSize(e.speed)}/s`);
      }
      return parts.filter(Boolean).join(' · ');
    }
    case 'paused':
      return `Paused · ${ofTotal}`;
    case 'completed':
      return e.missing ? 'Deleted' : `${formatSize(e.totalBytes || e.receivedBytes)} · Done`;
    case 'cancelled':
      return 'Cancelled';
    case 'interrupted':
      return e.canResume ? `Failed · ${ofTotal} — can resume` : 'Failed — network or server error';
  }
}
