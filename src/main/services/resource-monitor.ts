import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import os from 'os';
import type { ResourceSnapshot } from '../../shared/types';
import { StorageService } from './storage-service';
import { computeProjectUsage, parseProcessLines, ProcSample } from './resource-usage';

const INTERVAL_MS = 2000;

/**
 * One long-lived PowerShell reads the process table each time Node writes a
 * line to its stdin (so it costs one PowerShell start, not one per sample, and
 * it exits by itself when Neemo goes away and stdin closes).
 */
const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$q = 'SELECT ProcessId,ParentProcessId,KernelModeTime,UserModeTime,WorkingSetSize,PrivatePageCount,ReadTransferCount,WriteTransferCount FROM Win32_Process'
while ($null -ne [Console]::In.ReadLine()) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($p in Get-CimInstance -Query $q) {
    [void]$sb.Append("$($p.ProcessId),$($p.ParentProcessId),$($p.KernelModeTime + $p.UserModeTime),$($p.WorkingSetSize),$($p.PrivatePageCount),$($p.ReadTransferCount),$($p.WriteTransferCount)\`n")
  }
  [void]$sb.Append("END $([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())\`n")
  [Console]::Out.Write($sb.ToString())
  [Console]::Out.Flush()
}
`;

/**
 * Samples CPU / memory / I/O of every running project's process tree, only
 * while a window shows it (Resources view) — the WMI query isn't free.
 */
export class ResourceMonitor {
  private static watchers = new Set<number>();
  private static child: ChildProcessWithoutNullStreams | null = null;
  private static timer: NodeJS.Timeout | null = null;
  private static buffer = '';
  private static waiting = false;
  private static prev: { at: number; procs: Map<number, ProcSample> } | null = null;
  private static prevCpu: { idle: number; total: number } | null = null;
  private static listener: ((snap: ResourceSnapshot) => void) | null = null;

  public static onSample(cb: (snap: ResourceSnapshot) => void): void {
    this.listener = cb;
  }

  public static setWatching(id: number, on: boolean): void {
    if (on) this.watchers.add(id);
    else this.watchers.delete(id);
    if (this.watchers.size > 0) this.start();
    else this.stop();
  }

  private static start(): void {
    if (this.timer || process.platform !== 'win32') return;
    this.tick();
    this.timer = setInterval(() => this.tick(), INTERVAL_MS);
  }

  public static stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.child?.stdin.end();
    this.child?.kill();
    this.child = null;
    this.prev = null;
    this.prevCpu = null;
    this.waiting = false;
    this.buffer = '';
  }

  private static ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child;
    const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      windowsHide: true
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onData(chunk));
    child.stderr.resume();
    child.on('exit', () => {
      if (this.child === child) {
        this.child = null;
        this.waiting = false;
        this.buffer = '';
      }
    });
    child.on('error', () => undefined);
    this.child = child;
    return child;
  }

  private static tick(): void {
    if (this.waiting) return; // the last query hasn't answered yet: skip rather than pile up
    this.waiting = true;
    this.ensureChild().stdin.write('\n');
  }

  private static onData(chunk: string): void {
    this.buffer += chunk;
    let end: RegExpExecArray | null;
    while ((end = /^END (\d+)\r?$/m.exec(this.buffer))) {
      const text = this.buffer.slice(0, end.index);
      const at = Number(end[1]) || Date.now();
      this.buffer = this.buffer.slice(end.index + end[0].length).replace(/^\r?\n/, '');
      this.waiting = false;
      this.emit(at, parseProcessLines(text));
    }
  }

  private static systemCpu(): number {
    let idle = 0;
    let total = 0;
    for (const c of os.cpus()) {
      idle += c.times.idle;
      total += c.times.idle + c.times.user + c.times.sys + c.times.irq + c.times.nice;
    }
    const prev = this.prevCpu;
    this.prevCpu = { idle, total };
    if (!prev || total <= prev.total) return 0;
    return Math.max(0, Math.min(100, (1 - (idle - prev.idle) / (total - prev.total)) * 100));
  }

  private static emit(at: number, procs: ProcSample[]): void {
    const roots: Record<string, number> = {};
    for (const p of StorageService.getProjects()) {
      if (p.pid && (p.status === 'running' || p.status === 'starting')) roots[p.id] = p.pid;
    }
    const prev = this.prev;
    const elapsed = prev ? at - prev.at : INTERVAL_MS;
    const projects = computeProjectUsage(prev?.procs ?? null, procs, elapsed, os.cpus().length, roots);
    this.prev = { at, procs: new Map(procs.map(p => [p.pid, p])) };
    const systemCpuPercent = this.systemCpu();
    if (!prev) return; // first sample only sets the baseline for rates
    this.listener?.({
      at,
      intervalMs: elapsed,
      cores: os.cpus().length,
      totalMemBytes: os.totalmem(),
      usedMemBytes: os.totalmem() - os.freemem(),
      systemCpuPercent,
      projects
    });
  }
}
