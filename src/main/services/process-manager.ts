import { spawn, ChildProcess } from 'child_process';
import { ProjectMetadata, LogEntry, ProjectStatus } from '../../shared/types';
import { cleanAnsi } from '../../shared/ansi-cleaner';
import { AdapterRegistry } from '../adapters/execution-adapter';
import '../adapters/framework-adapters'; // ensure adapters are registered
import { PortManager } from './port-manager';
import { LoggerService } from './logger-service';
import { StorageService } from './storage-service';
import { ChromiumBrowserManager } from './chromium-browser';
import { announcedPorts, readDevServerOutput } from './dev-reload';

// React Native is not here: its dev server is Metro, which serves bundles to a phone, not a page.
const FRONTEND_FRAMEWORKS = new Set(['angular', 'react', 'nextjs', 'vue', 'vite', 'ionic']);
const STDERR_ERROR_PATTERN = /\b(error|exception|failed|fatal|unhandled|cannot find|not found|ERR!|EADDRINUSE|ENOENT)\b|✘|×/i;

interface RunningProcessState {
  process: ChildProcess;
  project: ProjectMetadata;
  allocatedPort: number;
  startTime: number;
  isStopping?: boolean;
  /** Ports the server printed that it listens on ("Now listening on: http://localhost:44372"). */
  announcedPorts?: Set<number>;
}

export type StatusChangeCallback = (project: ProjectMetadata) => void;
export type LogCallback = (log: LogEntry) => void;

export class ProcessManager {
  private static runningProcesses: Map<string, RunningProcessState> = new Map();
  private static onStatusChangeListeners: Set<StatusChangeCallback> = new Set();
  private static onLogListeners: Set<LogCallback> = new Set();

  public static isProjectRunning(projectId: string): boolean {
    return this.runningProcesses.has(projectId);
  }

  public static onStatusChange(callback: StatusChangeCallback): () => void {
    this.onStatusChangeListeners.add(callback);
    return () => this.onStatusChangeListeners.delete(callback);
  }

  public static onLog(callback: LogCallback): () => void {
    this.onLogListeners.add(callback);
    return () => this.onLogListeners.delete(callback);
  }

  private static emitStatus(project: ProjectMetadata) {
    // Uptime is derived when it is sent, not counted by a per-process timer.
    const state = this.runningProcesses.get(project.id);
    if (state && state.project === project && project.status === 'running') {
      project.uptimeSeconds = Math.floor((Date.now() - state.startTime) / 1000);
    }
    for (const listener of this.onStatusChangeListeners) {
      try {
        listener({ ...project });
      } catch (err) {
        console.error('Error in status change listener:', err);
      }
    }
  }

  /** Add a line to a project's Terminal output from another service (e.g. a device build). */
  public static appendLog(log: LogEntry): void {
    this.emitLog(log);
  }

  private static emitLog(log: LogEntry) {
    LoggerService.addLog(log);
    for (const listener of this.onLogListeners) {
      try {
        listener(log);
      } catch (err) {
        console.error('Error in log listener:', err);
      }
    }
  }

  /**
   * Start a project with a pre-allocated port.
   */
  public static async startProject(
    project: ProjectMetadata,
    allocatedPort: number
  ): Promise<{ success: boolean; port: number; pid?: number; error?: string }> {
    if (this.runningProcesses.has(project.id)) {
      return {
        success: false,
        port: allocatedPort,
        error: `Project ${project.name} is already running with PID ${this.runningProcesses.get(project.id)?.process.pid}.`
      };
    }

    try {
      project.status = 'starting';
      project.allocatedPort = allocatedPort;
      project.lastStarted = Date.now();
      project.lastUsed = Date.now();
      project.errorMessage = undefined;
      this.emitStatus(project);

      this.emitLog({
        id: `${project.id}-${Date.now()}-sys`,
        projectId: project.id,
        projectName: project.name,
        timestamp: Date.now(),
        stream: 'system',
        text: `[Neemo] Initializing process for ${project.name} on port ${allocatedPort}...`,
        isError: false
      });

      const adapter = AdapterRegistry.getAdapter(project);
      const spec = adapter.buildExecutionSpec(project, allocatedPort);

      this.emitLog({
        id: `${project.id}-${Date.now()}-cmd`,
        projectId: project.id,
        projectName: project.name,
        timestamp: Date.now(),
        stream: 'system',
        text: `[Neemo] Executing: ${spec.command} ${spec.args.join(' ')} (cwd: ${spec.cwd})`,
        isError: false
      });

      const child = spawn(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        shell: spec.shell !== undefined ? spec.shell : true,
        windowsHide: true
      });

      if (!child.pid) {
        throw new Error('Failed to spawn child process (PID is null)');
      }

      const pid = child.pid;
      project.pid = pid;
      // Stays "starting" until the dev server actually accepts connections.
      project.status = 'starting';
      this.emitStatus(project);

      const state: RunningProcessState = {
        process: child,
        project,
        allocatedPort,
        startTime: Date.now()
      };

      this.runningProcesses.set(project.id, state);

      // Flip to "running" once the port accepts connections, then (for
      // frontends) open the Neemo browser.
      this.waitUntilListening(project, allocatedPort);

      // Stream stdout
      child.stdout?.on('data', (data: Buffer) => {
        const rawText = data.toString('utf-8');
        const text = cleanAnsi(rawText);
        if (!text) return;
        this.handleDevServerSignals(project, text);

        this.emitLog({
          id: `${project.id}-${Date.now()}-${Math.random()}`,
          projectId: project.id,
          projectName: project.name,
          timestamp: Date.now(),
          stream: 'stdout',
          text,
          isError: false
        });
      });

      // Stream stderr
      child.stderr?.on('data', (data: Buffer) => {
        const rawText = data.toString('utf-8');
        const text = cleanAnsi(rawText);
        if (!text) return;
        this.handleDevServerSignals(project, text);
        // Many dev servers (Angular CLI, webpack-dev-server) print normal
        // progress on stderr — only flag lines that actually look like errors.
        this.emitLog({
          id: `${project.id}-${Date.now()}-${Math.random()}`,
          projectId: project.id,
          projectName: project.name,
          timestamp: Date.now(),
          stream: 'stderr',
          text,
          isError: STDERR_ERROR_PATTERN.test(text)
        });
      });

      // Handle exit / crash
      child.on('close', (code, signal) => {
        this.handleProcessTermination(project.id, code, signal);
      });

      child.on('error', (err) => {
        this.emitLog({
          id: `${project.id}-${Date.now()}-err`,
          projectId: project.id,
          projectName: project.name,
          timestamp: Date.now(),
          stream: 'system',
          text: `[Neemo] Process error: ${err.message}`,
          isError: true
        });
        this.handleProcessTermination(project.id, -1, err.message);
      });

      return {
        success: true,
        port: allocatedPort,
        pid
      };
    } catch (err: any) {
      project.status = 'error';
      project.errorMessage = err.message;
      PortManager.releasePort(allocatedPort, project.id);
      this.emitStatus(project);
      this.emitLog({
        id: `${project.id}-${Date.now()}-fail`,
        projectId: project.id,
        projectName: project.name,
        timestamp: Date.now(),
        stream: 'system',
        text: `[Neemo] Failed to launch project: ${err.message}`,
        isError: true
      });
      return {
        success: false,
        port: allocatedPort,
        error: err.message
      };
    }
  }

  /**
   * Stop a running project and terminate its process tree.
   */
  public static async stopProject(projectId: string, force: boolean = false): Promise<boolean> {
    const state = this.runningProcesses.get(projectId);
    if (!state) {
      // Check if project was externally running (e.g. detected by live port sync)
      const projects = StorageService.getProjects();
      const project = projects.find((p: ProjectMetadata) => p.id === projectId);
      if (project && (project.status === 'running' || project.pid || project.allocatedPort)) {
        project.status = 'stopping';
        this.emitStatus(project);

        const targetPort = project.allocatedPort || project.preferredPort || project.configuredPort;
        if (project.pid) {
          if (process.platform === 'win32') await PortManager.killProcessTree(project.pid);
          else {
            try {
              process.kill(project.pid, 'SIGKILL');
            } catch {
              /* already gone */
            }
          }
        }
        if (targetPort) {
          await PortManager.killProcessOnPort(targetPort);
          PortManager.releasePort(targetPort, projectId);
        }

        project.status = 'stopped';
        project.pid = null;
        project.allocatedPort = null;
        StorageService.updateProject(project);
        this.emitStatus(project);
        return true;
      }
      return false;
    }

    state.isStopping = true;
    const { process: child, project } = state;

    project.status = 'stopping';
    this.emitStatus(project);

    this.emitLog({
      id: `${project.id}-${Date.now()}-stop`,
      projectId: project.id,
      projectName: project.name,
      timestamp: Date.now(),
      stream: 'system',
      text: `[Neemo] Stopping process (PID: ${child.pid})...`,
      isError: false
    });

    try {
      if (child.pid) {
        if (process.platform === 'win32') {
          // Terminate the process tree on Windows
          await PortManager.killProcessTree(child.pid);
        } else {
          child.kill(force ? 'SIGKILL' : 'SIGTERM');
        }
      }
    } catch { }

    this.handleProcessTermination(projectId, 0, 'User Requested Stop');
    return true;
  }

  /**
   * Restart a running project.
   */
  public static async restartProject(
    projectId: string
  ): Promise<{ success: boolean; port?: number; error?: string }> {
    let project: ProjectMetadata | undefined;
    const state = this.runningProcesses.get(projectId);
    if (state) {
      project = state.project;
      await this.stopProject(projectId, true);
    } else {
      const projects = StorageService.getProjects();
      project = projects.find((p: ProjectMetadata) => p.id === projectId);
      if (!project) {
        return { success: false, error: 'Project is not currently running.' };
      }
      await this.stopProject(projectId, true);
    }

    // Wait a brief moment for the port to fully free
    await new Promise(r => setTimeout(r, 800));

    // Allocate port (tries preferred / fallback)
    const alloc = await PortManager.allocatePort(project);
    if (!alloc.success || !alloc.port) {
      return { success: false, error: alloc.reason || 'Failed to allocate port on restart.' };
    }

    return this.startProject(project, alloc.port);
  }

  /**
   * Synchronize project list with live TCP listening ports on the operating system.
   * If a project's port is listening on the host (e.g. ng serve on 4200, dotnet on 5290),
   * mark it as 'running' with its active PID.
   */
  public static async syncLiveProcesses(projects: ProjectMetadata[]): Promise<ProjectMetadata[]> {
    try {
      const listeningPorts = await PortManager.getAllListeningPorts();
      const external = projects.filter(p => !this.runningProcesses.has(p.id));
      const owners = await PortManager.resolveListeningProjects(external, listeningPorts, this.getNeemoPorts());
      // Servers found already running show their real uptime: read when each process started (one batched lookup).
      const needStart = external.filter(p => {
        const owner = owners.get(p.id);
        return owner && (p.status !== 'running' || p.pid !== owner.pid || !p.lastStarted);
      });
      const startTimes = needStart.length ? await PortManager.getProcessStartTimes(needStart.map(p => owners.get(p.id)!.pid)) : new Map<number, number>();

      for (const project of projects) {
        const running = this.runningProcesses.get(project.id);
        if (running) {
          // A rescan creates fresh project objects: carry the live state over.
          project.status = running.project.status;
          project.pid = running.project.pid;
          project.allocatedPort = running.allocatedPort;
          project.lastStarted = running.project.lastStarted;
          continue;
        }

        const owner = owners.get(project.id);
        if (owner) {
          if (project.status !== 'running' || project.pid !== owner.pid || !project.lastStarted) {
            project.lastStarted = startTimes.get(owner.pid) ?? Date.now();
          }
          project.status = 'running';
          project.allocatedPort = owner.port;
          project.pid = owner.pid;
        } else if (project.status === 'running') {
          project.status = 'stopped';
          project.pid = null;
          project.allocatedPort = null;
        }
      }
    } catch (err) {
      console.error('Failed to sync live processes:', err);
    }

    return projects;
  }

  /** Ports currently used by processes Neemo started itself. */
  public static getNeemoPorts(): Set<number> {
    return new Set(Array.from(this.runningProcesses.values()).map(s => s.allocatedPort));
  }

  /**
   * Stop all active processes (used during app shutdown).
   */
  public static async stopAll(): Promise<void> {
    const ids = Array.from(this.runningProcesses.keys());
    await Promise.all(ids.map(id => this.stopProject(id, true)));
  }

  private static handleProcessTermination(
    projectId: string,
    code: number | null,
    signal: string | null
  ): void {
    const state = this.runningProcesses.get(projectId);
    if (!state) return;

    const { project, allocatedPort, isStopping } = state;
    this.runningProcesses.delete(projectId);

    // Release allocated port
    PortManager.releasePort(allocatedPort, projectId);

    const wasUserStop = isStopping || project.status === 'stopping' || signal === 'User Requested Stop';
    const isCleanExit = code === 0 || signal === 'SIGTERM' || signal === 'SIGINT' || wasUserStop;

    project.status = isCleanExit ? 'stopped' : 'error';
    project.pid = null;
    project.allocatedPort = null;
    project.uptimeSeconds = 0;
    if (!isCleanExit) {
      project.errorMessage = `Process exited unexpectedly with code ${code || signal}`;
    }

    this.emitStatus(project);
    this.emitLog({
      id: `${project.id}-${Date.now()}-term`,
      projectId: project.id,
      projectName: project.name,
      timestamp: Date.now(),
      stream: 'system',
      text: `[Neemo] Process terminated (code: ${code}, signal: ${signal}). Port ${allocatedPort} released.`,
      isError: !isCleanExit
    });
  }

  /**
   * React to what the dev server prints: a finished rebuild lets a waiting
   * browser reconnect right away, and a full reload the page never picks up
   * (its live-reload socket missed it) is done by Neemo instead.
   */
  private static handleDevServerSignals(project: ProjectMetadata, text: string): void {
    const signals = readDevServerOutput(text);
    const state = this.runningProcesses.get(project.id);
    if (state && state.project === project) {
      for (const port of announcedPorts(text)) (state.announcedPorts ??= new Set()).add(port);
    }
    if (signals.rebuilt) ChromiumBrowserManager.notifyProjectRebuilt(project.id);
    if (signals.fullReload) {
      ChromiumBrowserManager.expectPageReload(project.id, () =>
        this.emitLog({
          id: `${project.id}-${Date.now()}-reload`,
          projectId: project.id,
          projectName: project.name,
          timestamp: Date.now(),
          stream: 'system',
          text: '[Neemo] The page did not pick up the dev server\'s reload, so Neemo reloaded it.',
          isError: false
        })
      );
    }
  }

  public static isRunning(projectId: string): boolean {
    return this.runningProcesses.has(projectId);
  }

  public static getRunningProcess(projectId: string): RunningProcessState | undefined {
    return this.runningProcesses.get(projectId);
  }

  public static getAllRunning(): RunningProcessState[] {
    return Array.from(this.runningProcesses.values());
  }

  /**
   * Poll until the project's port accepts connections, mark it running, and
   * open the Neemo browser for frontend projects (when enabled in settings).
   */
  private static async waitUntilListening(project: ProjectMetadata, port: number): Promise<void> {
    const startedAt = Date.now();
    const maxWaitMs = 180000;
    const isCurrent = () => this.runningProcesses.get(project.id)?.project === project;

    // The server printed that it listens on another port (its own config won over the
    // port Neemo passed): say so instead of waiting the full three minutes in silence.
    let hinted = false;
    const otherListeningPort = async (): Promise<number | null> => {
      const announced = this.runningProcesses.get(project.id)?.announcedPorts;
      for (const p of announced ?? []) {
        if (p !== port && (await PortManager.isPortListening(p))) return p;
      }
      return null;
    };
    const wrongPortText = (other: number) =>
      `[Neemo] ${project.name} is listening on http://localhost:${other}, not on port ${port} — its own configuration overrides the port Neemo passed. ` +
      `Set ${other} as the preferred port in the project's Settings tab, or change the port in the app's configuration.`;

    await new Promise(r => setTimeout(r, 600));
    while (isCurrent() && Date.now() - startedAt < maxWaitMs) {
      if (!hinted && Date.now() - startedAt > 5000) {
        const other = await otherListeningPort();
        if (other !== null && isCurrent()) {
          hinted = true;
          this.emitLog({
            id: `${project.id}-${Date.now()}-wrongport`,
            projectId: project.id,
            projectName: project.name,
            timestamp: Date.now(),
            stream: 'system',
            text: wrongPortText(other),
            isError: true
          });
        }
      }
      if (await PortManager.isPortListening(port)) {
        if (!isCurrent()) return;
        project.status = 'running';
        project.lastStarted = project.lastStarted || Date.now();
        this.emitStatus(project);
        this.emitLog({
          id: `${project.id}-${Date.now()}-ready`,
          projectId: project.id,
          projectName: project.name,
          timestamp: Date.now(),
          stream: 'system',
          text: `[Neemo] ${project.name} is listening on http://localhost:${port} (ready in ${((Date.now() - startedAt) / 1000).toFixed(1)}s)`,
          isError: false
        });

        const settings = StorageService.getSettings();
        if (FRONTEND_FRAMEWORKS.has(project.framework) && settings.openBrowserOnStart !== false) {
          const url = `http://localhost:${port}/`;
          const alreadyOpen = ChromiumBrowserManager.isBrowserOpen(project.id);
          ChromiumBrowserManager.openBrowser(project.id, url, project.customDisplayName || project.name, {
            focus: !alreadyOpen
          }).catch(err => console.error('[Neemo] Failed to open the Neemo browser:', err));
        }
        return;
      }
      await new Promise(r => setTimeout(r, 1000));
    }

    if (isCurrent() && project.status === 'starting') {
      // The process is alive but never opened the expected port.
      project.status = 'running';
      this.emitStatus(project);
      const other = hinted ? null : await otherListeningPort();
      this.emitLog({
        id: `${project.id}-${Date.now()}-noport`,
        projectId: project.id,
        projectName: project.name,
        timestamp: Date.now(),
        stream: 'system',
        text:
          other !== null
            ? wrongPortText(other)
            : `[Neemo] The process is running but nothing is listening on port ${port}. Check the port in the project settings.`,
        isError: true
      });
    }
  }
}
