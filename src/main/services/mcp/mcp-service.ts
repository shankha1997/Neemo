import fs from 'fs';
import path from 'path';
import {
  ValidationError,
  type AgentApprovalRequest,
  type AgentPolicyState,
  type AgentVisualEffect,
  type CursorGlobalInstallResult,
  type GlobalAllClientsInstallResult,
  type GlobalClientDetectionStatus,
  type GlobalClientInstallResult,
  type McpServerStatus,
  type McpToolInvocationRecord,
  type SupportedIdeClient
} from '../../../shared/mirror-types';
import type { McpToolAllowRule, MobileDevAction, ProjectMetadata, StartProjectResult, TunnelStatus } from '../../../shared/types';
import { ChromiumBrowserManager } from '../chromium-browser';
import { ConfigManager } from '../config-manager';
import { ConsoleService } from '../console-service';
import { DeviceManager } from '../device-manager';
import { ReverseTetherService } from '../reverse-tether-service';
import { DiscoveryEngine } from '../discovery-engine';
import { PortForwardingService } from '../forwarding-service';
import { LoggerService } from '../logger-service';
import { NetworkTracker } from '../network-tracker';
import { PortManager } from '../port-manager';
import { ProcessManager } from '../process-manager';
import { StorageService } from '../storage-service';
import { AgentSafetyPolicyEngine } from '../mirror/agent-safety-policy';
import { MirrorManager } from '../mirror/mirror-manager';
import { buildRegisteredAndroidAppMap } from './android-package-detector';
import { McpStreamableHttpServer } from './http-transport';
import {
  generateIdeClientConfigs,
  inspectAllGlobalClients,
  installAllGlobalClients,
  installClientGlobalConfig,
  installCursorGlobalMcpConfig
} from './ide-config-generator';
import { McpProtocolHandler } from './mcp-protocol-handler';
import { resolveStableBridgeScriptPath, syncStableBridgeAndRuntime } from './runtime-state';
import { McpToolRegistry } from './tool-registry';
import { WebViewInspectorService, agentActivityText } from './webview-inspector';

const MAX_RECORD_HISTORY = 200;

type StatusListener = (status: McpServerStatus) => void;
type RecordListener = (record: McpToolInvocationRecord) => void;
type EffectListener = (effect: AgentVisualEffect) => void;
type ApprovalReqListener = (req: AgentApprovalRequest) => void;
type ApprovalResListener = (payload: { approvalId: string; approved: boolean }) => void;
type PolicyListener = (policy: AgentPolicyState) => void;
type ProjectsUpdatedListener = (projects: ProjectMetadata[]) => void;

export interface McpServiceInitOptions {
  readonly startProject?: (
    projectId: string,
    options?: { port?: number; onConflict?: 'fail' | 'use_suggested' | 'kill_existing' }
  ) => Promise<StartProjectResult>;
}

/**
 * Manages Neemo's embedded dual-protocol MCP server, safety gates, action recorder,
 * and live tool call inspection stream.
 */
export class McpService {
  private static initialized = false;
  private static records: McpToolInvocationRecord[] = [];
  private static server: McpStreamableHttpServer | null = null;
  private static handler: McpProtocolHandler | null = null;
  private static registry: McpToolRegistry | null = null;
  private static webviewInspector: WebViewInspectorService | null = null;
  private static snapshotHooked = false;
  private static lastError: string | undefined;
  private static port = 3848;
  private static bearerToken = '';
  private static enabled = true;
  private static projectStarter: McpServiceInitOptions['startProject'] = undefined;

  private static statusListeners = new Set<StatusListener>();
  private static recordListeners = new Set<RecordListener>();
  private static effectListeners = new Set<EffectListener>();
  private static approvalReqListeners = new Set<ApprovalReqListener>();
  private static approvalResListeners = new Set<ApprovalResListener>();
  private static policyListeners = new Set<PolicyListener>();
  private static projectsUpdatedListeners = new Set<ProjectsUpdatedListener>();

  public static readonly safetyPolicy = new AgentSafetyPolicyEngine({
    onPolicyChanged: policy => {
      for (const l of this.policyListeners) l(policy);
      this.emitStatus();
    },
    onApprovalRequested: req => {
      ChromiumBrowserManager.notifyApprovalRequested(req);
      for (const l of this.approvalReqListeners) l(req);
    },
    onApprovalResolved: (approvalId, approved) => {
      ChromiumBrowserManager.notifyApprovalResolved(approvalId);
      for (const l of this.approvalResListeners) l({ approvalId, approved });
    },
    onAllowRuleAdded: () => {
      const state = this.safetyPolicy.getState();
      StorageService.updateSettings({
        mcpAllowRules: state.allowRules.map(r => ({ ...r }))
      });
    }
  });

  private static resolveSourceBridgeScriptPath(): string {
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'bin', 'neemo-mcp-bridge.mjs') : '',
      path.join(__dirname, '../../../bin/neemo-mcp-bridge.mjs'),
      path.join(process.cwd(), 'bin', 'neemo-mcp-bridge.mjs')
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return candidates[candidates.length - 1] ?? path.join(process.cwd(), 'bin', 'neemo-mcp-bridge.mjs');
  }

  public static resolveBridgeScriptPath(): string {
    const stablePath = resolveStableBridgeScriptPath();
    const allowStableInTest = !process.env['VITEST'] || Boolean(process.env['NEEMO_STATE_DIR']?.trim());
    if (allowStableInTest && fs.existsSync(stablePath)) {
      return stablePath;
    }
    return this.resolveSourceBridgeScriptPath();
  }

  public static setProjectStarter(fn: McpServiceInitOptions['startProject']): void {
    this.projectStarter = fn;
  }

  public static async initialize(options?: McpServiceInitOptions): Promise<McpServerStatus> {
    if (options?.startProject) this.projectStarter = options.startProject;
    PortForwardingService.initialize();
    void ReverseTetherService.initialize();

    if (!this.webviewInspector) {
      this.webviewInspector = new WebViewInspectorService({
        adb: {
          requireReadyDevice: id => MirrorManager.adbAdapter.requireReadyDevice(id),
          getDeviceState: id => MirrorManager.adbAdapter.getDeviceState(id),
          execText: (id, cmd) => MirrorManager.adbAdapter.socketClient.execText(id, cmd),
          forward: (id, l, r) => MirrorManager.adbAdapter.socketClient.forward(id, l, r),
          removeForward: (id, l) => MirrorManager.adbAdapter.socketClient.removeForward(id, l),
          getInputMethodState: id => MirrorManager.adbAdapter.getInputMethodState(id)
        },
        desktop: {
          getTarget: id => ChromiumBrowserManager.getCdpTarget(id)
        },
        projects: {
          getProjects: () => ConfigManager.applyOverrides(StorageService.getProjects())
        }
      });
    }

    if (!this.snapshotHooked) {
      this.snapshotHooked = true;
      MirrorManager.adbAdapter.onDeviceSnapshot(readyIds => {
        void this.webviewInspector?.syncConnectedDevices(readyIds);
      });
    }

    this.safetyPolicy.setProjectPolicyResolver(({ projectId, packageName }) => {
      const projects = ConfigManager.applyOverrides(StorageService.getProjects());
      let resolvedProject = projectId ? projects.find(p => p.id === projectId) : undefined;
      if (!resolvedProject && packageName) {
        const reg = buildRegisteredAndroidAppMap(projects).get(packageName.toLowerCase());
        if (reg) resolvedProject = projects.find(p => p.id === reg.projectId);
      }
      if (!resolvedProject) return null;
      return {
        projectId: resolvedProject.id,
        allowedTools: resolvedProject.mcpAllowedTools ?? []
      };
    });

    ChromiumBrowserManager.setApprovalResolver((approvalId, approved, alwaysAllowScope) => {
      return this.safetyPolicy.resolveApproval(approvalId, approved, alwaysAllowScope);
    });

    if (!this.registry) {
      const wv = this.webviewInspector;
      this.registry = new McpToolRegistry({
        safetyPolicy: this.safetyPolicy,
        onRecordInvocation: record => this.upsertRecord(record),
        onVisualEffect: effect => {
          this.server?.broadcastSseEvent('visual_effect', effect);
          for (const l of this.effectListeners) l(effect);
        },
        device: {
          listDevices: () => MirrorManager.adbAdapter.listDevices(),
          getDeviceState: id => MirrorManager.adbAdapter.getDeviceState(id),
          requireReadyDevice: id => MirrorManager.adbAdapter.requireReadyDevice(id),
          captureScreenshot: (id, opts) => MirrorManager.captureScreenshot(id, opts),
          dumpUiTree: q => MirrorManager.adbAdapter.dumpUiTree(q),
          resolveElement: (id, sel) => MirrorManager.adbAdapter.resolveElement(id, sel),
          readLogs: (id, filter) => MirrorManager.adbAdapter.readLogs(id, filter),
          tap: (id, x, y) => MirrorManager.streamManager.tap(id, x, y),
          longPress: (id, x, y, d) => MirrorManager.streamManager.longPress(id, x, y, d),
          swipe: g => MirrorManager.streamManager.swipe(g),
          typeText: (id, t, sub) => MirrorManager.streamManager.typeText(id, t, sub),
          pressAndroidKey: (id, k) => MirrorManager.streamManager.pressAndroidKey(id, k),
          openUrl: (id, u) => MirrorManager.adbAdapter.openUrl(id, u),
          manageApp: (id, a, target) => MirrorManager.adbAdapter.manageApp(id, a, target)
        },
        reverseTether: {
          start: (deviceId, port) => ReverseTetherService.start(deviceId, port),
          stop: deviceId => ReverseTetherService.stop(deviceId),
          getStatus: deviceId => ReverseTetherService.getStatus(deviceId)
        },
        workspace: {
          listProjects: async () => {
            const synced = await ProcessManager.syncLiveProcesses(StorageService.getProjects());
            return ConfigManager.applyOverrides(synced).map(p => ({ ...p }));
          },
          getProject: async id => {
            const synced = await ProcessManager.syncLiveProcesses(StorageService.getProjects());
            const found = ConfigManager.applyOverrides(synced).find(p => p.id === id);
            return found ? { ...found } : null;
          },
          ensureProject: async (targetPath, rescan) => await this.ensureProject(targetPath, rescan),
          scanProjects: async rootPath => await this.scanProjects(rootPath),
          startProject: async (id, port, opts) => {
            if (!this.projectStarter) {
              return { success: false, error: 'Project starter is not wired yet.' };
            }
            return await this.projectStarter(id, {
              ...(port !== undefined ? { port } : {}),
              ...(opts?.onConflict ? { onConflict: opts.onConflict } : {})
            });
          },
          stopProject: async id => {
            const success = await ProcessManager.stopProject(id);
            ChromiumBrowserManager.closeBrowser(id, true);
            return { success };
          },
          stopAllProjects: async () => await this.stopAllProjects(),
          restartProject: async id => await ProcessManager.restartProject(id),
          getLogs: async (id, limit) => LoggerService.getLogs(id, limit ?? 120),
          getNetworkRequests: async (id, limit) => {
            NetworkTracker.flush();
            return NetworkTracker.getRequests(id).slice(-(limit ?? 100));
          },
          getNetworkDetails: async (id, reqId) => await NetworkTracker.getDetails(id, reqId),
          getConsoleLogs: async (id, limit) => {
            ConsoleService.flush();
            return ConsoleService.get(id).slice(-(limit ?? 100));
          },
          isSensitiveDataAllowed: id => {
            const found = ConfigManager.applyOverrides(StorageService.getProjects()).find(p => p.id === id);
            return Boolean(found?.mcpAllowSensitiveData);
          },
          openBrowser: async (id, url) => {
            const p = ConfigManager.applyOverrides(StorageService.getProjects()).find(x => x.id === id);
            const port = p?.allocatedPort || p?.preferredPort || p?.configuredPort;
            const targetUrl = url || (port ? `http://localhost:${port}` : '');
            if (!targetUrl) {
              throw new Error(`No URL available for project "${id}". Start the project first or pass a url.`);
            }
            await ChromiumBrowserManager.openBrowser(id, targetUrl, p?.customDisplayName || p?.name);
            return { opened: true, projectId: id, url: targetUrl };
          },
          closeBrowser: async id => {
            const wasOpen = ChromiumBrowserManager.isBrowserOpen(id);
            if (wasOpen) {
              ChromiumBrowserManager.closeBrowser(id, true);
            }
            return { projectId: id, closed: wasOpen, wasOpen };
          },
          reloadBrowser: async (id, hard, agentName) => {
            if (!ChromiumBrowserManager.isBrowserOpen(id)) {
              throw new ValidationError(`Neemo desktop browser is not open for project "${id}". Call open_project_browser first.`);
            }
            await ChromiumBrowserManager.showAgent(id, {
              action: 'reload',
              agent: agentName,
              message: hard ? 'Reloading the page (cache off)' : agentActivityText({ action: 'reload' })
            });
            if (hard) {
              const target = await ChromiumBrowserManager.getCdpTarget(id);
              await target.sendCommand('Page.reload', { ignoreCache: true });
            } else {
              ChromiumBrowserManager.reloadBrowser(id);
            }
            return { projectId: id, reloaded: true, hard: Boolean(hard) };
          },
          listPortForwards: async () => PortForwardingService.getAllForwards(),
          startPortForward: async (id, mode) => {
            if (mode === 'public' && !this.isNetworkOnline()) {
              return { success: false, offline: true, error: 'No internet connection.' };
            }
            return await PortForwardingService.startForwarding(id, mode, { waitForSignIn: false });
          },
          stopPortForward: async id => await PortForwardingService.stopForwarding(id, 'MCP agent request'),
          runOnlyProject: async (id, port) => await this.runOnlyProject(id, port),
          getTunnelStatus: async refresh => {
            const current = PortForwardingService.getTunnelStatus();
            const shouldRefresh = refresh === true || (refresh !== false && current.state === 'unknown');
            const status = shouldRefresh ? await PortForwardingService.refreshTunnelAccount() : current;
            return this.formatTunnelStatusForMcp(status);
          },
          startTunnelSignIn: async () => {
            if (!this.isNetworkOnline()) {
              return { success: false, needsSignIn: false, offline: true, state: 'error', error: 'No internet connection.' };
            }
            return (await PortForwardingService.startTunnelSignIn()) as unknown as Record<string, unknown>;
          },
          cancelTunnelSignIn: async () => {
            const res = PortForwardingService.cancelTunnelSignIn();
            return {
              ...res,
              message: res.cancelled ? 'GitHub tunnel sign-in cancelled.' : 'No pending tunnel sign-in to cancel.'
            };
          },
          runOnDevice: async (id, serial) => await DeviceManager.runOnDevice(id, serial),
          devAction: async (id, action: MobileDevAction) => await DeviceManager.devAction(id, action)
        },
        webview: {
          listWebViews: deviceId => wv.listWebViews(deviceId),
          eval: args => wv.eval(args),
          click: args => wv.click(args),
          type: args => wv.type(args),
          scroll: args => wv.scroll(args),
          waitFor: args => wv.waitFor(args),
          query: args => wv.query(args),
          ancestors: args => wv.ancestors(args),
          matchedStyles: args => wv.matchedStyles(args),
          focusState: args => wv.focusState(args),
          navigate: args => wv.navigate(args),
          screenshot: args => wv.screenshot(args),
          getConsole: args => wv.getConsole(args),
          getNetwork: args => wv.getNetwork(args),
          peekTargetPolicyContext: args => wv.peekTargetPolicyContext(args)
        }
      });
    }

    if (!this.handler) {
      this.handler = new McpProtocolHandler(this.registry, { name: 'neemo-mcp', version: '1.0.0' });
    }

    if (!this.initialized) {
      this.initialized = true;
      const settings = StorageService.getSettings();
      this.enabled = settings.mcpEnabled !== false;
      this.port = this.clampPort(settings.mcpPort ?? 3848);
      this.bearerToken = settings.mcpBearerToken ?? '';
      this.syncPolicyFromSettings();
    }

    if (this.enabled) {
      await this.start();
    } else {
      await this.stop();
    }
    return this.getStatus();
  }

  public static installCursorGlobalConfig(transport: 'http' | 'stdio' = 'http'): CursorGlobalInstallResult {
    this.syncRuntimeState(this.server?.isRunning() ?? false);
    const url = `http://127.0.0.1:${this.port}/mcp`;
    const result = installCursorGlobalMcpConfig({
      serverName: 'neemo',
      httpUrl: url,
      ...(this.bearerToken ? { bearerToken: this.bearerToken } : {}),
      bridgeScriptPath: this.resolveBridgeScriptPath(),
      transport
    });
    this.emitStatus();
    return result;
  }

  public static getClientStatuses(): readonly GlobalClientDetectionStatus[] {
    try {
      const url = `http://127.0.0.1:${this.port}/mcp`;
      return inspectAllGlobalClients({
        httpUrl: url,
        ...(this.bearerToken ? { bearerToken: this.bearerToken } : {}),
        bridgeScriptPath: this.resolveBridgeScriptPath()
      });
    } catch {
      return [];
    }
  }

  public static installClientGlobal(
    clientId: SupportedIdeClient,
    options?: {
      readonly transport?: 'http' | 'stdio';
      readonly mode?: 'install_if_missing' | 'sync' | 'overwrite';
    }
  ): GlobalClientInstallResult {
    this.syncRuntimeState(this.server?.isRunning() ?? false);
    const url = `http://127.0.0.1:${this.port}/mcp`;
    const result = installClientGlobalConfig(clientId, {
      httpUrl: url,
      ...(this.bearerToken ? { bearerToken: this.bearerToken } : {}),
      bridgeScriptPath: this.resolveBridgeScriptPath(),
      transport: options?.transport ?? 'stdio',
      mode: options?.mode ?? 'sync'
    });
    this.emitStatus();
    return result;
  }

  public static installAllClients(options?: {
    readonly transport?: 'http' | 'stdio';
    readonly mode?: 'install_if_missing' | 'sync' | 'overwrite';
    readonly onlyDetected?: boolean;
  }): GlobalAllClientsInstallResult {
    this.syncRuntimeState(this.server?.isRunning() ?? false);
    const url = `http://127.0.0.1:${this.port}/mcp`;
    const result = installAllGlobalClients({
      httpUrl: url,
      ...(this.bearerToken ? { bearerToken: this.bearerToken } : {}),
      bridgeScriptPath: this.resolveBridgeScriptPath(),
      transport: options?.transport ?? 'stdio',
      mode: options?.mode ?? 'sync',
      onlyDetected: options?.onlyDetected ?? false
    });
    this.emitStatus();
    return result;
  }

  private static resolveNeemoExePath(): string | undefined {
    const envExe = process.env['NEEMO_EXE']?.trim();
    if (envExe) return envExe;
    try {
      const electron = require('electron') as { app?: { isPackaged?: boolean } };
      if (electron?.app?.isPackaged) {
        return process.execPath;
      }
    } catch {
      /* outside Electron */
    }
    return undefined;
  }

  private static syncRuntimeState(active: boolean): void {
    const isIsolatedUserDataDir = process.argv.some(a => a.startsWith('--user-data-dir'));
    const hasExplicitRuntimeTarget = Boolean(
      process.env['NEEMO_STATE_DIR']?.trim() || process.env['NEEMO_MCP_RUNTIME_FILE']?.trim()
    );
    if (isIsolatedUserDataDir && !hasExplicitRuntimeTarget) {
      return;
    }
    try {
      const url = `http://127.0.0.1:${this.port}/mcp`;
      const exePath = this.resolveNeemoExePath();
      syncStableBridgeAndRuntime({
        sourceBridgePath: this.resolveSourceBridgeScriptPath(),
        url,
        port: this.port,
        ...(this.bearerToken ? { bearerToken: this.bearerToken } : {}),
        ...(exePath ? { exePath } : {}),
        ...(active ? { pid: process.pid } : {})
      });
    } catch {
      /* ignore runtime sync errors */
    }
  }

  private static syncAutoConfiguredClients(): void {
    if (
      process.env['VITEST'] ||
      process.env['NEEMO_SKIP_GLOBAL_CLIENT_SYNC'] === '1' ||
      process.argv.some(a => a.startsWith('--user-data-dir')) ||
      !this.enabled
    ) {
      return;
    }
    try {
      const settings = StorageService.getSettings();
      if (settings.mcpAutoConfigureClients === false) return;
      const url = `http://127.0.0.1:${this.port}/mcp`;
      installAllGlobalClients({
        httpUrl: url,
        ...(this.bearerToken ? { bearerToken: this.bearerToken } : {}),
        bridgeScriptPath: this.resolveBridgeScriptPath(),
        transport: 'stdio',
        mode: 'sync',
        onlyDetected: false
      });
    } catch {
      /* never fail startup if one client path is unwritable */
    }
  }

  private static canonicalizePath(targetPath: string): string {
    const resolved = path.resolve(targetPath);
    let real = resolved;
    try {
      real = fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
    } catch {
      real = resolved;
    }
    const parsed = path.parse(real);
    const trimmed = real.length > parsed.root.length ? real.replace(/[\\/]+$/, '') : real;
    const normalized = path.normalize(trimmed);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  }

  private static isSubPath(parentCanon: string, childCanon: string): boolean {
    const rel = path.relative(parentCanon, childCanon);
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  private static matchProjectsForPath(projects: readonly ProjectMetadata[], targetCanon: string): ProjectMetadata[] {
    const exact: ProjectMetadata[] = [];
    const insideTarget: ProjectMetadata[] = [];
    const enclosingTarget: Array<{ proj: ProjectMetadata; len: number }> = [];

    for (const p of projects) {
      if (!p.path) continue;
      const projCanon = this.canonicalizePath(p.path);
      if (projCanon === targetCanon) {
        exact.push(p);
      } else if (this.isSubPath(targetCanon, projCanon)) {
        insideTarget.push(p);
      } else if (this.isSubPath(projCanon, targetCanon)) {
        enclosingTarget.push({ proj: p, len: projCanon.length });
      }
    }

    if (exact.length > 0) return [...exact, ...insideTarget];
    if (insideTarget.length > 0) return insideTarget;
    enclosingTarget.sort((a, b) => b.len - a.len);
    return enclosingTarget.map(x => x.proj);
  }

  public static async ensureProject(targetPath: string, rescan = false): Promise<Record<string, unknown>> {
    const raw = targetPath.trim();
    if (!raw) {
      throw new ValidationError('Provide a non-empty workspace or project directory path.');
    }
    const resolvedInput = path.resolve(raw);
    if (!fs.existsSync(resolvedInput)) {
      throw new ValidationError(`Directory does not exist: ${resolvedInput}`);
    }
    if (!fs.statSync(resolvedInput).isDirectory()) {
      throw new ValidationError(`Path is not a directory: ${resolvedInput}`);
    }

    const targetCanon = this.canonicalizePath(resolvedInput);
    const settings = StorageService.getSettings();
    const existing = StorageService.getProjects();
    const initialMatches = this.matchProjectsForPath(existing, targetCanon);
    const exactOrChildFound = initialMatches.some(p => {
      const pc = this.canonicalizePath(p.path);
      return pc === targetCanon || this.isSubPath(targetCanon, pc);
    });
    const needsScan =
      rescan ||
      initialMatches.length === 0 ||
      (!exactOrChildFound && (await DiscoveryEngine.isProjectDirectory(resolvedInput)));

    if (!needsScan) {
      const synced = await ProcessManager.syncLiveProcesses(ConfigManager.applyOverrides(existing));
      StorageService.setProjects(synced);
      const matched = this.matchProjectsForPath(synced, targetCanon);
      return {
        count: matched.length,
        created: 0,
        projects: matched.map(p => ({ ...p }))
      };
    }

    const discovered = await DiscoveryEngine.scan(resolvedInput, settings.maxScanDepth);
    const merged = existing.map(p => ({ ...p }));
    const idxById = new Map<string, number>();
    const idxByPath = new Map<string, number>();
    merged.forEach((p, idx) => {
      idxById.set(p.id, idx);
      if (p.path) idxByPath.set(this.canonicalizePath(p.path), idx);
    });

    let created = 0;
    for (const disc of discovered) {
      const discCanon = this.canonicalizePath(disc.path);
      const existingIdx = idxById.get(disc.id) ?? idxByPath.get(discCanon);
      if (existingIdx !== undefined) {
        const prev = merged[existingIdx]!;
        merged[existingIdx] = {
          ...disc,
          customDisplayName: prev.customDisplayName,
          isFavorite: prev.isFavorite,
          preferredPort: prev.preferredPort,
          fallbackPorts: prev.fallbackPorts,
          customCommand: prev.customCommand,
          env: prev.env,
          defaultScript: prev.defaultScript,
          deviceRunCommand: prev.deviceRunCommand,
          androidPackage: prev.androidPackage,
          mcpAllowedTools: prev.mcpAllowedTools,
          mcpAllowSensitiveData: prev.mcpAllowSensitiveData,
          status: prev.status,
          pid: prev.pid,
          allocatedPort: prev.allocatedPort,
          lastStarted: prev.lastStarted,
          lastUsed: prev.lastUsed
        };
      } else {
        const nextIdx = merged.length;
        merged.push({ ...disc });
        idxById.set(disc.id, nextIdx);
        idxByPath.set(discCanon, nextIdx);
        created += 1;
      }
    }

    const synced = await ProcessManager.syncLiveProcesses(ConfigManager.applyOverrides(merged));
    StorageService.setProjects(synced);
    this.emitProjectsUpdated(synced);
    const matched = this.matchProjectsForPath(synced, targetCanon);
    return {
      count: matched.length,
      created,
      projects: matched.map(p => ({ ...p }))
    };
  }

  public static async scanProjects(rootPath?: string): Promise<Record<string, unknown>> {
    const settings = StorageService.getSettings();
    const targetDir = rootPath?.trim() || settings.activeRootDirectory;
    if (!targetDir) {
      throw new ValidationError(
        'No rootPath provided and no activeRootDirectory is configured in Neemo settings. Pass rootPath explicitly or call ensure_project({ path }).'
      );
    }
    const resolvedDir = path.resolve(targetDir);
    if (!fs.existsSync(resolvedDir)) {
      throw new ValidationError(`Directory not found: ${resolvedDir}`);
    }

    const discovered = await DiscoveryEngine.scan(resolvedDir, settings.maxScanDepth);
    const withOverrides = ConfigManager.applyOverrides(discovered);
    const synced = await ProcessManager.syncLiveProcesses(withOverrides);
    StorageService.setProjects(synced);

    if (rootPath?.trim()) {
      StorageService.updateSettings({
        rootDirectories: settings.rootDirectories.includes(resolvedDir)
          ? settings.rootDirectories
          : [...settings.rootDirectories, resolvedDir],
        activeRootDirectory: resolvedDir
      });
    }

    this.emitProjectsUpdated(synced);
    return {
      count: synced.length,
      rootPath: resolvedDir,
      projects: synced.map(p => ({ ...p }))
    };
  }

  public static async stopAllProjects(): Promise<Record<string, unknown>> {
    const synced = await ProcessManager.syncLiveProcesses(StorageService.getProjects());
    StorageService.setProjects(synced);
    const projects = ConfigManager.applyOverrides(synced);

    const stoppedForwardProjectIds: string[] = [];
    for (const fwd of PortForwardingService.getAllForwards()) {
      if (fwd.isActive) {
        const stopped = await PortForwardingService.stopForwarding(fwd.projectId, 'Stopped all projects via MCP');
        if (stopped) stoppedForwardProjectIds.push(fwd.projectId);
      }
    }

    const targetIds = new Set<string>();
    for (const p of projects) {
      if (
        p.status === 'running' ||
        p.status === 'starting' ||
        p.status === 'stopping' ||
        Boolean(p.pid) ||
        ProcessManager.isProjectRunning(p.id)
      ) {
        targetIds.add(p.id);
      }
    }
    for (const running of ProcessManager.getAllRunning()) {
      targetIds.add(running.project.id);
    }

    const stoppedProjectIds: string[] = [];
    for (const id of targetIds) {
      const stopped = await ProcessManager.stopProject(id, true);
      ChromiumBrowserManager.closeBrowser(id, true);
      if (stopped) stoppedProjectIds.push(id);
    }

    return {
      success: true,
      count: stoppedProjectIds.length,
      stoppedProjectIds,
      stoppedForwardProjectIds
    };
  }

  private static isNetworkOnline(): boolean {
    try {
      const electron = require('electron') as { net?: { isOnline?: () => boolean } };
      if (electron?.net && typeof electron.net.isOnline === 'function') {
        return electron.net.isOnline();
      }
    } catch {
      /* outside Electron */
    }
    return true;
  }

  private static formatTunnelStatusForMcp(status: TunnelStatus): Record<string, unknown> {
    const signedIn = status.state === 'signed-in' || status.state === 'connected';
    const needsSignIn = status.state === 'signed-out' || status.state === 'signing-in' || Boolean(status.login);
    return {
      available: status.available,
      state: status.state,
      signedIn,
      needsSignIn,
      ...(status.account ? { account: status.account } : {}),
      ...(status.login
        ? {
            verificationUri: status.login.verificationUri,
            userCode: status.login.userCode,
            startedAt: status.login.startedAt
          }
        : {}),
      ...(status.offline ? { offline: true } : {}),
      ...(status.error ? { error: status.error } : {})
    };
  }

  public static async runOnlyProject(projectId: string, port?: number): Promise<Record<string, unknown>> {
    const synced = await ProcessManager.syncLiveProcesses(StorageService.getProjects());
    const projects = ConfigManager.applyOverrides(synced);
    const target = projects.find(p => p.id === projectId);
    if (!target) {
      throw new ValidationError(`Project "${projectId}" not found.`);
    }

    const stoppedForwardProjectIds: string[] = [];
    for (const fwd of PortForwardingService.getAllForwards()) {
      if (fwd.isActive && fwd.projectId !== projectId) {
        const stopped = await PortForwardingService.stopForwarding(
          fwd.projectId,
          `Switched to running only ${target.customDisplayName || target.name}`
        );
        if (stopped) stoppedForwardProjectIds.push(fwd.projectId);
      }
    }

    const otherIds = new Set<string>();
    for (const p of projects) {
      if (
        p.id !== projectId &&
        (p.status === 'running' || p.status === 'starting' || p.status === 'stopping' || Boolean(p.pid) || ProcessManager.isProjectRunning(p.id))
      ) {
        otherIds.add(p.id);
      }
    }
    for (const running of ProcessManager.getAllRunning()) {
      if (running.project.id !== projectId) otherIds.add(running.project.id);
    }

    const stoppedProjectIds: string[] = [];
    for (const otherId of otherIds) {
      const stopped = await ProcessManager.stopProject(otherId, true);
      ChromiumBrowserManager.closeBrowser(otherId, true);
      if (stopped) stoppedProjectIds.push(otherId);
    }

    const targetProc = ProcessManager.getRunningProcess(projectId);
    const targetRunning = Boolean(targetProc) || target.status === 'running' || target.status === 'starting';
    const currentPort = targetProc?.allocatedPort ?? target.allocatedPort ?? undefined;
    const currentPid = targetProc?.process.pid ?? target.pid ?? undefined;

    if (targetRunning && (port === undefined || port === currentPort)) {
      return {
        success: true,
        projectId,
        ...(currentPort !== undefined ? { port: currentPort } : {}),
        ...(currentPid !== undefined ? { pid: currentPid } : {}),
        alreadyRunning: true,
        stoppedProjectIds,
        stoppedForwardProjectIds
      };
    }

    if (targetRunning && port !== undefined && port !== currentPort) {
      await PortForwardingService.stopForwarding(projectId, 'Restarting on requested port');
      await ProcessManager.stopProject(projectId, true);
      ChromiumBrowserManager.closeBrowser(projectId, true);
    }

    if (!this.projectStarter) {
      return {
        success: false,
        projectId,
        error: 'Project starter is not wired yet.',
        stoppedProjectIds,
        stoppedForwardProjectIds
      };
    }

    const desiredPort = port ?? target.preferredPort ?? target.configuredPort ?? 3000;
    if (stoppedProjectIds.length > 0 || targetRunning) {
      for (let i = 0; i < 12; i++) {
        const free = (await PortManager.isPortAvailable(desiredPort)) && !(await PortManager.isPortListening(desiredPort, 150));
        if (free) break;
        await new Promise(r => setTimeout(r, 150));
      }
    }

    const startRes = await this.projectStarter(projectId, port !== undefined ? { port } : {});
    return {
      ...startRes,
      projectId,
      stoppedProjectIds,
      stoppedForwardProjectIds
    };
  }

  public static async start(): Promise<McpServerStatus> {
    if (!this.handler) {
      await this.initialize();
      return this.getStatus();
    }

    if (this.server?.isRunning()) {
      this.server.setBearerToken(this.bearerToken);
      this.syncRuntimeState(true);
      this.syncAutoConfiguredClients();
      this.emitStatus();
      return this.getStatus();
    }

    this.lastError = undefined;
    const srv = new McpStreamableHttpServer(this.handler, {
      port: this.port,
      bearerToken: this.bearerToken || undefined
    });

    try {
      const bound = await srv.start();
      this.server = srv;
      this.port = bound.port;
      this.syncRuntimeState(true);
      this.syncAutoConfiguredClients();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.server = null;
      // Avoid overwriting mcp-runtime.json when bind fails (e.g. EADDRINUSE from another live Neemo instance).
    }
    this.emitStatus();
    return this.getStatus();
  }

  public static syncPolicyFromSettings(): AgentPolicyState {
    const settings = StorageService.getSettings();
    return this.safetyPolicy.updatePolicySettings({
      alwaysAllowReadOnly: settings.mcpAlwaysAllowReadOnly !== false,
      allowedTools: settings.mcpAllowedTools ?? [],
      allowRules: settings.mcpAllowRules ?? []
    });
  }

  public static updatePolicySettings(patch: {
    readonly alwaysAllowReadOnly?: boolean;
    readonly allowedTools?: readonly string[];
    readonly allowRules?: readonly McpToolAllowRule[];
  }): AgentPolicyState {
    const next = this.safetyPolicy.updatePolicySettings(patch);
    StorageService.updateSettings({
      mcpAlwaysAllowReadOnly: next.alwaysAllowReadOnly,
      mcpAllowedTools: [...next.allowedTools],
      mcpAllowRules: next.allowRules.map(r => ({ ...r }))
    });
    return next;
  }

  public static async stop(): Promise<McpServerStatus> {
    if (this.webviewInspector) {
      await this.webviewInspector.disposeAll().catch(() => undefined);
    }
    if (this.server) {
      await this.server.stop();
      this.server = null;
    }
    if (!this.lastError) {
      this.syncRuntimeState(false);
    }
    this.emitStatus();
    return this.getStatus();
  }

  public static async updateConfig(patch: {
    readonly enabled?: boolean;
    readonly port?: number;
    readonly bearerToken?: string;
  }): Promise<McpServerStatus> {
    const prevPort = this.port;
    const prevEnabled = this.enabled;
    if (patch.enabled !== undefined) this.enabled = patch.enabled;
    if (patch.port !== undefined) this.port = this.clampPort(patch.port);
    if (patch.bearerToken !== undefined) this.bearerToken = patch.bearerToken.trim();

    StorageService.updateSettings({
      mcpEnabled: this.enabled,
      mcpPort: this.port,
      mcpBearerToken: this.bearerToken
    });

    if (!this.enabled) {
      await this.stop();
      return this.getStatus();
    }

    const needsRestart = !prevEnabled || !this.server?.isRunning() || this.port !== prevPort;
    if (needsRestart) {
      await this.stop();
      await this.start();
    } else {
      this.server?.setBearerToken(this.bearerToken || undefined);
      this.syncRuntimeState(true);
      this.syncAutoConfiguredClients();
      this.emitStatus();
    }
    return this.getStatus();
  }

  public static getStatus(): McpServerStatus {
    const url = `http://127.0.0.1:${this.port}/mcp`;
    return {
      enabled: this.enabled,
      running: this.server?.isRunning() ?? false,
      ...(this.lastError ? { error: this.lastError } : {}),
      port: this.port,
      url,
      hasToken: Boolean(this.bearerToken),
      activeSessions: this.handler?.getActiveSessionCount() ?? 0,
      toolCount: this.registry?.listTools().length ?? 0,
      policy: this.safetyPolicy.getState(),
      configs: generateIdeClientConfigs({
        serverName: 'neemo',
        httpUrl: url,
        ...(this.bearerToken ? { bearerToken: this.bearerToken } : {}),
        bridgeScriptPath: this.resolveBridgeScriptPath(),
        autoDiscoverStdio: true
      }),
      clientsStatus: this.getClientStatuses()
    };
  }

  public static listTools() {
    return this.registry?.listTools() ?? [];
  }

  public static getRecords(): readonly McpToolInvocationRecord[] {
    return [...this.records];
  }

  public static clearRecords(): void {
    this.records = [];
  }

  public static onStatusChanged(cb: StatusListener): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  public static onToolInvocation(cb: RecordListener): () => void {
    this.recordListeners.add(cb);
    return () => this.recordListeners.delete(cb);
  }

  public static onVisualEffect(cb: EffectListener): () => void {
    this.effectListeners.add(cb);
    return () => this.effectListeners.delete(cb);
  }

  public static onApprovalRequested(cb: ApprovalReqListener): () => void {
    this.approvalReqListeners.add(cb);
    return () => this.approvalReqListeners.delete(cb);
  }

  public static onApprovalResolved(cb: ApprovalResListener): () => void {
    this.approvalResListeners.add(cb);
    return () => this.approvalResListeners.delete(cb);
  }

  public static onPolicyChanged(cb: PolicyListener): () => void {
    this.policyListeners.add(cb);
    return () => this.policyListeners.delete(cb);
  }

  public static onProjectsUpdated(cb: ProjectsUpdatedListener): () => void {
    this.projectsUpdatedListeners.add(cb);
    return () => this.projectsUpdatedListeners.delete(cb);
  }

  private static emitProjectsUpdated(projects: ProjectMetadata[]): void {
    const payload = ConfigManager.applyOverrides(projects);
    for (const l of this.projectsUpdatedListeners) l(payload);
  }

  private static upsertRecord(record: McpToolInvocationRecord): void {
    const idx = this.records.findIndex(r => r.callId === record.callId);
    if (idx >= 0) {
      this.records = [...this.records.slice(0, idx), record, ...this.records.slice(idx + 1)];
    } else {
      this.records = [record, ...this.records].slice(0, MAX_RECORD_HISTORY);
    }
    for (const l of this.recordListeners) l(record);
  }

  private static emitStatus(): void {
    const snap = this.getStatus();
    for (const l of this.statusListeners) l(snap);
  }

  private static clampPort(port: number): number {
    if (!Number.isFinite(port)) return 3848;
    const p = Math.round(port);
    if (p < 1024 || p > 65535) return 3848;
    return p;
  }
}
