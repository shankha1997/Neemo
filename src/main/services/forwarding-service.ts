import net from 'net';
import os from 'os';
import path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { PortForwardEntry, ProjectMetadata, TunnelStatus } from '../../shared/types';
import { ProcessManager } from './process-manager';
import { PortManager } from './port-manager';
import { LoggerService } from './logger-service';
import { StorageService } from './storage-service';
import { findBundledTunnelExe, isNetworkError, parseDeviceLogin, parsePortFormat, parseTunnelError, parseUserShow, publicUrlFor } from './tunnel-cli';

export type ForwardChangeCallback = (entry: PortForwardEntry) => void;

interface ActiveForwardHandle {
  entry: PortForwardEntry;
  server?: net.Server;
}

const MISSING_CLI = 'The dev tunnel CLI (bin\\code-tunnel.exe) is missing from this Neemo install.';

export class PortForwardingService {
  private static activeForwards: Map<string, ActiveForwardHandle> = new Map(); // projectId -> handle
  private static listeners: Set<ForwardChangeCallback> = new Set();
  private static initialized: boolean = false;

  // Dev tunnel CLI state (Neemo's bundled bin/code-tunnel.exe)
  private static tunnelProcess: ChildProcess | null = null;
  private static portUriFormat: string | null = null;
  private static tunnelReadyPromise: Promise<boolean> | null = null;
  private static tunnelCancelled = false;
  private static loginProcess: ChildProcess | null = null;
  private static loginCancelled = false;
  private static loginPromise: Promise<{ success: boolean; error?: string }> | null = null;
  private static tunnelState: TunnelStatus = { available: false, state: 'unknown' };
  private static tunnelListeners: Set<(status: TunnelStatus) => void> = new Set();

  public static initialize(): void {
    if (this.initialized) return;
    this.initialized = true;

    // BUSINESS RULE: Automatically dismantle forwarding when project stops
    ProcessManager.onStatusChange((project: ProjectMetadata) => {
      if (project.status === 'stopped' || project.status === 'error') {
        if (this.activeForwards.has(project.id)) {
          this.stopForwarding(project.id, `Project entered ${project.status} state`);
        }
      }
    });
  }

  public static onForwardChanged(callback: ForwardChangeCallback): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  private static emitChange(entry: PortForwardEntry): void {
    for (const cb of this.listeners) {
      try {
        cb({ ...entry });
      } catch (err) {
        console.error('Error notifying forward listener:', err);
      }
    }
  }

  // ---------------------------------------------------------------- dev tunnel

  public static onTunnelStatus(callback: (status: TunnelStatus) => void): () => void {
    this.tunnelListeners.add(callback);
    return () => this.tunnelListeners.delete(callback);
  }

  private static setTunnelState(patch: Partial<TunnelStatus>): void {
    this.tunnelState = { ...this.tunnelState, ...patch };
    const snapshot = this.getTunnelStatus();
    for (const cb of this.tunnelListeners) {
      try {
        cb(snapshot);
      } catch (err) {
        console.error('Error notifying tunnel listener:', err);
      }
    }
  }

  /**
   * Neemo's own copy of the dev tunnel CLI (`bin/code-tunnel.exe`, shipped in
   * `resources/bin` once installed). Editor installations are never used.
   */
  public static getVsCodeTunnelExe(): string | null {
    return findBundledTunnelExe();
  }

  public static getTunnelStatus(): TunnelStatus {
    const exe = this.getVsCodeTunnelExe();
    return { ...this.tunnelState, available: !!exe, exePath: exe || undefined, offline: isNetworkError(this.tunnelState.error) || undefined };
  }

  private static spawnTunnel(exe: string, args: string[]): ChildProcess {
    const dataDir = process.env.NEEMO_TUNNEL_DATA_DIR;
    return spawn(exe, dataDir ? [...args, '--cli-data-dir', dataDir] : args, {
      cwd: path.dirname(exe),
      env: { ...process.env, NO_COLOR: '1' },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
  }

  /** Runs a short CLI command and returns everything it printed. */
  private static runTunnelCommand(exe: string, args: string[], timeoutMs = 15000): Promise<string> {
    return new Promise(resolve => {
      let text = '';
      try {
        const proc = this.spawnTunnel(exe, args);
        proc.stdout?.on('data', d => (text += d.toString('utf-8')));
        proc.stderr?.on('data', d => (text += d.toString('utf-8')));
        proc.stdin?.end();
        const timer = setTimeout(() => {
          try {
            proc.kill();
          } catch { }
        }, timeoutMs);
        proc.on('error', err => {
          clearTimeout(timer);
          resolve(`error: ${err.message}`);
        });
        proc.on('exit', () => {
          clearTimeout(timer);
          resolve(text);
        });
      } catch (err: any) {
        resolve(`error: ${err?.message || err}`);
      }
    });
  }

  /** Asks the CLI which account (if any) is signed in. */
  public static async refreshTunnelAccount(): Promise<TunnelStatus> {
    const exe = this.getVsCodeTunnelExe();
    if (!exe) {
      this.setTunnelState({ state: 'error', error: MISSING_CLI });
      return this.getTunnelStatus();
    }
    // Don't disturb a sign-in or a live tunnel.
    if (this.tunnelState.login || this.loginProcess || this.tunnelState.state === 'connecting' || this.tunnelState.state === 'connected') {
      return this.getTunnelStatus();
    }
    this.setTunnelState({ state: 'checking' });
    const output = await this.runTunnelCommand(exe, ['tunnel', 'user', 'show']);
    if (this.tunnelState.state !== 'checking') return this.getTunnelStatus();
    const parsed = parseUserShow(output);
    this.setTunnelState(
      parsed.signedIn
        ? { state: 'signed-in', account: parsed.provider, error: undefined }
        : { state: 'signed-out', account: undefined, error: undefined }
    );
    return this.getTunnelStatus();
  }

  /**
   * Starts a GitHub device-code sign-in. The code is pushed through the tunnel status
   * (`login`) so the app can show it; resolves once the user finished or cancelled.
   */
  public static async signInTunnel(): Promise<{ success: boolean; error?: string }> {
    if (this.loginPromise) return this.loginPromise;
    // forward-internal is already waiting for the same sign-in.
    if (this.tunnelState.login && this.tunnelReadyPromise) {
      const ok = await this.tunnelReadyPromise;
      return ok ? { success: true } : { success: false, error: this.tunnelState.error };
    }
    const exe = this.getVsCodeTunnelExe();
    if (!exe) return { success: false, error: MISSING_CLI };

    this.loginCancelled = false;
    this.loginPromise = new Promise(resolve => {
      let text = '';
      const finish = (result: { success: boolean; error?: string }) => {
        this.loginProcess = null;
        this.loginPromise = null;
        resolve(result);
      };
      let proc: ChildProcess;
      try {
        proc = this.spawnTunnel(exe, ['tunnel', 'user', 'login', '--provider', 'github']);
      } catch (err: any) {
        this.setTunnelState({ state: 'error', error: err?.message || String(err) });
        finish({ success: false, error: err?.message || String(err) });
        return;
      }
      this.loginProcess = proc;
      this.setTunnelState({ state: 'signing-in', error: undefined });
      const onData = (d: Buffer) => {
        text += d.toString('utf-8');
        if (text.length > 16000) text = text.slice(-8000);
        const prompt = parseDeviceLogin(text);
        if (prompt && this.tunnelState.login?.userCode !== prompt.userCode) {
          this.setTunnelState({ state: 'signing-in', login: { ...prompt, startedAt: Date.now() } });
        }
      };
      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);
      proc.on('error', err => {
        this.setTunnelState({ state: 'error', login: undefined, error: err.message });
        finish({ success: false, error: err.message });
      });
      proc.on('exit', async code => {
        this.loginProcess = null;
        this.setTunnelState({ login: undefined, state: 'unknown' });
        if (this.loginCancelled) {
          this.setTunnelState({ state: 'signed-out', error: undefined });
          finish({ success: false, error: 'Sign-in cancelled.' });
          return;
        }
        const status = await this.refreshTunnelAccount();
        if (status.state === 'signed-in') {
          finish({ success: true });
        } else {
          const error = parseTunnelError(text) || `GitHub sign-in did not complete${code ? ` (exit code ${code})` : ''}.`;
          this.setTunnelState({ state: 'signed-out', error });
          finish({ success: false, error });
        }
      });
    });
    return this.loginPromise;
  }

  /** Cancels a pending GitHub sign-in (the standalone one, or the one forward-internal started). */
  public static cancelTunnelSignIn(): void {
    if (this.loginProcess) {
      this.loginCancelled = true;
      try {
        this.loginProcess.kill();
      } catch { }
    }
    if (this.tunnelProcess && !this.portUriFormat) {
      this.tunnelCancelled = true;
      try {
        this.tunnelProcess.kill();
      } catch { }
    }
  }

  public static async signOutTunnel(): Promise<{ success: boolean; error?: string }> {
    const exe = this.getVsCodeTunnelExe();
    if (!exe) return { success: false, error: MISSING_CLI };
    // Public links stop working once the account is gone.
    for (const handle of Array.from(this.activeForwards.values())) {
      if (handle.entry.mode === 'public') await this.stopForwarding(handle.entry.projectId, 'Signed out of GitHub');
    }
    this.cancelTunnelSignIn();
    this.closeTunnelProcess();
    await this.runTunnelCommand(exe, ['tunnel', 'user', 'logout']);
    this.setTunnelState({ state: 'unknown', account: undefined, login: undefined, error: undefined });
    await this.refreshTunnelAccount();
    return { success: true };
  }

  private static closeTunnelProcess(): void {
    if (this.tunnelProcess && !this.tunnelProcess.killed) {
      try {
        this.tunnelProcess.stdin?.write('[]\n');
        this.tunnelProcess.kill();
      } catch { }
    }
    this.tunnelProcess = null;
    this.portUriFormat = null;
    this.tunnelReadyPromise = null;
  }

  /**
   * Start the dev tunnel (`forward-internal`) if it isn't running. When the CLI needs a GitHub
   * sign-in it prints a device code; that is surfaced through the tunnel status and the tunnel
   * keeps waiting (up to 15 minutes, the code's lifetime) for the user to finish.
   */
  private static async ensureTunnelReady(): Promise<boolean> {
    if (this.portUriFormat && this.tunnelProcess && !this.tunnelProcess.killed) {
      return true;
    }
    if (this.tunnelReadyPromise) {
      return this.tunnelReadyPromise;
    }
    // A standalone sign-in is running: let it finish first.
    if (this.loginPromise) {
      const res = await this.loginPromise;
      if (!res.success) {
        this.tunnelCancelled = !!this.loginCancelled;
        return false;
      }
    }

    const exe = this.getVsCodeTunnelExe();
    if (!exe) {
      this.setTunnelState({ state: 'error', error: MISSING_CLI });
      return false;
    }

    this.tunnelCancelled = false;
    const ready = new Promise<boolean>((resolve) => {
      let settled = false;
      let text = '';
      let timer: ReturnType<typeof setTimeout> | null = null;

      const settle = (ok: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (ok) {
          this.setTunnelState({ state: 'connected', login: undefined, error: undefined, account: this.tunnelState.account || 'GitHub' });
        } else if (this.tunnelCancelled) {
          this.setTunnelState({ state: 'signed-out', login: undefined, error: undefined });
        } else {
          this.setTunnelState({ state: 'error', login: undefined, error });
        }
        resolve(ok);
      };
      const arm = (ms: number, message: string) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          if (!this.portUriFormat) {
            settle(false, message);
            this.closeTunnelProcess();
          }
        }, ms);
      };

      try {
        this.setTunnelState({ state: 'connecting', error: undefined });
        const proc = this.spawnTunnel(exe, ['--verbose', 'tunnel', 'forward-internal', '--provider', 'github']);
        this.tunnelProcess = proc;

        const onData = (data: Buffer) => {
          text += data.toString('utf-8');
          if (text.length > 32000) text = text.slice(-16000);
          const format = parsePortFormat(text);
          if (format) {
            this.portUriFormat = format;
            settle(true);
            return;
          }
          const prompt = parseDeviceLogin(text);
          if (prompt && this.tunnelState.login?.userCode !== prompt.userCode) {
            this.setTunnelState({ state: 'signing-in', login: { ...prompt, startedAt: Date.now() } });
            arm(15 * 60 * 1000, 'GitHub sign-in timed out. Create the public link again to get a new code.');
          }
        };

        proc.stdout?.on('data', onData);
        proc.stderr?.on('data', onData);

        proc.on('error', (err) => {
          console.warn('[PortForwardingService] Dev tunnel error:', err.message);
          if (this.tunnelProcess === proc) this.tunnelProcess = null;
          settle(false, `Could not start the dev tunnel: ${err.message}`);
        });

        proc.on('exit', (code) => {
          if (this.tunnelProcess !== proc && this.tunnelProcess) return; // a newer tunnel replaced this one
          const wasConnected = settled && !!this.portUriFormat;
          this.tunnelProcess = null;
          this.portUriFormat = null;
          this.tunnelReadyPromise = null;
          settle(false, parseTunnelError(text) || `The dev tunnel exited${code ? ` with code ${code}` : ''} before it was ready.`);
          if (wasConnected) {
            this.setTunnelState({ state: 'signed-in' });
            for (const handle of Array.from(this.activeForwards.values())) {
              if (handle.entry.mode === 'public') void this.stopForwarding(handle.entry.projectId, 'Dev tunnel closed');
            }
          }
        });

        // Prime stdin with a blank line because code-tunnel eats line 1
        try {
          proc.stdin?.write('\n');
        } catch { }

        arm(30000, 'The dev tunnel did not respond in time. Check your internet connection and try again.');
      } catch (err: any) {
        console.warn('[PortForwardingService] Failed to spawn dev tunnel:', err);
        settle(false, `Could not start the dev tunnel: ${err?.message || err}`);
      }
    });
    this.tunnelReadyPromise = ready;
    const ok = await ready;
    if (!ok && this.tunnelReadyPromise === ready) this.tunnelReadyPromise = null;
    return ok;
  }

  /**
   * Synchronize active forwarded ports to VS Code devtunnel via stdin.
   */
  private static syncTunnelPorts(): void {
    if (!this.tunnelProcess?.stdin || this.tunnelProcess.stdin.destroyed) {
      return;
    }
    const ports = Array.from(this.activeForwards.values())
      .filter(h => h.entry.mode === 'public')
      .map(h => ({
        number: h.entry.targetPort,
        privacy: 'public',
        protocol: 'http'
      }));

    const json = JSON.stringify(ports) + '\n';
    try {
      this.tunnelProcess.stdin.write(json);
    } catch { }
  }

  /**
   * Start forwarding a port for a project.
   * Enforces business rule: ONLY running projects with verified listening ports can forward.
   * "public" uses Neemo's bundled dev tunnel CLI; "localhost"/"lan" use a local TCP proxy.
   */
  public static async startForwarding(
    projectId: string,
    mode: 'localhost' | 'lan' | 'public' = 'public'
  ): Promise<{ success: boolean; entry?: PortForwardEntry; error?: string }> {
    this.initialize();

    // Projects started by Neemo, or adopted because their port was already listening.
    const running = ProcessManager.getRunningProcess(projectId);
    let project = running?.project;
    let allocatedPort = running?.allocatedPort;
    if (!running) {
      const stored = StorageService.getProjects().find(p => p.id === projectId);
      if (stored && stored.status === 'running' && stored.allocatedPort) {
        project = stored;
        allocatedPort = stored.allocatedPort;
      }
    }
    if (!project || !allocatedPort) {
      return {
        success: false,
        error: 'Cannot forward port: Project is not currently running.'
      };
    }

    // Validate that the allocated port is actively open/listening. A connect test, not a bind
    // test: on Windows binding 127.0.0.1 succeeds while another process listens on 0.0.0.0/::,
    // which made adopted dev servers look "not listening".
    const isPortOpen = (await PortManager.isPortListening(allocatedPort, 1000)) || !(await PortManager.isPortAvailable(allocatedPort));
    if (!isPortOpen) {
      return {
        success: false,
        error: `Cannot forward port: Service on port ${allocatedPort} is not yet listening for connections.`
      };
    }

    // Check if duplicate exists
    if (this.activeForwards.has(projectId)) {
      await this.stopForwarding(projectId);
    }

    // Only an explicit "public" request may expose the port through a Dev Tunnel.
    if (mode === 'public') {
      const tunnelReady = await this.ensureTunnelReady();
      if (tunnelReady && this.portUriFormat) {
        const publicUrl = publicUrlFor(this.portUriFormat, allocatedPort);
        const localUrl = `http://localhost:${allocatedPort}`;

        const entry: PortForwardEntry = {
          projectId,
          projectName: project.name,
          targetPort: allocatedPort,
          forwardedPort: allocatedPort,
          mode: 'public',
          isActive: true,
          localUrl,
          publicUrl,
          createdAt: Date.now()
        };

        this.activeForwards.set(projectId, { entry });
        this.syncTunnelPorts();
        this.emitChange(entry);

        LoggerService.addLog({
          id: `${projectId}-${Date.now()}-fwd`,
          projectId,
          projectName: project.name,
          timestamp: Date.now(),
          stream: 'system',
          text: `[NEEMO] Dev Tunnel active for ${project.name}: ${publicUrl} -> localhost:${allocatedPort}`,
          isError: false
        });

        return { success: true, entry };
      }
      return {
        success: false,
        error: this.tunnelCancelled
          ? 'GitHub sign-in was cancelled, so no public link was created.'
          : this.tunnelState.error || 'The dev tunnel could not start. Share on your network (LAN) instead, or try again.'
      };
    }

    // Local / LAN TCP Proxy
    let forwardPort = allocatedPort + 10000;
    while (!(await PortManager.isPortAvailable(forwardPort)) && forwardPort < 65000) {
      forwardPort++;
    }

    const listenHost = mode === 'lan' ? '0.0.0.0' : '127.0.0.1';
    const localIp = this.getLocalNetworkIp();

    return new Promise((resolve) => {
      const server = net.createServer((clientSocket) => {
        // 'localhost' + autoSelectFamily reaches dev servers bound to ::1 as well as 127.0.0.1.
        const targetSocket = net.connect({
          port: allocatedPort as number,
          host: 'localhost',
          autoSelectFamily: true
        });

        clientSocket.pipe(targetSocket);
        targetSocket.pipe(clientSocket);

        clientSocket.on('error', () => {
          targetSocket.destroy();
        });
        targetSocket.on('error', () => {
          clientSocket.destroy();
        });
      });

      server.once('error', (err: any) => {
        resolve({
          success: false,
          error: `Failed to bind forwarder on port ${forwardPort}: ${err.message}`
        });
      });

      server.listen(forwardPort, listenHost, () => {
        const localUrl = `http://localhost:${forwardPort}`;
        const networkUrl = mode === 'lan' && localIp ? `http://${localIp}:${forwardPort}` : undefined;

        const entry: PortForwardEntry = {
          projectId,
          projectName: project.name,
          targetPort: allocatedPort,
          forwardedPort: forwardPort,
          mode: mode === 'lan' ? 'lan' : 'localhost',
          isActive: true,
          localUrl,
          networkUrl,
          createdAt: Date.now()
        };

        this.activeForwards.set(projectId, { entry, server });
        this.emitChange(entry);

        LoggerService.addLog({
          id: `${projectId}-${Date.now()}-fwd`,
          projectId,
          projectName: project.name,
          timestamp: Date.now(),
          stream: 'system',
          text: `[NEEMO] Local proxy active on ${localUrl} (${mode.toUpperCase()}) -> target :${allocatedPort}`,
          isError: false
        });

        resolve({ success: true, entry });
      });
    });
  }

  /**
   * Stop forwarding a project's port.
   */
  public static async stopForwarding(projectId: string, reason?: string): Promise<boolean> {
    const handle = this.activeForwards.get(projectId);
    if (!handle) return false;

    this.activeForwards.delete(projectId);

    if (handle.server) {
      try {
        handle.server.close();
      } catch { }
    }

    // Sync remaining ports to Dev Tunnel
    this.syncTunnelPorts();

    const entry: PortForwardEntry = {
      ...handle.entry,
      isActive: false
    };

    this.emitChange(entry);

    LoggerService.addLog({
      id: `${projectId}-${Date.now()}-unfwd`,
      projectId,
      projectName: handle.entry.projectName,
      timestamp: Date.now(),
      stream: 'system',
      text: `[NEEMO] Port forwarding stopped for ${handle.entry.projectName} on port ${handle.entry.targetPort}${reason ? ` (${reason})` : ''}.`,
      isError: false
    });

    return true;
  }

  /**
   * Stop all active port forwards and close dev tunnel.
   */
  public static async stopAll(): Promise<void> {
    const projectIds = Array.from(this.activeForwards.keys());
    for (const pid of projectIds) {
      await this.stopForwarding(pid, 'Application shutdown');
    }
    this.cancelTunnelSignIn();
    this.closeTunnelProcess();
  }

  public static getForward(projectId: string): PortForwardEntry | undefined {
    return this.activeForwards.get(projectId)?.entry;
  }

  public static getAllForwards(): PortForwardEntry[] {
    return Array.from(this.activeForwards.values()).map(h => h.entry);
  }

  private static getLocalNetworkIp(): string | null {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const netInfo of nets[name] || []) {
        if (netInfo.family === 'IPv4' && !netInfo.internal && (netInfo.address.startsWith('192.168.') || netInfo.address.startsWith('10.'))) {
          return netInfo.address;
        }
      }
    }
    return null;
  }
}
