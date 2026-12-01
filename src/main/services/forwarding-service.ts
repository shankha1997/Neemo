import net from 'net';
import os from 'os';
import path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { PortForwardEntry, ProjectMetadata, StartPortForwardResult, TunnelStatus } from '../../shared/types';
import { ProcessManager } from './process-manager';
import { PortManager } from './port-manager';
import { LoggerService } from './logger-service';
import { StorageService } from './storage-service';
import {
  findBundledTunnelExe,
  isNetworkError,
  parseDeviceLogin,
  parsePortFormat,
  parseTunnelError,
  parseUserShow,
  publicUrlFor,
  redactTunnelSecrets
} from './tunnel-cli';

export type ForwardChangeCallback = (entry: PortForwardEntry) => void;

export interface StartTunnelSignInResult {
  success: boolean;
  needsSignIn: boolean;
  alreadySignedIn?: boolean;
  alreadyInProgress?: boolean;
  state: TunnelStatus['state'];
  account?: string;
  verificationUri?: string;
  userCode?: string;
  startedAt?: number;
  offline?: boolean;
  error?: string;
  message?: string;
}

interface ActiveForwardHandle {
  entry: PortForwardEntry;
  server?: net.Server;
}

const MISSING_CLI = 'The dev tunnel CLI (bin\\code-tunnel.exe) is missing from this Neemo install.';
const SIGN_IN_TIMEOUT_MS = 15 * 60 * 1000;
const SIGN_IN_PROMPT_WAIT_MS = 15 * 1000;

export class PortForwardingService {
  private static activeForwards: Map<string, ActiveForwardHandle> = new Map(); // projectId -> handle
  private static listeners: Set<ForwardChangeCallback> = new Set();
  private static initialized: boolean = false;

  // Dev tunnel CLI state (Neemo's bundled bin/code-tunnel.exe)
  private static tunnelProcess: ChildProcess | null = null;
  private static portUriFormat: string | null = null;
  private static tunnelReadyPromise: Promise<boolean> | null = null;
  private static tunnelAbort: (() => void) | null = null;
  private static tunnelCancelled = false;
  private static loginProcess: ChildProcess | null = null;
  private static loginCancelled = false;
  private static loginPromise: Promise<{ success: boolean; error?: string }> | null = null;
  private static loginAbort: (() => void) | null = null;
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
    const sanitizedError = patch.error !== undefined ? (patch.error ? redactTunnelSecrets(patch.error) : undefined) : undefined;
    const sanitizedAccount = patch.account !== undefined ? (patch.account ? redactTunnelSecrets(patch.account) : undefined) : undefined;
    this.tunnelState = {
      ...this.tunnelState,
      ...patch,
      ...(patch.error !== undefined ? { error: sanitizedError } : {}),
      ...(patch.account !== undefined ? { account: sanitizedAccount } : {})
    };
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
    const error = this.tunnelState.error ? redactTunnelSecrets(this.tunnelState.error) : undefined;
    return {
      ...this.tunnelState,
      ...(error ? { error } : { error: undefined }),
      available: !!exe,
      exePath: exe || undefined,
      offline: isNetworkError(error) || undefined
    };
  }

  private static spawnTunnel(exe: string, args: string[]): ChildProcess {
    const dataDir = process.env.NEEMO_TUNNEL_DATA_DIR;
    const finalArgs = dataDir ? [...args, '--cli-data-dir', dataDir] : args;
    const opts = {
      cwd: path.dirname(exe),
      env: { ...process.env, NO_COLOR: '1' },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe']
    };
    let child: ChildProcess;
    if (/\.(m?js|cjs)$/i.test(exe)) {
      child = spawn(process.execPath, [exe, ...finalArgs], opts);
    } else if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe)) {
      child = spawn(exe, finalArgs, { ...opts, shell: true });
    } else {
      child = spawn(exe, finalArgs, opts);
    }
    // Avoid unhandled async EPIPE if the child exits while stdin writes are in flight.
    child.stdin?.on('error', () => {});
    return child;
  }

  /** Runs a short CLI command and returns everything it printed (internal only; never return raw text externally). */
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
   * Starts a GitHub device-code sign-in and waits until it finishes (or is cancelled).
   * The code is pushed through `tunnelState.login` so the UI / non-blocking callers receive it right away.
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
    const promise = new Promise<{ success: boolean; error?: string }>(resolve => {
      let settled = false;
      let text = '';
      let proc: ChildProcess | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const finish = (result: { success: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (proc && this.loginProcess === proc) this.loginProcess = null;
        if (this.loginPromise === promise) this.loginPromise = null;
        this.loginAbort = null;
        resolve(result);
      };

      try {
        proc = this.spawnTunnel(exe, ['tunnel', 'user', 'login', '--provider', 'github']);
      } catch (err: any) {
        const msg = redactTunnelSecrets(err?.message || String(err));
        this.setTunnelState({ state: 'error', error: msg });
        finish({ success: false, error: msg });
        return;
      }

      const activeProc = proc;
      this.loginProcess = activeProc;
      this.setTunnelState({ state: 'signing-in', error: undefined });

      timer = setTimeout(() => {
        if (this.loginProcess !== activeProc) return;
        try {
          activeProc.kill();
        } catch { }
        const msg = 'GitHub sign-in timed out. Start sign-in again to get a new code.';
        this.setTunnelState({ state: 'signed-out', login: undefined, error: msg });
        finish({ success: false, error: msg });
      }, SIGN_IN_TIMEOUT_MS);

      this.loginAbort = () => {
        try {
          activeProc.kill();
        } catch { }
        this.setTunnelState({ state: 'signed-out', login: undefined, error: undefined });
        finish({ success: false, error: 'Sign-in cancelled.' });
      };

      const onData = (d: Buffer) => {
        if (this.loginProcess !== activeProc) return;
        text += d.toString('utf-8');
        if (text.length > 16000) text = text.slice(-8000);
        const prompt = parseDeviceLogin(text);
        if (prompt && this.tunnelState.login?.userCode !== prompt.userCode) {
          this.setTunnelState({ state: 'signing-in', login: { ...prompt, startedAt: Date.now() } });
        }
      };
      activeProc.stdout?.on('data', onData);
      activeProc.stderr?.on('data', onData);
      activeProc.on('error', err => {
        if (this.loginProcess !== activeProc) return;
        const msg = redactTunnelSecrets(err.message);
        this.setTunnelState({ state: 'error', login: undefined, error: msg });
        finish({ success: false, error: msg });
      });
      activeProc.on('exit', async code => {
        if (this.loginProcess !== activeProc) return;
        this.loginProcess = null;
        if (this.loginCancelled) {
          this.setTunnelState({ state: 'signed-out', login: undefined, error: undefined });
          finish({ success: false, error: 'Sign-in cancelled.' });
          return;
        }
        // Clear `login` before refreshTunnelAccount so it does not bail out early.
        this.tunnelState = { ...this.tunnelState, login: undefined };
        const status = await this.refreshTunnelAccount();
        if (status.state === 'signed-in') {
          finish({ success: true });
        } else {
          const error = parseTunnelError(text) || `GitHub sign-in did not complete${code ? ` (exit code ${code})` : ''}.`;
          this.setTunnelState({ state: 'signed-out', login: undefined, error });
          finish({ success: false, error });
        }
      });
    });
    this.loginPromise = promise;
    return promise;
  }

  /**
   * Starts GitHub device-code sign-in for MCP/automated callers and returns as soon as
   * `verificationUri` and `userCode` are available (or if already signed in / errored),
   * without blocking for 15 minutes while the user authorizes in the browser.
   */
  public static async startTunnelSignIn(promptWaitMs = SIGN_IN_PROMPT_WAIT_MS): Promise<StartTunnelSignInResult> {
    if (this.tunnelState.login) {
      return {
        success: true,
        needsSignIn: true,
        alreadyInProgress: true,
        state: 'signing-in',
        verificationUri: this.tunnelState.login.verificationUri,
        userCode: this.tunnelState.login.userCode,
        startedAt: this.tunnelState.login.startedAt,
        message: `GitHub sign-in is already in progress. Open ${this.tunnelState.login.verificationUri} and enter code ${this.tunnelState.login.userCode}.`
      };
    }

    if (this.tunnelState.state === 'connected' || this.tunnelState.state === 'signed-in') {
      return {
        success: true,
        needsSignIn: false,
        alreadySignedIn: true,
        state: this.tunnelState.state,
        ...(this.tunnelState.account ? { account: this.tunnelState.account } : {}),
        message: 'Already signed in to GitHub for public dev tunnels.'
      };
    }

    const exe = this.getVsCodeTunnelExe();
    if (!exe) {
      this.setTunnelState({ state: 'error', error: MISSING_CLI });
      return {
        success: false,
        needsSignIn: false,
        state: 'error',
        error: MISSING_CLI
      };
    }

    if (this.tunnelState.state === 'unknown') {
      const refreshed = await this.refreshTunnelAccount();
      if (refreshed.state === 'signed-in' || refreshed.state === 'connected') {
        return {
          success: true,
          needsSignIn: false,
          alreadySignedIn: true,
          state: refreshed.state,
          ...(refreshed.account ? { account: refreshed.account } : {}),
          message: 'Already signed in to GitHub for public dev tunnels.'
        };
      }
      if (refreshed.state === 'error') {
        return {
          success: false,
          needsSignIn: false,
          state: refreshed.state,
          ...(refreshed.offline ? { offline: true } : {}),
          error: refreshed.error || 'Could not check tunnel sign-in status.'
        };
      }
    }

    const loginPromise = this.signInTunnel();
    const activeLogin = this.getTunnelStatus().login;
    if (activeLogin) {
      return {
        success: true,
        needsSignIn: true,
        state: 'signing-in',
        verificationUri: activeLogin.verificationUri,
        userCode: activeLogin.userCode,
        startedAt: activeLogin.startedAt,
        message: `Open ${activeLogin.verificationUri} and enter code ${activeLogin.userCode} to sign in with GitHub.`
      };
    }

    return await new Promise<StartTunnelSignInResult>(resolve => {
      let done = false;
      let offStatus: (() => void) | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const finish = (result: StartTunnelSignInResult) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        offStatus?.();
        resolve(result);
      };

      offStatus = this.onTunnelStatus(status => {
        if (status.login) {
          finish({
            success: true,
            needsSignIn: true,
            state: 'signing-in',
            verificationUri: status.login.verificationUri,
            userCode: status.login.userCode,
            startedAt: status.login.startedAt,
            message: `Open ${status.login.verificationUri} and enter code ${status.login.userCode} to sign in with GitHub.`
          });
        }
      });

      timer = setTimeout(() => {
        this.cancelTunnelSignIn();
        finish({
          success: false,
          needsSignIn: false,
          state: 'error',
          error: 'Timed out waiting for GitHub sign-in code from the dev tunnel CLI.'
        });
      }, promptWaitMs);

      void loginPromise.then(res => {
        const current = this.getTunnelStatus();
        if (res.success) {
          finish({
            success: true,
            needsSignIn: false,
            alreadySignedIn: true,
            state: current.state,
            ...(current.account ? { account: current.account } : {}),
            message: 'Signed in to GitHub for public dev tunnels.'
          });
        } else {
          const errMsg = res.error ? redactTunnelSecrets(res.error) : 'GitHub sign-in did not complete.';
          finish({
            success: false,
            needsSignIn: false,
            state: current.state,
            ...(isNetworkError(errMsg) ? { offline: true } : {}),
            error: errMsg
          });
        }
      });
    });
  }

  /** Cancels a pending GitHub sign-in (the standalone one, or the one forward-internal started). */
  public static cancelTunnelSignIn(): { cancelled: boolean; state: TunnelStatus['state'] } {
    const hadPending = Boolean(
      this.loginProcess ||
        (this.tunnelProcess && !this.portUriFormat) ||
        this.tunnelState.login ||
        this.tunnelState.state === 'signing-in'
    );

    if (this.loginProcess || this.loginAbort) {
      this.loginCancelled = true;
      this.loginAbort?.();
    }
    if (this.tunnelProcess && !this.portUriFormat) {
      this.tunnelCancelled = true;
      this.tunnelAbort?.();
    } else if (hadPending) {
      this.setTunnelState({ state: 'signed-out', login: undefined, error: undefined });
    }

    return {
      cancelled: hadPending,
      state: this.getTunnelStatus().state
    };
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
    const proc = this.tunnelProcess;
    this.tunnelProcess = null;
    this.portUriFormat = null;
    this.tunnelReadyPromise = null;
    this.tunnelAbort = null;
    if (proc && !proc.killed) {
      try {
        proc.stdin?.write('[]\n');
        proc.kill();
      } catch { }
    }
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
    this.tunnelCancelled = false;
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

    let readyRef: Promise<boolean> | null = null;
    const ready = new Promise<boolean>(resolve => {
      let settled = false;
      let text = '';
      let timer: ReturnType<typeof setTimeout> | null = null;
      let proc: ChildProcess | null = null;

      const settle = (ok: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (!ok && readyRef && this.tunnelReadyPromise === readyRef) {
          this.tunnelReadyPromise = null;
        }
        if (!ok) this.tunnelAbort = null;
        if (ok) {
          this.tunnelAbort = null;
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
        proc = this.spawnTunnel(exe, ['--verbose', 'tunnel', 'forward-internal', '--provider', 'github']);
        const activeProc = proc;
        this.tunnelProcess = activeProc;

        this.tunnelAbort = () => {
          if (this.tunnelProcess === activeProc) this.tunnelProcess = null;
          this.portUriFormat = null;
          if (readyRef && this.tunnelReadyPromise === readyRef) this.tunnelReadyPromise = null;
          try {
            activeProc.kill();
          } catch { }
          settle(false);
        };

        const onData = (data: Buffer) => {
          if (this.tunnelProcess !== activeProc) return;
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
            arm(SIGN_IN_TIMEOUT_MS, 'GitHub sign-in timed out. Create the public link again to get a new code.');
          }
        };

        activeProc.stdout?.on('data', onData);
        activeProc.stderr?.on('data', onData);

        activeProc.on('error', err => {
          if (this.tunnelProcess !== activeProc) return;
          console.warn('[PortForwardingService] Dev tunnel error:', err.message);
          this.tunnelProcess = null;
          settle(false, `Could not start the dev tunnel: ${redactTunnelSecrets(err.message)}`);
        });

        activeProc.on('exit', code => {
          if (this.tunnelProcess !== activeProc) return;
          const wasConnected = settled && !!this.portUriFormat;
          this.tunnelProcess = null;
          this.portUriFormat = null;
          this.tunnelReadyPromise = null;
          this.tunnelAbort = null;
          settle(false, parseTunnelError(text) || `The dev tunnel exited${code ? ` with code ${code}` : ''} before it was ready.`);
          if (wasConnected) {
            this.setTunnelState({ state: 'signed-in', error: undefined });
            for (const handle of Array.from(this.activeForwards.values())) {
              if (handle.entry.mode === 'public') void this.stopForwarding(handle.entry.projectId, 'Dev tunnel closed');
            }
          }
        });

        // Prime stdin with a blank line because code-tunnel eats line 1
        try {
          activeProc.stdin?.write('\n');
        } catch { }

        arm(30000, 'The dev tunnel did not respond in time. Check your internet connection and try again.');
      } catch (err: any) {
        console.warn('[PortForwardingService] Failed to spawn dev tunnel:', err);
        settle(false, `Could not start the dev tunnel: ${redactTunnelSecrets(err?.message || String(err))}`);
      }
    });
    readyRef = ready;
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

  private static async waitForTunnelOrSignInPrompt(): Promise<
    | { readonly kind: 'ready'; readonly ok: boolean }
    | { readonly kind: 'needsSignIn'; readonly verificationUri: string; readonly userCode: string }
  > {
    if (this.tunnelState.login) {
      return {
        kind: 'needsSignIn',
        verificationUri: this.tunnelState.login.verificationUri,
        userCode: this.tunnelState.login.userCode
      };
    }

    return await new Promise(resolve => {
      let done = false;
      let offStatus: (() => void) | null = null;

      const finish = (
        outcome:
          | { readonly kind: 'ready'; readonly ok: boolean }
          | { readonly kind: 'needsSignIn'; readonly verificationUri: string; readonly userCode: string }
      ) => {
        if (done) return;
        done = true;
        offStatus?.();
        resolve(outcome);
      };

      offStatus = this.onTunnelStatus(status => {
        if (status.login) {
          finish({
            kind: 'needsSignIn',
            verificationUri: status.login.verificationUri,
            userCode: status.login.userCode
          });
        }
      });

      void this.ensureTunnelReady().then(ok => {
        finish({ kind: 'ready', ok });
      });
    });
  }

  /**
   * Start forwarding a port for a project.
   * Enforces business rule: ONLY running projects with verified listening ports can forward.
   * "public" uses Neemo's bundled dev tunnel CLI; "localhost"/"lan" use a local TCP proxy.
   *
   * When `mode === 'public'` and `waitForSignIn` is false (default), returns `needsSignIn` with
   * `verificationUri` and `userCode` as soon as the CLI requests GitHub device login, rather than
   * blocking for up to 15 minutes while keeping the tunnel waiting in the background.
   */
  public static async startForwarding(
    projectId: string,
    mode: 'localhost' | 'lan' | 'public' = 'public',
    options?: { readonly waitForSignIn?: boolean }
  ): Promise<StartPortForwardResult> {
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

    // Only an explicit "public" request may expose the port through a Dev Tunnel.
    if (mode === 'public') {
      const waitForSignIn = options?.waitForSignIn ?? false;
      let tunnelReady = false;

      if (waitForSignIn) {
        tunnelReady = await this.ensureTunnelReady();
      } else {
        const outcome = await this.waitForTunnelOrSignInPrompt();
        if (outcome.kind === 'needsSignIn') {
          return {
            success: false,
            needsSignIn: true,
            state: 'signing-in',
            verificationUri: outcome.verificationUri,
            userCode: outcome.userCode,
            message: `GitHub sign-in is required for public links. Open ${outcome.verificationUri} and enter code ${outcome.userCode}, then retry start_port_forward.`
          };
        }
        tunnelReady = outcome.ok;
      }

      if (tunnelReady && this.portUriFormat) {
        if (this.activeForwards.has(projectId)) {
          await this.stopForwarding(projectId);
        }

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

      const rawErr = this.tunnelCancelled
        ? 'GitHub sign-in was cancelled, so no public link was created.'
        : this.tunnelState.error || 'The dev tunnel could not start. Share on your network (LAN) instead, or try again.';
      const error = redactTunnelSecrets(rawErr);
      return {
        success: false,
        ...(isNetworkError(error) ? { offline: true } : {}),
        error
      };
    }

    if (this.activeForwards.has(projectId)) {
      await this.stopForwarding(projectId);
    }

    // Local / LAN TCP Proxy
    let forwardPort = allocatedPort + 10000;
    while (!(await PortManager.isPortAvailable(forwardPort)) && forwardPort < 65000) {
      forwardPort++;
    }

    const listenHost = mode === 'lan' ? '0.0.0.0' : '127.0.0.1';
    const localIp = this.getLocalNetworkIp();

    return new Promise(resolve => {
      const server = net.createServer(clientSocket => {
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
