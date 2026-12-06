import { describe, expect, it } from 'vitest';
import { fromConsole, fromLog, fromNetwork, LogItem, mergeByTime } from '../src/renderer/components/workspace/logStream';
import type { ConsoleEntry, LogEntry, NetworkRequestEntry } from '../src/shared/types';

const log = (id: string, timestamp: number, extra: Partial<LogEntry> = {}): LogEntry => ({
  id, projectId: 'p', projectName: 'p', timestamp, stream: 'stdout', text: `line ${id}\n`, isError: false, ...extra
});
const req = (extra: Partial<NetworkRequestEntry>): NetworkRequestEntry =>
  ({ id: 'r', projectId: 'p', name: 'x', url: 'http://localhost/api', method: 'GET', status: 200, statusText: 'OK', type: 'fetch',
     sizeBytes: 0, transferredBytes: 0, timeMs: 12.4, startTimeOffsetMs: 0, timestamp: 5, ...extra }) as NetworkRequestEntry;

describe('log stream', () => {
  it('merges time-ordered lists into one ordered stream', () => {
    const a = [1, 4, 9].map(t => fromLog(log(`a${t}`, t)));
    const b = [2, 3, 10].map(t => fromLog(log(`b${t}`, t)));
    const c: LogItem[] = [];
    expect(mergeByTime([a, b, c]).map(i => i.time)).toEqual([1, 2, 3, 4, 9, 10]);
  });

  it('maps server streams to kinds and levels', () => {
    expect(fromLog(log('1', 1, { stream: 'system' })).kind).toBe('neemo');
    expect(fromLog(log('2', 1, { stream: 'stderr' })).level).toBe('warning');
    expect(fromLog(log('3', 1, { isError: true })).level).toBe('error');
    expect(fromLog(log('4', 1)).text).toBe('line 4');
  });

  it('keeps only failed or HTTP-error requests', () => {
    expect(fromNetwork(req({}))).toBeNull();
    expect(fromNetwork(req({ status: 404, statusText: 'Not Found' }))).toMatchObject({ level: 'warning', text: 'GET http://localhost/api → 404 Not Found · 12 ms' });
    expect(fromNetwork(req({ status: 500 }))?.level).toBe('error');
    expect(fromNetwork(req({ status: 0, failed: true, errorText: 'net::ERR_CONNECTION_REFUSED' }))?.text).toContain('failed · net::ERR_CONNECTION_REFUSED');
    // Aborted after a 200 arrived: not a problem (same rule as Chrome DevTools).
    expect(fromNetwork(req({ failed: true, canceled: true, status: 200 }))).toBeNull();
  });

  it('drops console navigation markers and failed-load duplicates', () => {
    const base = { id: 'c', projectId: 'p', timestamp: 1, level: 'error', text: 'x' } as ConsoleEntry;
    expect(fromConsole({ ...base, source: 'navigation' })).toBeNull();
    expect(fromConsole({ ...base, source: 'network' })).toBeNull();
    expect(fromConsole({ ...base, source: 'exception', url: 'http://h/src/App.tsx', lineNumber: 8 })).toMatchObject({ kind: 'console', level: 'error', where: 'App.tsx:8' });
  });
});
