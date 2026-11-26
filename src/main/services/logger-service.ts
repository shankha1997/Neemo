import { LogEntry } from '../../shared/types';

/** Lines kept beyond the cap before trimming, so trimming is one splice per batch instead of a shift per line. */
const TRIM_SLACK = 256;
const ANSI_PATTERN = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

export class LoggerService {
  private static MAX_LOGS_PER_PROJECT = 2000;
  private static MAX_ALL_LOGS = 5000;
  /**
   * Text budgets (characters). An entry is a whole stdout chunk, which can be
   * tens of kB (build tables, stack dumps), so a line cap alone doesn't bound
   * memory. Past a budget the oldest output goes first; the newest is kept.
   */
  private static MAX_CHARS_PER_PROJECT = 4 * 1024 * 1024;
  private static MAX_ALL_CHARS = 8 * 1024 * 1024;
  private static logsByProject: Map<string, LogEntry[]> = new Map();
  private static charsByProject: Map<string, number> = new Map();
  private static allLogs: LogEntry[] = [];
  private static allChars = 0;

  public static addLog(entry: LogEntry): void {
    // Dev-server output is already cleaned by cleanAnsi; only copy the entry when there is something to strip.
    const sanitizedText = this.stripAnsi(entry.text);
    const cleanedEntry = sanitizedText === entry.text ? entry : { ...entry, text: sanitizedText };
    const size = cleanedEntry.text.length;

    let projLogs = this.logsByProject.get(entry.projectId);
    if (!projLogs) {
      projLogs = [];
      this.logsByProject.set(entry.projectId, projLogs);
    }
    projLogs.push(cleanedEntry);
    let projChars = (this.charsByProject.get(entry.projectId) || 0) + size;
    if (projLogs.length > this.MAX_LOGS_PER_PROJECT + TRIM_SLACK || projChars > this.MAX_CHARS_PER_PROJECT) {
      projChars -= this.trim(projLogs, this.MAX_LOGS_PER_PROJECT, projChars, this.MAX_CHARS_PER_PROJECT);
    }
    this.charsByProject.set(entry.projectId, projChars);

    this.allLogs.push(cleanedEntry);
    this.allChars += size;
    if (this.allLogs.length > this.MAX_ALL_LOGS + TRIM_SLACK || this.allChars > this.MAX_ALL_CHARS) {
      this.allChars -= this.trim(this.allLogs, this.MAX_ALL_LOGS, this.allChars, this.MAX_ALL_CHARS);
    }
  }

  /** Drop the oldest entries until both caps hold (always keeps the newest). Returns the characters removed. */
  private static trim(list: LogEntry[], maxCount: number, chars: number, maxChars: number): number {
    let drop = Math.max(0, list.length - maxCount);
    let removed = 0;
    for (let i = 0; i < drop; i++) removed += list[i].text.length;
    while (drop < list.length - 1 && chars - removed > maxChars) removed += list[drop++].text.length;
    if (drop) list.splice(0, drop);
    return removed;
  }

  public static getLogs(projectId?: string, limit: number = 500): LogEntry[] {
    const cap = projectId ? this.MAX_LOGS_PER_PROJECT : this.MAX_ALL_LOGS;
    const n = Math.min(limit, cap);
    if (projectId) {
      const logs = this.logsByProject.get(projectId) || [];
      return logs.slice(-n);
    }
    return this.allLogs.slice(-n);
  }

  public static clearLogs(projectId?: string): void {
    if (projectId) {
      this.logsByProject.delete(projectId);
      this.charsByProject.delete(projectId);
      this.allLogs = this.allLogs.filter(l => l.projectId !== projectId);
      this.allChars = this.allLogs.reduce((n, l) => n + l.text.length, 0);
    } else {
      this.logsByProject.clear();
      this.charsByProject.clear();
      this.allLogs = [];
      this.allChars = 0;
    }
  }

  public static stripAnsi(text: string): string {
    // Standard ANSI escape regex — skipped entirely for text without an escape byte.
    if (text.indexOf('\u001b') === -1 && text.indexOf('\u009b') === -1) return text;
    return text.replace(ANSI_PATTERN, '');
  }
}
