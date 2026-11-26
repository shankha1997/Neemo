import net from 'net';
import { exec, execFile } from 'child_process';
import util from 'util';
import { ProjectMetadata, PortAllocationResult, PortConnectionInfo } from '../../shared/types';
import { DEFAULT_FALLBACK_SEQUENCE } from '../../shared/constants';

const execAsync = util.promisify(exec);
const execFileAsync = util.promisify(execFile);

/**
 * Run a console tool directly — no cmd.exe in between, so one process per
 * call instead of two — with a hidden window and a bounded wait.
 */
function runTool(file: string, args: string[], timeout = 8000): Promise<string> {
  return execFileAsync(file, args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }).then(r => String(r.stdout));
}

interface NetstatRow {
  protocol: string;
  localAddress: string;
  foreignAddress: string;
  state: string;
  pid: number;
  localPort: number;
}

/** Rows of `netstat -ano` (TCP rows have a state, UDP rows don't). */
function parseNetstat(stdout: string): NetstatRow[] {
  const rows: NetstatRow[] = [];
  for (const line of stdout.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4 || !/^(TCP|UDP)/i.test(parts[0])) continue;
    const localAddress = parts[1] || '';
    const colon = localAddress.lastIndexOf(':');
    const pid = parseInt(parts[parts.length - 1], 10);
    rows.push({
      protocol: parts[0],
      localAddress,
      foreignAddress: parts[2] || '',
      state: parts.length >= 5 ? parts[3] : '',
      pid: isNaN(pid) ? 0 : pid,
      localPort: colon === -1 ? NaN : parseInt(localAddress.slice(colon + 1), 10)
    });
  }
  return rows;
}

export class PortManager {
  // In-memory registry of allocated ports to prevent race conditions
  private static allocatedPorts: Map<number, string> = new Map(); // port -> projectId

  /**
   * Check if a specific TCP port is available on localhost (dual-stack: IPv4 and IPv6).
   * Fast in-memory socket probe with zero child process overhead (< 1ms).
   */
  public static isPortAvailable(port: number): Promise<boolean> {
    if (this.allocatedPorts.has(port)) {
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve) => {
      // 1. Test IPv4 bind
      const server4 = net.createServer();
      server4.once('error', () => {
        resolve(false);
      });

      server4.listen(port, '127.0.0.1', () => {
        // 2. Test IPv6 bind (catches Node/Vite listening on [::1])
        const server6 = net.createServer();
        server6.once('error', (err: any) => {
          server4.close(() => {
            if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
              resolve(false);
            } else {
              // IPv6 not supported on machine -> allow if IPv4 was free
              resolve(true);
            }
          });
        });

        server6.listen(port, '::1', () => {
          server6.close(() => {
            server4.close(() => {
              resolve(true);
            });
          });
        });
      });
    });
  }

  /**
   * True when something accepts TCP connections on the port (IPv4 or IPv6
   * loopback). Unlike isPortAvailable this does not depend on bind semantics,
   * so it correctly detects servers bound only to ::1 or 0.0.0.0.
   */
  public static isPortListening(port: number, timeoutMs = 600): Promise<boolean> {
    const tryHost = (host: string) =>
      new Promise<boolean>(resolve => {
        const socket = net.connect({ port, host });
        let settled = false;
        // Keep an error handler attached for the socket's whole life: a reset
        // arriving after we resolved must not become an uncaught exception.
        socket.on('error', () => undefined);
        const done = (ok: boolean) => {
          if (settled) return;
          settled = true;
          if (ok) {
            // Close politely (FIN, not RST) so the server never sees a reset.
            socket.resume();
            socket.end();
            setTimeout(() => socket.destroy(), 500).unref?.();
          } else {
            socket.destroy();
          }
          resolve(ok);
        };
        socket.setTimeout(timeoutMs, () => done(false));
        socket.once('connect', () => done(true));
        socket.once('error', () => done(false));
      });
    return Promise.all([tryHost('127.0.0.1'), tryHost('::1')]).then(([v4, v6]) => v4 || v6);
  }

  private static processInfoCache = new Map<number, { cmd: string; startedAt: number | null; at: number }>();
  private static processInfoInFlight = new Map<number, Promise<void>>();
  private static readonly PROCESS_INFO_TTL_MS = 5 * 60 * 1000;

  /**
   * Command line and start time of processes, from one PowerShell/CIM query
   * for all PIDs not already known (PowerShell is slow to start, so lookups
   * are batched, shared between concurrent callers and cached per PID).
   */
  public static async getProcessInfo(pids: number[]): Promise<Map<number, { cmd: string; startedAt: number | null }>> {
    const now = Date.now();
    const valid = Array.from(new Set(pids.filter(p => Number.isInteger(p) && p > 0)));
    const missing = valid.filter(p => {
      const c = this.processInfoCache.get(p);
      return !(c && now - c.at < this.PROCESS_INFO_TTL_MS) && !this.processInfoInFlight.has(p);
    });
    if (missing.length) {
      const job = (async () => {
        const found = new Map<number, { cmd: string; startedAt: number | null }>();
        if (process.platform === 'win32') {
          try {
            const filter = missing.map(p => `ProcessId=${p}`).join(' OR ');
            const script = `Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { '{0}|{1}|{2}' -f $_.ProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), $_.CommandLine }`;
            const out = await runTool('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], 10000);
            for (const line of out.split(/\r?\n/)) {
              const a = line.indexOf('|');
              const b = line.indexOf('|', a + 1);
              if (a < 0 || b < 0) continue;
              const pid = Number(line.slice(0, a));
              const started = Number(line.slice(a + 1, b));
              found.set(pid, { cmd: line.slice(b + 1).trim(), startedAt: Number.isFinite(started) && started > 0 ? started : null });
            }
          } catch {
            /* PowerShell unavailable: callers fall back */
          }
        }
        const at = Date.now();
        if (this.processInfoCache.size > 256) {
          for (const [pid, c] of this.processInfoCache) if (at - c.at >= this.PROCESS_INFO_TTL_MS) this.processInfoCache.delete(pid);
        }
        for (const p of missing) this.processInfoCache.set(p, { ...(found.get(p) ?? { cmd: '', startedAt: null }), at });
      })();
      for (const p of missing) this.processInfoInFlight.set(p, job);
      job.finally(() => missing.forEach(p => this.processInfoInFlight.delete(p)));
    }
    await Promise.all(valid.map(p => this.processInfoInFlight.get(p)).filter(Boolean));
    return new Map(valid.map(p => {
      const c = this.processInfoCache.get(p);
      return [p, { cmd: c?.cmd ?? '', startedAt: c?.startedAt ?? null }];
    }));
  }

  /** Full command line of a process (cached; used to tell projects that share a port apart). */
  public static async getProcessCommandLine(pid: number): Promise<string> {
    return (await this.getProcessInfo([pid])).get(pid)?.cmd ?? '';
  }

  /**
   * When each process started (epoch ms), so a server Neemo finds already
   * running shows its real uptime. Missing entries: unknown (use "now").
   */
  public static async getProcessStartTimes(pids: number[]): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    if (!pids.length) return out;
    for (const [pid, info] of await this.getProcessInfo(pids)) if (info.startedAt) out.set(pid, info.startedAt);
    return out;
  }

  /**
   * Decide which stopped projects are actually being served by a listening
   * port. Several projects often share a default port (4200, 5000…); only the
   * one that owns the listening process is reported, never all of them.
   */
  public static async resolveListeningProjects(
    projects: ProjectMetadata[],
    listening: Map<number, number>,
    reservedPorts: Set<number> = new Set()
  ): Promise<Map<string, { port: number; pid: number }>> {
    const byPort = new Map<number, ProjectMetadata[]>();
    for (const p of projects) {
      const port = p.allocatedPort || p.preferredPort || p.configuredPort;
      if (!port || reservedPorts.has(port) || !listening.has(port)) continue;
      byPort.set(port, [...(byPort.get(port) || []), p]);
    }

    const owners = new Map<string, { port: number; pid: number }>();
    for (const [port, candidates] of byPort) {
      const pid = listening.get(port)!;
      let owner: ProjectMetadata | undefined;
      if (candidates.length === 1) {
        owner = candidates[0];
      } else {
        owner = candidates.find(c => c.status === 'running' && c.pid === pid);
        if (!owner) {
          const cmd = (await this.getProcessCommandLine(pid)).toLowerCase().replace(/\//g, '\\');
          let best = 0;
          for (const c of candidates) {
            const dir = c.path.toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '');
            if (dir.length > best && cmd.includes(dir)) {
              owner = c;
              best = dir.length;
            }
          }
        }
      }
      if (owner) owners.set(owner.id, { port, pid });
    }
    return owners;
  }

  /**
   * First free port Neemo could use instead of a busy one, without reserving it.
   */
  public static async suggestFreePort(project: ProjectMetadata, busyPort: number): Promise<number | undefined> {
    const candidates: number[] = [
      ...(project.fallbackPorts && project.fallbackPorts.length > 0
        ? project.fallbackPorts
        : DEFAULT_FALLBACK_SEQUENCE.map((offset: number) => busyPort + offset))
    ];
    for (let p = busyPort + 1; p <= busyPort + 40; p++) candidates.push(p);
    for (const p of candidates) {
      if (p <= 0 || p > 65535 || p === busyPort) continue;
      if ((await this.isPortAvailable(p)) && !(await this.isPortListening(p, 250))) return p;
    }
    return undefined;
  }

  /**
   * Allocate a port for a project following preferred port, fallback sequence, and dynamic search.
   */
  public static async allocatePort(
    project: ProjectMetadata,
    customFallbacks?: number[]
  ): Promise<PortAllocationResult> {
    const preferred = project.preferredPort || project.configuredPort || 3000;
    const attemptedPorts: number[] = [];

    // 1. Try preferred port
    attemptedPorts.push(preferred);
    if (await this.isPortAvailable(preferred)) {
      this.allocatedPorts.set(preferred, project.id);
      return {
        success: true,
        port: preferred,
        isFallback: false,
        attemptedPorts
      };
    }

    // 2. Try configured fallback ports
    const fallbacks = customFallbacks && customFallbacks.length > 0
      ? customFallbacks
      : (project.fallbackPorts && project.fallbackPorts.length > 0
          ? project.fallbackPorts
          : DEFAULT_FALLBACK_SEQUENCE.map((offset: number) => preferred + offset));

    for (const port of fallbacks) {
      attemptedPorts.push(port);
      if (await this.isPortAvailable(port)) {
        this.allocatedPorts.set(port, project.id);
        return {
          success: true,
          port,
          isFallback: true,
          attemptedPorts
        };
      }
    }

    // 3. Dynamic search in range
    const searchStart = preferred < 10000 ? preferred + 1 : 3000;
    const maxPort = 65535;

    for (let p = searchStart; p < searchStart + 100 && p < maxPort; p++) {
      if (!attemptedPorts.includes(p)) {
        attemptedPorts.push(p);
        if (await this.isPortAvailable(p)) {
          this.allocatedPorts.set(p, project.id);
          return {
            success: true,
            port: p,
            isFallback: true,
            attemptedPorts
          };
        }
      }
    }

    return {
      success: false,
      port: null,
      reason: `Could not allocate an available port after attempting: ${attemptedPorts.slice(0, 10).join(', ')}...`,
      isFallback: true,
      attemptedPorts
    };
  }

  /**
   * Register a port as actively allocated to a project.
   */
  public static registerPort(port: number, projectId: string): void {
    this.allocatedPorts.set(port, projectId);
  }

  /**
   * Get all active TCP connections (listening and established sockets) for a given port.
   * Scans both IPv4 and IPv6 without protocol restrictions.
   */
  public static async getPortConnections(port: number): Promise<PortConnectionInfo[]> {
    try {
      const needle = `:${port}`;
      return (
        parseNetstat(await runTool('netstat', ['-ano']))
          // The rows `findstr :port` kept: the port appears in either address.
          .filter(r => r.localAddress.includes(needle) || r.foreignAddress.includes(needle))
          .map(r => ({
            protocol: r.protocol || 'TCP',
            localAddress: r.localAddress,
            foreignAddress: r.foreignAddress,
            state: r.state || 'UNKNOWN',
            pid: r.pid
          }))
      );
    } catch {
      return [];
    }
  }

  /**
   * Release an allocated port from the internal registry.
   */
  public static releasePort(port: number, projectId: string): void {
    if (this.allocatedPorts.get(port) === projectId) {
      this.allocatedPorts.delete(port);
    }
  }

  /**
   * Release all ports currently registered to a project.
   */
  public static releaseProjectPorts(projectId: string): void {
    for (const [port, id] of this.allocatedPorts.entries()) {
      if (id === projectId) {
        this.allocatedPorts.delete(port);
      }
    }
  }

  /**
   * Get all active in-memory port allocations.
   */
  public static getActiveAllocations(): Record<number, string> {
    const obj: Record<number, string> = {};
    for (const [port, id] of this.allocatedPorts.entries()) {
      obj[port] = id;
    }
    return obj;
  }

  private static listeningSnapshot: { at: number; ports: Map<number, number> } | null = null;
  private static listeningInFlight: Promise<Map<number, number>> | null = null;

  /**
   * Scan all TCP listening ports across the host system in a single batch.
   * Supports BOTH IPv4 (0.0.0.0, 127.0.0.1) and IPv6 ([::], [::1]).
   * Returns a map of port -> PID.
   *
   * Callers that ask at the same time share one netstat run, and `maxAgeMs`
   * lets a caller accept a snapshot up to that old instead of a new run.
   */
  public static async getAllListeningPorts(maxAgeMs = 0): Promise<Map<number, number>> {
    const snap = this.listeningSnapshot;
    if (snap && maxAgeMs > 0 && Date.now() - snap.at <= maxAgeMs) return new Map(snap.ports);
    if (!this.listeningInFlight) {
      this.listeningInFlight = (async () => {
        const portMap = new Map<number, number>();
        try {
          for (const row of parseNetstat(await runTool('netstat', ['-ano']))) {
            if (row.state === 'LISTENING' && !isNaN(row.localPort) && row.pid > 0) portMap.set(row.localPort, row.pid);
          }
          this.listeningSnapshot = { at: Date.now(), ports: portMap };
        } catch {
          /* netstat unavailable: report nothing listening */
        }
        return portMap;
      })().finally(() => {
        this.listeningInFlight = null;
      });
    }
    return new Map(await this.listeningInFlight);
  }

  /**
   * Find the process ID and process name listening on a given port.
   * Supports both IPv4 and IPv6 loopback addresses.
   */
  public static async findProcessOnPort(port: number): Promise<{ pid: number; processName: string } | null> {
    const pid = (await this.getAllListeningPorts()).get(port);
    if (!pid || pid <= 0) return null;
    return { pid, processName: await this.getProcessName(pid) };
  }

  /**
   * Get the friendly process name from a PID using tasklist.
   */
  public static async getProcessName(pid: number): Promise<string> {
    if (!pid || pid <= 0) return 'System';

    try {
      const stdout = await runTool('tasklist', ['/fi', `PID eq ${Number(pid)}`, '/fo', 'csv', '/nh']);
      const match = stdout.match(/"([^"]+)"/);
      if (match && match[1]) {
        const rawName = match[1].toLowerCase();
        if (rawName.includes('node')) return 'node.exe (Angular / Node.js)';
        if (rawName.includes('dotnet')) return 'dotnet.exe (.NET Core)';
        if (rawName.includes('python')) return 'python.exe (Python)';
        if (rawName.includes('java')) return 'java.exe (Java / Spring)';
        return match[1];
      }
    } catch { }

    return `PID ${pid}`;
  }

  /** True while a process with this PID exists. */
  public static isProcessAlive(pid: number): boolean {
    if (!pid || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (err: any) {
      // EPERM: it exists but belongs to another user.
      return err?.code === 'EPERM';
    }
  }

  /**
   * Force-kill a process tree (Windows). PowerShell's Stop-Process, which
   * costs hundreds of milliseconds of CPU just to start, only runs as a
   * fallback when taskkill left the process alive.
   */
  public static async killProcessTree(pid: number): Promise<void> {
    if (!pid || pid <= 0) return;
    await runTool('taskkill', ['/pid', String(Number(pid)), '/T', '/F'], 10000).catch(() => undefined);
    // Termination completes asynchronously: give it a moment before falling back.
    for (let i = 0; i < 6 && this.isProcessAlive(pid); i++) await new Promise(r => setTimeout(r, 50));
    if (this.isProcessAlive(pid)) {
      await execAsync(`powershell -NoProfile -NonInteractive -Command "Stop-Process -Id ${Number(pid)} -Force -ErrorAction SilentlyContinue"`, {
        windowsHide: true,
        timeout: 10000
      }).catch(() => undefined);
    }
  }

  /**
   * Terminate the process currently listening on or occupying a given port and wait for socket release.
   */
  public static async killProcessOnPort(port: number): Promise<{ success: boolean; pid?: number; processName?: string; error?: string }> {
    // 1. Identify listening process
    let info = await this.findProcessOnPort(port);

    // If not found in listening state, check for any socket holding the port
    if (!info) {
      try {
        const conns = await this.getPortConnections(port);
        const firstWithPid = conns.find(c => c.pid > 0);
        if (firstWithPid) {
          const processName = await this.getProcessName(firstWithPid.pid);
          info = { pid: firstWithPid.pid, processName };
        }
      } catch { }
    }

    if (!info) {
      const free = await this.isPortAvailable(port);
      return {
        success: free,
        error: free ? undefined : `No process found listening on port ${port}, but port remains unavailable.`
      };
    }

    try {
      if (process.platform === 'win32') {
        await this.killProcessTree(info.pid);
      } else {
        process.kill(info.pid, 'SIGKILL');
      }

      // Wait up to 3 seconds for the operating system to release the socket
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 100));
        if (await this.isPortAvailable(port)) {
          this.allocatedPorts.delete(port);
          return { success: true, pid: info.pid, processName: info.processName };
        }
      }

      // Final check: did the process die even if port is in TIME_WAIT?
      const remainingProc = await this.findProcessOnPort(port);
      if (!remainingProc) {
        this.allocatedPorts.delete(port);
        return { success: true, pid: info.pid, processName: info.processName };
      }

      return {
        success: false,
        pid: info.pid,
        processName: info.processName,
        error: `Process ${info.processName} (PID ${info.pid}) was terminated, but port ${port} is still releasing.`
      };
    } catch (err: any) {
      return {
        success: false,
        pid: info.pid,
        processName: info.processName,
        error: `Failed to terminate process ${info.pid}: ${err.message}`
      };
    }
  }
}
