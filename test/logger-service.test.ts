import { describe, it, expect, beforeEach } from 'vitest';
import { LoggerService } from '../src/main/services/logger-service';
import { LogEntry } from '../src/shared/types';

let seq = 0;
const line = (projectId: string, text: string): LogEntry => ({
  id: `l${++seq}`,
  projectId,
  projectName: projectId,
  timestamp: Date.now(),
  stream: 'stdout',
  text,
  isError: false
});

describe('LoggerService', () => {
  const svc = LoggerService as unknown as { MAX_CHARS_PER_PROJECT: number; MAX_ALL_CHARS: number };

  beforeEach(() => LoggerService.clearLogs());

  it('keeps the newest lines within the line cap', () => {
    for (let i = 0; i < 2600; i++) LoggerService.addLog(line('p', `line ${i}`));
    const logs = LoggerService.getLogs('p', 5000);
    expect(logs).toHaveLength(2000);
    expect(logs[logs.length - 1].text).toBe('line 2599');
  });

  it('drops the oldest output once the text budget is exceeded', () => {
    const per = svc.MAX_CHARS_PER_PROJECT;
    const all = svc.MAX_ALL_CHARS;
    svc.MAX_CHARS_PER_PROJECT = 100;
    svc.MAX_ALL_CHARS = 1000;
    try {
      for (let i = 0; i < 5; i++) LoggerService.addLog(line('p', `${i}`.repeat(40)));
      const logs = LoggerService.getLogs('p', 100);
      // 40 chars each, 100 budget: only the two newest fit.
      expect(logs.map(l => l.text[0])).toEqual(['3', '4']);
      // A single entry larger than the budget is still kept (newest output is never lost).
      LoggerService.addLog(line('p', 'x'.repeat(500)));
      expect(LoggerService.getLogs('p', 100).map(l => l.text.length)).toEqual([500]);
    } finally {
      svc.MAX_CHARS_PER_PROJECT = per;
      svc.MAX_ALL_CHARS = all;
    }
  });

  it('strips ANSI codes only when present', () => {
    const plain = line('p', 'compiled successfully');
    LoggerService.addLog(plain);
    expect(LoggerService.getLogs('p', 1)[0]).toBe(plain);
    LoggerService.addLog(line('p', '\u001b[32mgreen\u001b[0m'));
    expect(LoggerService.getLogs('p', 1)[0].text).toBe('green');
  });
});
