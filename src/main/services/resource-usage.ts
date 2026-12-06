/**
 * Per-project CPU / memory / disk numbers from two process-table snapshots.
 * No Electron imports — unit-tested in test/resource-usage.test.ts.
 *
 * A project's usage is the sum over its process tree: the process Neemo
 * started (the shell around `npm run dev`) or the one listening on its port
 * (an attached server), and every descendant of it.
 */
import type { ProjectResourceSample } from '../../shared/types';

export interface ProcSample {
  pid: number;
  ppid: number;
  /** Kernel + user CPU time in 100 ns units (Win32_Process). */
  cpu: number;
  workingSet: number;
  privateBytes: number;
  readBytes: number;
  writeBytes: number;
}

/** Lines of "pid,ppid,cpu,ws,private,read,write" as printed by the sampler script. */
export function parseProcessLines(text: string): ProcSample[] {
  const out: ProcSample[] = [];
  for (const line of text.split(/\r?\n/)) {
    const f = line.split(',');
    if (f.length < 7) continue;
    const n = f.map(v => Number(v) || 0);
    if (!n[0]) continue;
    out.push({ pid: n[0], ppid: n[1], cpu: n[2], workingSet: n[3], privateBytes: n[4], readBytes: n[5], writeBytes: n[6] });
  }
  return out;
}

/** The root and every descendant (cycle-safe: Windows reuses parent ids). */
export function processTree(root: number, byParent: Map<number, number[]>): number[] {
  const seen = new Set<number>([root]);
  const stack = [root];
  while (stack.length) {
    for (const child of byParent.get(stack.pop()!) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        stack.push(child);
      }
    }
  }
  return [...seen];
}

export function computeProjectUsage(
  prev: Map<number, ProcSample> | null,
  current: ProcSample[],
  elapsedMs: number,
  cores: number,
  roots: Record<string, number>
): Record<string, ProjectResourceSample> {
  const byPid = new Map<number, ProcSample>();
  const byParent = new Map<number, number[]>();
  for (const p of current) {
    byPid.set(p.pid, p);
    if (p.ppid !== p.pid) {
      const list = byParent.get(p.ppid);
      if (list) list.push(p.pid);
      else byParent.set(p.ppid, [p.pid]);
    }
  }

  const result: Record<string, ProjectResourceSample> = {};
  const seconds = Math.max(elapsedMs, 1) / 1000;
  for (const [projectId, root] of Object.entries(roots)) {
    if (!byPid.has(root)) continue;
    const s: ProjectResourceSample = {
      cpuPercent: 0,
      memoryBytes: 0,
      privateBytes: 0,
      readBps: 0,
      writeBps: 0,
      readTotal: 0,
      writeTotal: 0,
      processCount: 0
    };
    let cpuDelta = 0;
    for (const pid of processTree(root, byParent)) {
      const p = byPid.get(pid);
      if (!p) continue;
      s.processCount++;
      s.memoryBytes += p.workingSet;
      s.privateBytes += p.privateBytes;
      s.readTotal += p.readBytes;
      s.writeTotal += p.writeBytes;
      const before = prev?.get(pid);
      // A process that is new (or a reused pid whose counters went back) has no rate yet.
      if (before && p.cpu >= before.cpu && p.readBytes >= before.readBytes && p.writeBytes >= before.writeBytes) {
        cpuDelta += p.cpu - before.cpu;
        s.readBps += (p.readBytes - before.readBytes) / seconds;
        s.writeBps += (p.writeBytes - before.writeBytes) / seconds;
      }
    }
    // 100 ns units → ms, as a share of all cores (what Task Manager shows).
    s.cpuPercent = Math.min(100, (cpuDelta / 10_000 / Math.max(elapsedMs, 1) / Math.max(cores, 1)) * 100);
    result[projectId] = s;
  }
  return result;
}
