import { describe, expect, it } from 'vitest';
import {
  downloadProgress,
  downloadStatusText,
  fileExtension,
  formatTimeLeft,
  isExecutableFile,
  sanitizeFileName,
  uniqueFileName
} from '../src/shared/download-utils';
import { stepZoom, clampZoom, zoomPercent } from '../src/shared/zoom';
import { DownloadEntry } from '../src/shared/types';

function entry(patch: Partial<DownloadEntry>): DownloadEntry {
  return {
    id: 'dl-1',
    projectId: 'p',
    url: 'http://localhost:4300/api/export',
    filename: 'report.xlsx',
    savePath: 'C:\\Users\\me\\Downloads\\report.xlsx',
    mimeType: 'application/vnd.ms-excel',
    totalBytes: 0,
    receivedBytes: 0,
    state: 'progressing',
    startTime: 0,
    canResume: false,
    ...patch
  };
}

describe('download file names', () => {
  it('numbers clashing names like Chrome', () => {
    const taken = new Set(['report.xlsx', 'report (1).xlsx']);
    expect(uniqueFileName('report.xlsx', n => taken.has(n))).toBe('report (2).xlsx');
    expect(uniqueFileName('fresh.csv', n => taken.has(n))).toBe('fresh.csv');
  });

  it('keeps double extensions and extension-less names intact', () => {
    expect(uniqueFileName('backup.tar.gz', n => n === 'backup.tar.gz')).toBe('backup (1).tar.gz');
    expect(uniqueFileName('README', n => n === 'README')).toBe('README (1)');
    expect(uniqueFileName('.env', n => n === '.env')).toBe('.env (1)');
  });

  it('sanitizes names Windows cannot create', () => {
    expect(sanitizeFileName('a<b>:c"d/e\\f|g?h*.txt')).toBe('a_b__c_d_e_f_g_h_.txt');
    expect(sanitizeFileName('trailing. . ')).toBe('trailing');
    expect(sanitizeFileName('CON.txt')).toBe('_CON.txt');
    expect(sanitizeFileName('')).toBe('download');
    expect(sanitizeFileName('???')).toBe('download');
  });

  it('detects extensions and executables', () => {
    expect(fileExtension('Archive.TAR.GZ')).toBe('.tar.gz'.slice(1));
    expect(fileExtension('photo.PNG')).toBe('png');
    expect(fileExtension('Makefile')).toBe('');
    expect(isExecutableFile('setup.exe')).toBe(true);
    expect(isExecutableFile('run.BAT')).toBe(true);
    expect(isExecutableFile('report.xlsx')).toBe(false);
  });
});

describe('download status', () => {
  it('shows size, progress and time left while downloading', () => {
    const e = entry({ totalBytes: 10 * 1024 * 1024, receivedBytes: 4 * 1024 * 1024, speed: 1024 * 1024 });
    expect(downloadStatusText(e)).toBe('4.0 MB of 10.0 MB · 6 s left');
    expect(downloadProgress(e)).toBeCloseTo(0.4);
  });

  it('handles unknown sizes', () => {
    const e = entry({ receivedBytes: 2048, speed: 512 });
    expect(downloadStatusText(e)).toBe('2.0 kB · 512 B/s');
    expect(downloadProgress(e)).toBeNull();
  });

  it('describes finished, paused, failed and deleted downloads', () => {
    expect(downloadStatusText(entry({ state: 'completed', totalBytes: 1536, receivedBytes: 1536 }))).toBe('1.5 kB · Done');
    expect(downloadStatusText(entry({ state: 'completed', totalBytes: 1536, missing: true }))).toBe('Deleted');
    expect(downloadStatusText(entry({ state: 'paused', totalBytes: 2048, receivedBytes: 1024 }))).toBe('Paused · 1.0 kB of 2.0 kB');
    expect(downloadStatusText(entry({ state: 'cancelled' }))).toBe('Cancelled');
    expect(downloadStatusText(entry({ state: 'interrupted' }))).toBe('Failed — network or server error');
    expect(downloadProgress(entry({ state: 'completed' }))).toBe(1);
  });

  it('formats time left', () => {
    expect(formatTimeLeft(0.2)).toBe('1 s left');
    expect(formatTimeLeft(150)).toBe('3 min left');
    expect(formatTimeLeft(7200)).toBe('2 h left');
    expect(formatTimeLeft(Infinity)).toBe('');
  });
});

describe('zoom steps', () => {
  it('steps through Chrome zoom levels', () => {
    expect(stepZoom(1, 'in')).toBe(1.1);
    expect(stepZoom(1.1, 'in')).toBe(1.25);
    expect(stepZoom(1, 'out')).toBe(0.9);
    expect(stepZoom(0.9, 'out')).toBe(0.8);
    expect(stepZoom(1.75, 'reset')).toBe(1);
  });

  it('snaps off-step values and stops at the ends', () => {
    expect(stepZoom(1.2, 'in')).toBe(1.25);
    expect(stepZoom(1.2, 'out')).toBe(1.1);
    expect(stepZoom(5, 'in')).toBe(5);
    expect(stepZoom(0.25, 'out')).toBe(0.25);
  });

  it('clamps and formats', () => {
    expect(clampZoom(12)).toBe(5);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(zoomPercent(1.1)).toBe(110);
    expect(zoomPercent(0.33)).toBe(33);
  });
});
