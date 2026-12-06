import { EventEmitter } from 'events';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const electronScratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neemo-electron-mock-'));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => electronScratchDir,
    getAppPath: () => process.cwd(),
    on: () => {},
    once: () => {},
    quit: () => {},
    requestSingleInstanceLock: () => true
  },
  BrowserWindow: {
    getAllWindows: () => []
  },
  ipcMain: {
    handle: () => {},
    on: () => {}
  },
  dialog: {},
  shell: {},
  net: {
    isOnline: () => true
  },
  clipboard: {},
  nativeImage: {},
  screen: {
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })
  },
  webContents: {},
  session: {}
}));

import { startProjectById } from '../src/main/ipc-handlers';
import { McpStreamableHttpServer } from '../src/main/services/mcp/http-transport';
import {
  buildGrokInstructionsBlock,
  getClientInstructionsDisplayPath,
  inspectClientGlobalInstructions,
  installClientGlobalInstructions,
  mergeGrokInstructionsDocument,
  NEEMO_GLOBAL_INSTRUCTIONS_MARKER,
  resolveClaudeConfigDir,
  resolveClientInstructionsPaths
} from '../src/main/services/mcp/global-instructions';
import {
  formatGrokTomlServerSection,
  inspectAllGlobalClients,
  installAllGlobalClients,
  installClientGlobalConfig,
  resolveClientGlobalMcpPath,
  SUPPORTED_IDE_CLIENTS,
  upsertGrokTomlServerSection
} from '../src/main/services/mcp/ide-config-generator';
import { McpProtocolHandler } from '../src/main/services/mcp/mcp-protocol-handler';
import { McpService } from '../src/main/services/mcp/mcp-service';
import {
  readRuntimeDiscoveryFile,
  resolveNeemoLocalDataDir,
  resolveRuntimeDiscoveryFilePath,
  resolveStableBridgeScriptPath,
  syncStableBridgeAndRuntime
} from '../src/main/services/mcp/runtime-state';
import { McpToolRegistry, type McpToolHost } from '../src/main/services/mcp/tool-registry';
import {
  WebViewInspectorService,
  type DesktopBrowserTarget,
  type WebViewAdbDriver
} from '../src/main/services/mcp/webview-inspector';
import { AgentSafetyPolicyEngine, isReadOnlyMcpTool } from '../src/main/services/mirror/agent-safety-policy';
import { PortManager } from '../src/main/services/port-manager';
import { ProcessManager } from '../src/main/services/process-manager';
import { StorageService } from '../src/main/services/storage-service';
import type { MirrorDeviceInfo } from '../src/shared/mirror-types';
import type { ProjectMetadata } from '../src/shared/types';

// @ts-expect-error ESM script without TS declaration
import * as bridgeMod from '../bin/neemo-mcp-bridge.mjs';

const tempRoots: string[] = [electronScratchDir];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function makeFakeDevice(serial = 'PIXEL-ZERO-1'): MirrorDeviceInfo {
  return {
    id: serial,
    serial,
    model: 'Pixel 8',
    manufacturer: 'Google',
    androidVersion: '15',
    sdkLevel: 35,
    connectionType: 'usb',
    status: 'connected',
    display: { widthPx: 1080, heightPx: 2400, densityDpi: 420, refreshRateHz: 120, supportedRefreshRatesHz: [60, 120] },
    orientation: 0,
    isMirroring: true
  };
}

function createCaptureStream() {
  const chunks: string[] = [];
  const stream = new EventEmitter() as unknown as NodeJS.WritableStream & { text: () => string; chunks: string[] };
  (stream as unknown as { write: (s: string) => boolean }).write = (chunk: string) => {
    chunks.push(String(chunk));
    return true;
  };
  stream.chunks = chunks;
  stream.text = () => chunks.join('');
  return stream;
}

function createStubRegistry(overrides: {
  safetyPolicy?: AgentSafetyPolicyEngine;
  workspace?: Partial<NonNullable<McpToolHost['workspace']>>;
  webview?: Partial<NonNullable<McpToolHost['webview']>>;
  onApprovalRequested?: (req: { approvalId: string; toolName: string }) => void;
} = {}) {
  const safetyPolicy =
    overrides.safetyPolicy ??
    new AgentSafetyPolicyEngine(
      overrides.onApprovalRequested ? { onApprovalRequested: overrides.onApprovalRequested } : {},
      150
    );

  const defaultProjects: Array<Record<string, unknown>> = [
    { id: 'p-alpha', name: 'alpha-web', path: 'D:/scratch/alpha-web', status: 'running', allocatedPort: 4200, pid: 1001 },
    { id: 'p-beta', name: 'beta-api', path: 'D:/scratch/beta-api', status: 'running', allocatedPort: 5000, pid: 1002 }
  ];

  const baseWorkspace: NonNullable<McpToolHost['workspace']> = {
    listProjects: async () => defaultProjects.map(p => ({ ...p })),
    getProject: async id => defaultProjects.find(p => p['id'] === id) ?? null,
    startProject: async (id, port, opts) => ({
      success: true,
      port: port ?? (opts?.onConflict === 'use_suggested' ? 4201 : 4200),
      pid: 2222
    }),
    stopProject: async id => {
      const found = defaultProjects.find(p => p['id'] === id);
      if (!found || found['status'] !== 'running') return { success: false };
      found['status'] = 'stopped';
      found['pid'] = null;
      found['allocatedPort'] = null;
      return { success: true };
    },
    restartProject: async () => ({ success: true, port: 4200 }),
    getLogs: async () => [],
    getNetworkRequests: async () => [],
    getNetworkDetails: async () => null,
    getConsoleLogs: async () => [],
    openBrowser: async (id, url) => ({ opened: true, projectId: id, url: url || 'http://localhost:4200' }),
    closeBrowser: async id => ({ projectId: id, closed: true, wasOpen: true }),
    reloadBrowser: async (id, hard) => ({ projectId: id, reloaded: true, hard: Boolean(hard) }),
    listPortForwards: async () => [],
    startPortForward: async (id, mode) => ({ success: true, entry: { projectId: id, mode, isActive: true } }),
    stopPortForward: async () => false,
    runOnDevice: async () => ({ success: true }),
    devAction: async () => ({ success: true }),
    ...overrides.workspace
  };

  const baseWebview: NonNullable<McpToolHost['webview']> = {
    listWebViews: async deviceId => ({ deviceId, count: 0, webviews: [] }),
    eval: async args => ({ value: args.expression, type: 'string' }),
    click: async args => ({ selector: args.selector, clicked: true, element: { tag: 'button', id: 'save', classes: [] } }),
    type: async args => ({
      selector: args.selector,
      typed: true,
      typedLength: args.text.length,
      valueLength: args.text.length,
      cleared: args.clear !== false,
      submitted: Boolean(args.submit),
      element: { tag: 'input', id: 'email', classes: [] }
    }),
    waitFor: async args => {
      args.assertActive?.();
      return { selector: args.selector, found: true, visible: args.visible !== false, elapsedMs: 5 };
    },
    query: async args => ({ selector: args.selector, totalMatches: 0, count: 0, matches: [] }),
    ancestors: async args => ({ selector: args.selector, found: false, count: 0, elements: [] }),
    matchedStyles: async args => ({ selector: args.selector, found: false, rules: [] }),
    focusState: async () => ({ hasFocus: false, activeElement: null, viewport: {}, softKeyboard: { shown: false } }),
    navigate: async args => ({ mode: 'full_load', url: args.url ?? 'http://localhost:4200/' }),
    screenshot: async () => ({ dataBase64: 'AQID', mimeType: 'image/png', metadata: { mimeType: 'image/png' } }),
    getConsole: async () => ({ count: 0, entries: [] }),
    getNetwork: async () => ({ count: 0, requests: [] }),
    peekTargetPolicyContext: async args => ({
      ...(args.projectId ? { projectId: args.projectId } : { packageName: 'com.example.app' }),
      foregroundPackage: 'com.example.app'
    }),
    ...overrides.webview
  };

  const registry = new McpToolRegistry({
    safetyPolicy,
    device: {
      listDevices: async () => [makeFakeDevice()],
      getDeviceState: async deviceId => ({
        deviceId,
        foregroundPackage: 'com.example.app',
        foregroundActivity: '.MainActivity',
        orientation: 0,
        battery: { levelPercent: 95, temperatureCelsius: 28, charging: true },
        activeWindowBounds: [0, 0, 1080, 2400],
        display: { widthPx: 1080, heightPx: 2400, densityDpi: 420, refreshRateHz: 120, supportedRefreshRatesHz: [60, 120] }
      }),
      requireReadyDevice: async deviceId => makeFakeDevice(deviceId),
      captureScreenshot: async () => ({
        mimeType: 'image/png',
        dataBase64: 'AQID',
        widthPx: 1080,
        heightPx: 2400,
        source: 'live_mirror'
      }),
      dumpUiTree: async deviceIdQuery => ({
        deviceId: deviceIdQuery.deviceId,
        capturedAtMs: Date.now(),
        root: null,
        flatNodes: [],
        totalRawNodes: 0,
        prunedNodes: 0
      }),
      resolveElement: async () => null,
      readLogs: async () => [],
      tap: async () => {},
      longPress: async () => {},
      swipe: async () => {},
      typeText: async () => {},
      pressAndroidKey: async () => {},
      openUrl: async () => {},
      manageApp: async () => 'ok'
    },
    workspace: baseWorkspace,
    webview: baseWebview
  });

  return { registry, safetyPolicy };
}

afterAll(() => {
  for (const root of tempRoots) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore scratch cleanup errors
    }
  }
});

describe('runtime-state.ts zero-setup local state & bridge syncing', () => {
  it('resolves Windows/POSIX local data dirs, stable bridge script paths, and discovery JSON paths', () => {
    expect(
      resolveNeemoLocalDataDir({
        platform: 'win32',
        localAppData: 'C:\\Users\\Alice\\AppData\\Local',
        homeDir: 'C:\\Users\\Alice',
        env: {}
      })
    ).toBe('C:\\Users\\Alice\\AppData\\Local\\Neemo');

    expect(
      resolveNeemoLocalDataDir({
        platform: 'win32',
        homeDir: 'C:\\Users\\Alice',
        env: {}
      })
    ).toBe('C:\\Users\\Alice\\AppData\\Local\\Neemo');

    expect(
      resolveNeemoLocalDataDir({
        platform: 'linux',
        homeDir: '/home/alice',
        env: {}
      })
    ).toBe('/home/alice/.neemo');

    expect(
      resolveNeemoLocalDataDir({
        platform: 'win32',
        env: { NEEMO_STATE_DIR: 'D:\\Scratch\\NeemoState' }
      })
    ).toBe('D:\\Scratch\\NeemoState');

    expect(
      resolveStableBridgeScriptPath({
        platform: 'win32',
        localAppData: 'C:\\Users\\Alice\\AppData\\Local',
        env: {}
      })
    ).toBe('C:\\Users\\Alice\\AppData\\Local\\Neemo\\bin\\neemo-mcp-bridge.mjs');

    expect(
      resolveStableBridgeScriptPath({
        platform: 'darwin',
        homeDir: '/Users/alice',
        env: {}
      })
    ).toBe('/Users/alice/.neemo/bin/neemo-mcp-bridge.mjs');

    expect(
      resolveRuntimeDiscoveryFilePath({
        platform: 'win32',
        localAppData: 'C:\\Users\\Alice\\AppData\\Local',
        env: {}
      })
    ).toBe('C:\\Users\\Alice\\AppData\\Local\\Neemo\\mcp-runtime.json');

    expect(
      resolveRuntimeDiscoveryFilePath({
        env: { NEEMO_MCP_RUNTIME_FILE: 'D:\\Scratch\\custom-runtime.json' }
      })
    ).toBe('D:\\Scratch\\custom-runtime.json');
  });

  it('skips real user-dir writes under VITEST without overrides and syncs bridge/runtime only when needed in scratch dirs', () => {
    const tmp = makeTempDir('neemo-runtime-state-');
    const sourceBridge = path.join(tmp, 'source-bridge.mjs');
    fs.writeFileSync(sourceBridge, '// bridge v1\nexport const ver = 1;\n', 'utf8');

    // Safety guard: under VITEST without explicit overrides, never writes to real %LOCALAPPDATA%
    const skipped = syncStableBridgeAndRuntime({
      sourceBridgePath: sourceBridge,
      url: 'http://127.0.0.1:3848/mcp',
      port: 3848
    });
    expect(skipped.skipped).toBe(true);
    expect(skipped.bridgeCopied).toBe(false);
    expect(skipped.runtimeWritten).toBe(false);

    // Explicit scratch dir writes bridge + mcp-runtime.json
    const stateDir = path.join(tmp, 'state');
    const first = syncStableBridgeAndRuntime({
      sourceBridgePath: sourceBridge,
      stateDir,
      url: 'http://127.0.0.1:3848/mcp',
      port: 3848,
      bearerToken: 'tok-1',
      exePath: path.join(tmp, 'Neemo.exe'),
      pid: 4242
    });
    expect(first.skipped).toBe(false);
    expect(first.bridgeCopied).toBe(true);
    expect(first.runtimeWritten).toBe(true);
    expect(fs.existsSync(first.bridgePath)).toBe(true);
    expect(fs.existsSync(first.runtimeFilePath)).toBe(true);

    const parsed = readRuntimeDiscoveryFile({ runtimeFilePath: first.runtimeFilePath });
    expect(parsed).toMatchObject({
      url: 'http://127.0.0.1:3848/mcp',
      port: 3848,
      bearerToken: 'tok-1',
      exePath: path.join(tmp, 'Neemo.exe'),
      bridgePath: first.bridgePath,
      pid: 4242
    });

    // Second call with identical source bridge skips re-copying the bridge script
    const second = syncStableBridgeAndRuntime({
      sourceBridgePath: sourceBridge,
      stateDir,
      url: 'http://127.0.0.1:3999/mcp',
      port: 3999,
      bearerToken: 'tok-2'
    });
    expect(second.bridgeCopied).toBe(false);
    expect(second.runtimeWritten).toBe(true);
    expect(readRuntimeDiscoveryFile({ runtimeFilePath: second.runtimeFilePath })?.port).toBe(3999);

    // When source bridge content changes, bridgeCopied becomes true again
    fs.writeFileSync(sourceBridge, '// bridge v2\nexport const ver = 2;\n', 'utf8');
    const third = syncStableBridgeAndRuntime({
      sourceBridgePath: sourceBridge,
      stateDir,
      url: 'http://127.0.0.1:3999/mcp',
      port: 3999
    });
    expect(third.bridgeCopied).toBe(true);
    expect(fs.readFileSync(third.bridgePath, 'utf8')).toContain('ver = 2');
  });
});

describe('bin/neemo-mcp-bridge.mjs discovery, auto-launch, stdio forwarding & CLI actions', () => {
  it('resolves runtime discovery fallback and respects CLI and env overrides', () => {
    const tmp = makeTempDir('neemo-bridge-cfg-');
    const runtimeFile = path.join(tmp, 'mcp-runtime.json');
    const fakeExe = path.join(tmp, 'Neemo.exe');
    fs.writeFileSync(fakeExe, 'fake-exe', 'utf8');
    fs.writeFileSync(
      runtimeFile,
      JSON.stringify({
        url: 'http://127.0.0.1:4111/mcp',
        port: 4111,
        bearerToken: 'runtime-tok',
        exePath: fakeExe
      }),
      'utf8'
    );

    const fromRuntime = bridgeMod.resolveBridgeRuntimeConfig({
      argv: ['--runtime-file', runtimeFile],
      env: {}
    });
    expect(fromRuntime.url).toBe('http://127.0.0.1:4111/mcp');
    expect(fromRuntime.token).toBe('runtime-tok');
    expect(fromRuntime.exePath).toBe(fakeExe);
    expect(fromRuntime.exeExists).toBe(true);
    expect(fromRuntime.urlSource).toBe('runtime');
    expect(fromRuntime.tokenSource).toBe('runtime');
    expect(fromRuntime.exeSource).toBe('runtime');

    const envOverride = bridgeMod.resolveBridgeRuntimeConfig({
      argv: ['--runtime-file', runtimeFile],
      env: {
        NEEMO_MCP_URL: 'http://127.0.0.1:4222/mcp',
        NEEMO_MCP_TOKEN: 'env-tok',
        NEEMO_MCP_CLIENT: 'Env Client'
      }
    });
    expect(envOverride.url).toBe('http://127.0.0.1:4222/mcp');
    expect(envOverride.token).toBe('env-tok');
    expect(envOverride.clientName).toBe('Env Client');
    expect(envOverride.urlForced).toBe(true);
    expect(envOverride.tokenForced).toBe(true);

    const cliOverride = bridgeMod.resolveBridgeRuntimeConfig({
      argv: ['--runtime-file', runtimeFile, '--url', 'http://127.0.0.1:4333/mcp', '--token', 'cli-tok', '--client', 'Grok Build'],
      env: {
        NEEMO_MCP_URL: 'http://127.0.0.1:4222/mcp',
        NEEMO_MCP_TOKEN: 'env-tok'
      }
    });
    expect(cliOverride.url).toBe('http://127.0.0.1:4333/mcp');
    expect(cliOverride.token).toBe('cli-tok');
    expect(cliOverride.clientName).toBe('Grok Build');
    expect(cliOverride.urlSource).toBe('explicit');
    expect(cliOverride.tokenSource).toBe('explicit');
  });

  it('auto-launches Neemo when closed, polls until ready, fast-fails on 401, and refreshes live port/token from mcp-runtime.json', async () => {
    const tmp = makeTempDir('neemo-bridge-ready-');
    const fakeExe = path.join(tmp, 'Neemo.exe');
    const runtimeFile = path.join(tmp, 'mcp-runtime.json');
    fs.writeFileSync(fakeExe, 'fake', 'utf8');
    fs.writeFileSync(
      runtimeFile,
      JSON.stringify({ url: 'http://127.0.0.1:4501/mcp', port: 4501, bearerToken: 'old-tok', exePath: fakeExe }),
      'utf8'
    );

    // 1. Auto-launch when closed -> polls until endpoint becomes ready
    let probeAttempts = 0;
    let launchedPath: string | null = null;
    const readyRes = await bridgeMod.ensureNeemoMcpReady({
      argv: ['--runtime-file', runtimeFile],
      env: {},
      pollIntervalMs: 1,
      startupTimeoutMs: 500,
      sleep: async () => {},
      stderr: createCaptureStream(),
      isNeemoRunning: async () => false,
      launchNeemo: async (exe: string) => {
        launchedPath = exe;
      },
      probeEndpoint: async () => {
        probeAttempts += 1;
        if (probeAttempts < 3) {
          return { ok: false, status: 'unreachable', error: 'ECONNREFUSED' };
        }
        return { ok: true, status: 'ready', protocolVersion: '2026-07-28', serverInfo: { name: 'neemo-mcp', version: '1.0.0' } };
      }
    });
    expect(readyRes.ok).toBe(true);
    expect(readyRes.autoStarted).toBe(true);
    expect(launchedPath).toBe(fakeExe);
    expect(probeAttempts).toBe(3);

    // 2. Fast-fail on 401 with actionable message mentioning Settings -> AI Tools & MCP Server
    let launchCalledOn401 = false;
    await expect(
      bridgeMod.ensureNeemoMcpReady({
        argv: ['--runtime-file', runtimeFile],
        env: {},
        isNeemoRunning: async () => true,
        launchNeemo: async () => {
          launchCalledOn401 = true;
        },
        probeEndpoint: async () => ({
          ok: false,
          status: 'unauthorized',
          httpStatus: 401,
          error: 'Neemo MCP HTTP server returned 401 Unauthorized. Check Neemo Settings -> AI Tools & MCP Server.'
        })
      })
    ).rejects.toMatchObject({
      code: 'NEEMO_MCP_UNAUTHORIZED',
      message: expect.stringContaining('Neemo Settings -> AI Tools & MCP Server')
    });
    expect(launchCalledOn401).toBe(false);

    // 3. Refreshes live port/token from updated mcp-runtime.json when initial probe gets 401/unreachable
    let rotatedOnce = false;
    const refreshed = await bridgeMod.ensureNeemoMcpReady({
      argv: ['--url', 'http://127.0.0.1:4501/mcp', '--token', 'stale-tok', '--auto-discover', '--runtime-file', runtimeFile],
      env: {},
      isNeemoRunning: async () => true,
      probeEndpoint: async (cfg: { url: string; token?: string }) => {
        if (cfg.token === 'stale-tok' && !rotatedOnce) {
          rotatedOnce = true;
          fs.writeFileSync(
            runtimeFile,
            JSON.stringify({ url: 'http://127.0.0.1:4602/mcp', port: 4602, bearerToken: 'fresh-tok', exePath: fakeExe }),
            'utf8'
          );
          return { ok: false, status: 'unauthorized', httpStatus: 401 };
        }
        if (cfg.url === 'http://127.0.0.1:4602/mcp' && cfg.token === 'fresh-tok') {
          return { ok: true, status: 'ready', protocolVersion: '2026-07-28' };
        }
        return { ok: false, status: 'unreachable' };
      }
    });
    expect(refreshed.ok).toBe(true);
    expect(refreshed.url).toBe('http://127.0.0.1:4602/mcp');
    expect(refreshed.bearerToken).toBe('fresh-tok');
    expect(refreshed.autoStarted).toBe(false);
  });

  it('forwards stdio JSON-RPC with strict zero non-JSON stdout and executes --status, --list-tools, and --call against live server', async () => {
    const tmp = makeTempDir('neemo-bridge-live-');
    const runtimeFile = path.join(tmp, 'mcp-runtime.json');
    const { registry } = createStubRegistry();
    const handler = new McpProtocolHandler(registry);
    const server = new McpStreamableHttpServer(handler, { port: 0, bearerToken: 'bridge-secret' });
    const bound = await server.start();

    fs.writeFileSync(
      runtimeFile,
      JSON.stringify({ url: bound.url, port: bound.port, bearerToken: 'bridge-secret' }),
      'utf8'
    );

    try {
      // 1. Stdio bridge forwarding + strict zero non-JSON stdout (even on 401 / diagnostics)
      const stdin = new PassThrough();
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();
      const bridge = new bridgeMod.NeemoMcpStdioBridge({
        targetUrl: bound.url,
        bearerToken: 'bridge-secret',
        clientName: 'Vitest Bridge',
        input: stdin,
        output: stdout,
        stderr,
        autoDiscover: true,
        runtimeFilePath: runtimeFile
      });
      bridge.start();
      stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', clientInfo: { name: 'Vitest' } }
        })}\n`
      );
      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_projects', arguments: {} } })}\n`);

      // Wait for all three replies instead of a fixed sleep: slow CI runners take longer than 200 ms.
      await vi.waitFor(() => expect(stdout.text()).toContain('"id":3'), { timeout: 5000 });
      bridge.stop();

      const outLines = stdout
        .text()
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean);
      expect(outLines.length).toBeGreaterThanOrEqual(3);
      for (const line of outLines) {
        const parsedLine = JSON.parse(line) as { jsonrpc: string };
        expect(parsedLine.jsonrpc).toBe('2.0');
      }
      expect(outLines.some(l => l.includes('"id":3') && l.includes('alpha-web'))).toBe(true);

      // Verify 401 diagnostics write ONLY to stderr, never polluting stdout with non-JSON text
      const badStdout = createCaptureStream();
      const badStderr = createCaptureStream();
      const badBridge = new bridgeMod.NeemoMcpStdioBridge({
        targetUrl: bound.url,
        bearerToken: 'wrong-token',
        input: new PassThrough(),
        output: badStdout,
        stderr: badStderr,
        autoDiscover: false
      });
      await badBridge.forwardLine(JSON.stringify({ jsonrpc: '2.0', id: 44, method: 'ping' }));
      const badOutLines = badStdout.text().split(/\r?\n/).filter(Boolean);
      expect(badOutLines).toHaveLength(1);
      const errJson = JSON.parse(badOutLines[0]!) as { id: number; error: { message: string } };
      expect(errJson.id).toBe(44);
      expect(errJson.error.message).toContain('401 Unauthorized');
      expect(badStderr.text()).toContain('401 Unauthorized');

      // 2. CLI --status
      const statusStdout = createCaptureStream();
      const statusStderr = createCaptureStream();
      const statusRes = await bridgeMod.runCliAction({
        argv: ['--status', '--runtime-file', runtimeFile],
        env: {},
        stdout: statusStdout,
        stderr: statusStderr
      });
      expect(statusRes.exitCode).toBe(0);
      const statusPayload = JSON.parse(statusStdout.text()) as { ok: boolean; running: boolean; toolCount: number; port: number };
      expect(statusPayload.ok).toBe(true);
      expect(statusPayload.running).toBe(true);
      expect(statusPayload.port).toBe(bound.port);
      expect(statusPayload.toolCount).toBeGreaterThanOrEqual(40);

      // 3. CLI --list-tools
      const listStdout = createCaptureStream();
      const listRes = await bridgeMod.runCliAction({
        argv: ['--list-tools', '--runtime-file', runtimeFile],
        env: {},
        stdout: listStdout,
        stderr: createCaptureStream()
      });
      expect(listRes.exitCode).toBe(0);
      const listPayload = JSON.parse(listStdout.text()) as { count: number; tools: Array<{ name: string }> };
      expect(listPayload.count).toBe(statusPayload.toolCount);
      expect(listPayload.tools.map(t => t.name)).toEqual(
        expect.arrayContaining(['ensure_project', 'scan_projects', 'stop_all_projects', 'webview_click', 'webview_type', 'webview_wait_for'])
      );

      // 4. CLI --call (success and failure exit codes)
      const callStdout = createCaptureStream();
      const callRes = await bridgeMod.runCliAction({
        argv: ['--call', 'list_projects', '--args', '{}', '--runtime-file', runtimeFile],
        env: {},
        stdout: callStdout,
        stderr: createCaptureStream()
      });
      expect(callRes.exitCode).toBe(0);
      expect(JSON.parse(callStdout.text())).toMatchObject({ count: 2 });

      const badCallStderr = createCaptureStream();
      const badCallRes = await bridgeMod.runCliAction({
        argv: ['--call', 'nonexistent_tool', '--runtime-file', runtimeFile],
        env: {},
        stdout: createCaptureStream(),
        stderr: badCallStderr
      });
      expect(badCallRes.exitCode).toBe(1);
      expect(badCallStderr.text()).toContain('Unknown tool');
    } finally {
      await server.stop();
    }
  });
});

describe('global-instructions.ts & ide-config-generator.ts across all 5 AI clients', () => {
  it('installs and inspects all 5 clients in isolated temp dirs, honors CLAUDE_CONFIG_DIR, preserves GROK.md & TOML siblings, and isolates errors', () => {
    const tmpHome = makeTempDir('neemo-home-');
    const tmpLocal = makeTempDir('neemo-localappdata-');
    const tmpRoaming = makeTempDir('neemo-appdata-');
    const tmpClaudeDir = path.join(tmpHome, 'custom-claude-config');
    const bridgePath = path.join(tmpLocal, 'Neemo', 'bin', 'neemo-mcp-bridge.mjs');
    fs.mkdirSync(path.dirname(bridgePath), { recursive: true });
    fs.writeFileSync(bridgePath, '// bridge\n', 'utf8');

    const isolatedEnv = {
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      LOCALAPPDATA: tmpLocal,
      APPDATA: tmpRoaming,
      CLAUDE_CONFIG_DIR: tmpClaudeDir
    };

    const opts = {
      platform: 'win32' as const,
      homeDir: tmpHome,
      userProfile: tmpHome,
      env: isolatedEnv,
      httpUrl: 'http://127.0.0.1:3848/mcp',
      bridgeScriptPath: bridgePath
    };

    // CLAUDE_CONFIG_DIR routing
    expect(resolveClaudeConfigDir(opts)).toBe(path.win32.join(tmpClaudeDir));
    expect(resolveClientGlobalMcpPath('claude-code', opts)).toBe(path.win32.join(tmpClaudeDir, '.claude.json'));
    expect(resolveClientInstructionsPaths('claude-code', opts)).toEqual([
      path.win32.join(tmpClaudeDir, 'skills', 'neemo', 'SKILL.md'),
      path.win32.join(tmpClaudeDir, 'rules', 'neemo.md')
    ]);
    expect(getClientInstructionsDisplayPath('grok-build')).toBe('~/.grok/GROK.md');

    // Before install, all 5 report missing
    const initialInspect = inspectAllGlobalClients(opts);
    expect(initialInspect.map(s => s.clientId)).toEqual([...SUPPORTED_IDE_CLIENTS]);
    for (const st of initialInspect) {
      expect(st.mcpStatus).toBe('missing');
      expect(st.instructionsStatus).toBe('missing');
    }

    // Install all 5 clients
    const installedAll = installAllGlobalClients({ ...opts, transport: 'stdio', mode: 'sync' });
    expect(installedAll.success).toBe(true);
    expect(installedAll.installedCount).toBe(5);
    expect(installedAll.errorCount).toBe(0);

    for (const st of installedAll.clientsStatus) {
      expect(st.detected).toBe(true);
      expect(st.mcpStatus).toBe('configured');
      expect(st.instructionsStatus).toBe('installed');
      expect(fs.existsSync(st.mcpConfigPath)).toBe(true);
      expect(fs.existsSync(st.instructionsPath)).toBe(true);
    }

    // Claude Code files were placed inside CLAUDE_CONFIG_DIR, NOT ~/.claude.json
    expect(fs.existsSync(path.join(tmpClaudeDir, '.claude.json'))).toBe(true);
    expect(fs.existsSync(path.join(tmpClaudeDir, 'skills', 'neemo', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(tmpClaudeDir, 'rules', 'neemo.md'))).toBe(true);
    expect(fs.existsSync(path.join(tmpHome, '.claude.json'))).toBe(false);

    // Idempotent re-run reports already_present with zero changes
    const secondAll = installAllGlobalClients({ ...opts, transport: 'stdio', mode: 'sync' });
    expect(secondAll.success).toBe(true);
    expect(secondAll.alreadyPresentCount).toBe(5);
    expect(secondAll.results.every(r => r.changed === false)).toBe(true);

    // Error isolation: corrupt Cursor JSON config without affecting the other 4 clients
    const cursorMcpPath = resolveClientGlobalMcpPath('cursor', opts);
    fs.writeFileSync(cursorMcpPath, '{ broken json', 'utf8');

    const isolatedRun = installAllGlobalClients({ ...opts, transport: 'stdio', mode: 'sync' });
    expect(isolatedRun.success).toBe(false);
    expect(isolatedRun.errorCount).toBe(1);
    const cursorRes = isolatedRun.results.find(r => r.clientId === 'cursor')!;
    expect(cursorRes.success).toBe(false);
    expect(cursorRes.status).toBe('error');
    expect(fs.readFileSync(cursorMcpPath, 'utf8')).toBe('{ broken json');
    for (const other of isolatedRun.results.filter(r => r.clientId !== 'cursor')) {
      expect(other.success).toBe(true);
    }
  });

  it('preserves comments, [permission], and sibling [mcp_servers.*] in Grok config.toml and user text in GROK.md', () => {
    const tmpHome = makeTempDir('neemo-grok-');
    const bridgePath = path.join(tmpHome, 'Neemo', 'bin', 'neemo-mcp-bridge.mjs');
    const grokDir = path.join(tmpHome, '.grok');
    fs.mkdirSync(grokDir, { recursive: true });

    const grokTomlPath = path.join(grokDir, 'config.toml');
    const initialToml = [
      '# User Grok Build config',
      'model = "grok-code-fast"',
      '',
      '[permission]',
      'auto_approve = ["read_file"]',
      '',
      '[mcp_servers.other_tool]',
      'command = "npx"',
      'args = ["-y", "other-mcp"]',
      ''
    ].join('\n');
    fs.writeFileSync(grokTomlPath, initialToml, 'utf8');

    // Pure TOML updater check
    const section = formatGrokTomlServerSection('neemo', {
      command: 'node',
      args: [bridgePath, '--client', 'Grok Build']
    });
    const mergedToml = upsertGrokTomlServerSection(initialToml, 'neemo', section);
    expect(mergedToml.ok).toBe(true);
    expect(mergedToml.content).toContain('# User Grok Build config');
    expect(mergedToml.content).toContain('[permission]\nauto_approve = ["read_file"]');
    expect(mergedToml.content).toContain('[mcp_servers.other_tool]');
    expect(mergedToml.content).toContain('[mcp_servers.neemo]');

    // Pre-seed GROK.md with custom user content above and below the managed block
    const grokMdPath = path.join(grokDir, 'GROK.md');
    fs.writeFileSync(
      grokMdPath,
      ['# Personal Grok Notes', '', 'Always keep PRs small.', '', '<!-- neemo:start -->', 'outdated neemo text', '<!-- neemo:end -->', '', '## Footer Note', 'Keep this footer.'].join('\n'),
      'utf8'
    );

    const opts = {
      platform: 'win32' as const,
      homeDir: tmpHome,
      userProfile: tmpHome,
      env: { HOME: tmpHome, USERPROFILE: tmpHome },
      httpUrl: 'http://127.0.0.1:3848/mcp',
      bridgeScriptPath: bridgePath
    };

    // 1. Install / sync Grok Build
    const firstInstall = installClientGlobalConfig('grok-build', opts);
    expect(firstInstall.success).toBe(true);
    expect(firstInstall.status).toBe('installed');
    expect(firstInstall.mcpStatus).toBe('configured');
    expect(firstInstall.instructionsStatus).toBe('installed');

    const tomlAfterFirst = fs.readFileSync(grokTomlPath, 'utf8');
    expect(tomlAfterFirst).toContain('# User Grok Build config');
    expect(tomlAfterFirst).toContain('[permission]');
    expect(tomlAfterFirst).toContain('[mcp_servers.other_tool]');
    expect(tomlAfterFirst).toContain('[mcp_servers.neemo]');

    const grokMdAfter = fs.readFileSync(grokMdPath, 'utf8');
    expect(grokMdAfter).toContain('# Personal Grok Notes');
    expect(grokMdAfter).toContain('Always keep PRs small.');
    expect(grokMdAfter).toContain(NEEMO_GLOBAL_INSTRUCTIONS_MARKER);
    expect(grokMdAfter).toContain('## Footer Note');
    expect(grokMdAfter).toContain('Keep this footer.');
    expect(grokMdAfter).not.toContain('outdated neemo text');

    // 2. Idempotent check
    const secondInstall = installClientGlobalConfig('grok-build', opts);
    expect(secondInstall.success).toBe(true);
    expect(secondInstall.status).toBe('already_present');
    expect(secondInstall.changed).toBe(false);

    // 3. Stale TOML repair (e.g. old local bridge path)
    const staleToml = tomlAfterFirst.replace(bridgePath.replace(/\\/g, '\\\\'), 'D:\\\\stale\\\\neemo-mcp.mjs');
    fs.writeFileSync(grokTomlPath, staleToml, 'utf8');

    const inspectedStale = inspectAllGlobalClients(opts).find(c => c.clientId === 'grok-build')!;
    expect(inspectedStale.mcpStatus).toBe('stale');

    const repaired = installClientGlobalConfig('grok-build', { ...opts, mode: 'sync' });
    expect(repaired.success).toBe(true);
    expect(repaired.status).toBe('updated');
    expect(repaired.mcpChanged).toBe(true);
    expect(repaired.mcpStatus).toBe('configured');

    const tomlAfterRepair = fs.readFileSync(grokTomlPath, 'utf8');
    expect(tomlAfterRepair).toContain('# User Grok Build config');
    expect(tomlAfterRepair).toContain('[permission]');
    expect(tomlAfterRepair).toContain('[mcp_servers.other_tool]');
    expect(tomlAfterRepair).not.toContain('D:\\\\stale\\\\neemo-mcp.mjs');

    // Pure GROK.md helper check when no block existed before
    const appendedDoc = mergeGrokInstructionsDocument('# Existing Header\n');
    expect(appendedDoc.startsWith('# Existing Header\n\n')).toBe(true);
    expect(appendedDoc).toContain(buildGrokInstructionsBlock());

    expect(inspectClientGlobalInstructions('grok-build', opts).status).toBe('installed');
    const instrReinstall = installClientGlobalInstructions('grok-build', opts);
    expect(instrReinstall.changed).toBe(false);
  });
});

describe('mcp-protocol-handler.ts, webview-inspector.ts, tool-registry.ts & workspace lifecycle', () => {
  it('includes zero-setup global instructions and ensure_project workflow in server/discover and initialize', async () => {
    const { registry } = createStubRegistry();
    const handler = new McpProtocolHandler(registry);

    const discover = await handler.handleMessage({ jsonrpc: '2.0', id: 1, method: 'server/discover' });
    const discoverInstructions = String((discover.response?.result as { instructions?: string }).instructions ?? '');
    expect(discoverInstructions).toContain('already globally connected');
    expect(discoverInstructions).toContain('NEVER create an MCP server, .mcp.json');
    expect(discoverInstructions).toContain('ensure_project');
    expect(discoverInstructions).toContain('webview_click');

    const init = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'Claude Code' } }
    });
    const initInstructions = String((init.response?.result as { instructions?: string }).instructions ?? '');
    expect(initInstructions).toBe(discoverInstructions);
  });

  it('registers newly discovered projects via McpService.ensureProject, matches existing/sub/enclosing paths, and scans workspaces', async () => {
    const storageDir = makeTempDir('neemo-storage-');
    const workspaceRoot = makeTempDir('neemo-workspace-');
    const appADir = path.join(workspaceRoot, 'app-a');
    const nestedSubDir = path.join(appADir, 'src', 'components');
    const appBDir = path.join(workspaceRoot, 'app-b');

    fs.mkdirSync(nestedSubDir, { recursive: true });
    fs.writeFileSync(
      path.join(appADir, 'package.json'),
      JSON.stringify({ name: 'app-a', scripts: { dev: 'vite' }, devDependencies: { vite: '^5.0.0' } }),
      'utf8'
    );

    StorageService.initialize(storageDir);
    StorageService.updateSettings({ activeRootDirectory: workspaceRoot, rootDirectories: [workspaceRoot] });
    StorageService.setProjects([]);

    const syncSpy = vi.spyOn(ProcessManager, 'syncLiveProcesses').mockImplementation(async projects => projects);
    const updatedBatches: ProjectMetadata[][] = [];
    const unsubscribe = McpService.onProjectsUpdated(list => updatedBatches.push(list));

    try {
      // 1. Brand-new folder -> discovered, registered, and persisted
      const firstEnsure = await McpService.ensureProject(appADir);
      expect(firstEnsure['created']).toBe(1);
      expect(firstEnsure['count']).toBe(1);
      const appA = (firstEnsure['projects'] as ProjectMetadata[])[0]!;
      expect(appA.name).toBe('app-a');
      expect(StorageService.getProjects().map(p => p.name)).toEqual(['app-a']);
      expect(updatedBatches.length).toBeGreaterThanOrEqual(1);

      // 2. Exact path match -> returns existing project without re-creating
      const repeatEnsure = await McpService.ensureProject(appADir);
      expect(repeatEnsure['created']).toBe(0);
      expect(repeatEnsure['count']).toBe(1);
      expect((repeatEnsure['projects'] as ProjectMetadata[])[0]!.id).toBe(appA.id);

      // 3. Sub-folder inside enclosing project -> resolves enclosing project
      const subEnsure = await McpService.ensureProject(nestedSubDir);
      expect(subEnsure['created']).toBe(0);
      expect(subEnsure['count']).toBe(1);
      expect((subEnsure['projects'] as ProjectMetadata[])[0]!.id).toBe(appA.id);

      // 4. Newly created sibling project -> added without dropping app-a
      fs.mkdirSync(appBDir, { recursive: true });
      fs.writeFileSync(
        path.join(appBDir, 'package.json'),
        JSON.stringify({ name: 'app-b', scripts: { start: 'node server.js' } }),
        'utf8'
      );
      const secondEnsure = await McpService.ensureProject(appBDir);
      expect(secondEnsure['created']).toBe(1);
      expect(secondEnsure['count']).toBe(1);
      expect(StorageService.getProjects().map(p => p.name).sort()).toEqual(['app-a', 'app-b']);

      // 5. Enclosing parent directory -> returns both child projects
      const parentEnsure = await McpService.ensureProject(workspaceRoot);
      expect(parentEnsure['created']).toBe(0);
      expect(parentEnsure['count']).toBe(2);

      // 6. scanProjects -> discovers both projects under workspaceRoot
      const scanRes = await McpService.scanProjects(workspaceRoot);
      expect(scanRes['count']).toBe(2);
      expect((scanRes['projects'] as ProjectMetadata[]).map(p => p.name).sort()).toEqual(['app-a', 'app-b']);
    } finally {
      unsubscribe();
      syncSpy.mockRestore();
    }
  });

  it('supports ensure_project, scan_projects, stop_all_projects, close_project_browser, reload_project_browser, and start_project onConflict via MCP', async () => {
    const startCalls: Array<{ id: string; port?: number; onConflict?: string }> = [];
    const stoppedProjects: string[] = [];
    const stoppedForwards: string[] = [];
    const closedBrowsers: string[] = [];
    const reloadedBrowsers: Array<{ id: string; hard: boolean }> = [];

    const { registry, safetyPolicy } = createStubRegistry({
      workspace: {
        ensureProject: async (p, rescan) => ({
          count: 1,
          created: rescan ? 0 : 1,
          projects: [{ id: 'p-new', name: path.basename(p), path: p, status: 'stopped' }]
        }),
        scanProjects: async rootPath => ({
          count: 2,
          rootPath: rootPath ?? 'D:/scratch',
          projects: [{ id: 'p-alpha' }, { id: 'p-beta' }]
        }),
        startProject: async (id, port, opts) => {
          startCalls.push({ id, port, onConflict: opts?.onConflict });
          if (opts?.onConflict === 'use_suggested') return { success: true, port: 4201, pid: 3333 };
          if (opts?.onConflict === 'kill_existing') return { success: true, port: port ?? 4200, pid: 4444 };
          return {
            success: false,
            conflict: {
              hasConflict: true,
              port: port ?? 4200,
              processName: 'node.exe',
              projectId: id,
              projectName: 'alpha-web',
              suggestedPort: 4201
            },
            error: 'Port 4200 is in use'
          };
        },
        listPortForwards: async () => [{ projectId: 'p-alpha', mode: 'lan', isActive: true }],
        stopPortForward: async id => {
          stoppedForwards.push(id);
          return true;
        },
        stopProject: async id => {
          stoppedProjects.push(id);
          return { success: true };
        },
        closeBrowser: async id => {
          closedBrowsers.push(id);
          return { projectId: id, closed: true, wasOpen: true };
        },
        reloadBrowser: async (id, hard = false) => {
          reloadedBrowsers.push({ id, hard });
          return { projectId: id, reloaded: true, hard };
        }
      }
    });

    const handler = new McpProtocolHandler(registry);

    const ensureRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'ensure_project', arguments: { path: 'D:/scratch/new-app' } }
    });
    expect((ensureRes.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({
      count: 1,
      created: 1
    });

    const scanRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'scan_projects', arguments: { rootPath: 'D:/scratch' } }
    });
    expect((scanRes.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({
      count: 2
    });

    // start_project onConflict: fail | use_suggested | kill_existing
    const failRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'start_project', arguments: { projectId: 'p-alpha', onConflict: 'fail' } }
    });
    expect((failRes.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({
      success: false
    });

    const suggestRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'start_project', arguments: { projectId: 'p-alpha', onConflict: 'use_suggested' } }
    });
    expect((suggestRes.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({
      success: true,
      port: 4201
    });

    const killRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'start_project', arguments: { projectId: 'p-alpha', port: 4200, onConflict: 'kill_existing' } }
    });
    expect((killRes.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({
      success: true,
      port: 4200
    });
    expect(startCalls.map(c => c.onConflict)).toEqual([undefined, 'use_suggested', 'kill_existing']);

    // close_project_browser & reload_project_browser
    const reloadRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: { name: 'reload_project_browser', arguments: { projectId: 'p-alpha', hard: true } }
    });
    expect((reloadRes.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({
      reloaded: true,
      hard: true
    });
    expect(reloadedBrowsers).toEqual([{ id: 'p-alpha', hard: true }]);

    const closeRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 16,
      method: 'tools/call',
      params: { name: 'close_project_browser', arguments: { projectId: 'p-alpha' } }
    });
    expect((closeRes.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({
      closed: true,
      wasOpen: true
    });
    expect(closedBrowsers).toEqual(['p-alpha']);

    // stop_all_projects (exercises fallback stopping active forwards & running projects)
    const stopAllRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 17,
      method: 'tools/call',
      params: { name: 'stop_all_projects', arguments: {} }
    });
    expect((stopAllRes.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({
      success: true,
      count: 2,
      stoppedProjectIds: ['p-alpha', 'p-beta'],
      stoppedForwardProjectIds: ['p-alpha']
    });
    expect(stoppedProjects).toEqual(['p-alpha', 'p-beta']);
    expect(stoppedForwards).toEqual(['p-alpha']);

    // Kill switch pause blocks mutating lifecycle tools
    safetyPolicy.setPaused(true);
    const pausedRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 18,
      method: 'tools/call',
      params: { name: 'stop_all_projects', arguments: {} }
    });
    expect((pausedRes.response?.result as { isError?: boolean }).isError).toBe(true);
    expect(JSON.stringify(pausedRes.response?.result)).toContain('AGENT_PAUSED');
  });

  it('resolves startProjectById onConflict modes (fail, use_suggested, kill_existing) without real netstat/taskkill', async () => {
    const storageDir = makeTempDir('neemo-conflict-storage-');
    const projDir = makeTempDir('neemo-conflict-proj-');
    StorageService.initialize(storageDir);

    const blocker = net.createServer();
    await new Promise<void>(resolve => blocker.listen(0, '127.0.0.1', () => resolve()));
    const busyPort = (blocker.address() as net.AddressInfo).port;
    const freeProbe = net.createServer();
    await new Promise<void>(resolve => freeProbe.listen(0, '127.0.0.1', () => resolve()));
    const freePort = (freeProbe.address() as net.AddressInfo).port;
    await new Promise<void>(resolve => freeProbe.close(() => resolve()));

    StorageService.setProjects([
      {
        id: 'proj-conflict',
        name: 'conflict-app',
        path: projDir,
        framework: 'vite',
        technology: 'Vite',
        runtime: 'node',
        packageManager: 'npm',
        availableScripts: { dev: 'vite' },
        defaultScript: 'dev',
        configuredPort: busyPort,
        preferredPort: busyPort,
        allocatedPort: null,
        fallbackPorts: [freePort],
        status: 'stopped',
        pid: null,
        lastStarted: null,
        lastUsed: null,
        uptimeSeconds: 0
      }
    ]);

    const findProcSpy = vi.spyOn(PortManager, 'findProcessOnPort').mockResolvedValue({ pid: 99999, processName: 'fake-server.exe' });
    const suggestSpy = vi.spyOn(PortManager, 'suggestFreePort').mockResolvedValue(freePort);
    const killSpy = vi.spyOn(PortManager, 'killProcessOnPort').mockImplementation(async () => {
      await new Promise<void>(resolve => blocker.close(() => resolve()));
      return { success: true };
    });
    const startSpy = vi.spyOn(ProcessManager, 'startProject').mockImplementation(async (_proj, port) => ({
      success: true,
      port,
      pid: 7777
    }));

    try {
      const failRes = await startProjectById('proj-conflict', { onConflict: 'fail' });
      expect(failRes.success).toBe(false);
      expect(failRes.conflict?.port).toBe(busyPort);
      expect(failRes.conflict?.suggestedPort).toBe(freePort);
      expect(startSpy).not.toHaveBeenCalled();

      const useSuggestedRes = await startProjectById('proj-conflict', { onConflict: 'use_suggested' });
      expect(useSuggestedRes.success).toBe(true);
      expect(useSuggestedRes.port).toBe(freePort);
      expect(startSpy).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'proj-conflict' }), freePort);

      const killExistingRes = await startProjectById('proj-conflict', { onConflict: 'kill_existing' });
      expect(killSpy).toHaveBeenCalledWith(busyPort);
      expect(killExistingRes.success).toBe(true);
      expect(killExistingRes.port).toBe(busyPort);
      expect(startSpy).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'proj-conflict' }), busyPort);
    } finally {
      findProcSpy.mockRestore();
      suggestSpy.mockRestore();
      killSpy.mockRestore();
      startSpy.mockRestore();
      if (blocker.listening) {
        await new Promise<void>(resolve => blocker.close(() => resolve()));
      }
    }
  });

  it('implements WebViewInspectorService click, type, and waitFor and enforces safety policy mutations vs read-only allowance', async () => {
    // 1. WebViewInspectorService DOM interaction unit behavior
    let waitAttempts = 0;
    const cdpLog: Array<{ method: string; userGesture?: boolean; expression?: string }> = [];
    const desktopTarget: DesktopBrowserTarget = {
      projectId: 'proj-dom',
      sendCommand: (async (method, params) => {
        cdpLog.push({
          method,
          userGesture: params?.userGesture as boolean | undefined,
          expression: typeof params?.expression === 'string' ? params.expression : undefined
        });
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression ?? '');
          if (expr.includes('document.activeElement') || expr.includes('window.getComputedStyle')) {
            waitAttempts += 1;
            if (waitAttempts < 2) {
              return { result: { type: 'object', value: { found: false, visible: false } } };
            }
            return {
              result: {
                type: 'object',
                value: {
                  found: true,
                  visible: true,
                  element: { tag: 'div', id: 'toast', classes: ['ready'], text: 'Saved', rect: { x: 1, y: 2, width: 100, height: 30, top: 2, right: 101, bottom: 32, left: 1 } }
                }
              }
            };
          }
          if (expr.includes('dispatchEvent') && expr.includes('mousedown')) {
            if (expr.includes('missing-btn')) {
              return { result: { type: 'object', value: { found: false } } };
            }
            return {
              result: {
                type: 'object',
                value: {
                  found: true,
                  element: { tag: 'button', id: 'submit-btn', classes: ['primary'], text: 'Submit', rect: { x: 10, y: 20, width: 80, height: 32, top: 20, right: 90, bottom: 52, left: 10 } }
                }
              }
            };
          }
          if (expr.includes('HTMLInputElement')) {
            return {
              result: {
                type: 'object',
                value: {
                  found: true,
                  valueLength: 16,
                  formSubmitted: true,
                  element: { tag: 'input', id: 'email', classes: ['input'], type: 'email', name: 'email', isContentEditable: false, rect: null }
                }
              }
            };
          }
        }
        return {};
      }) as DesktopBrowserTarget['sendCommand'],
      onCdpEvent: () => () => undefined,
      getConsoleLogs: () => [],
      getNetworkRequests: () => [],
      getNetworkDetails: async () => null,
      getUrl: () => 'http://localhost:4200/'
    };

    const adbStub: WebViewAdbDriver = {
      requireReadyDevice: async id => makeFakeDevice(id),
      getDeviceState: async id => ({
        deviceId: id,
        foregroundPackage: 'com.example.app',
        foregroundActivity: '.MainActivity',
        orientation: 0,
        battery: { levelPercent: 95, temperatureCelsius: 28, charging: true },
        activeWindowBounds: [0, 0, 1080, 2400],
        display: { widthPx: 1080, heightPx: 2400, densityDpi: 420, refreshRateHz: 120, supportedRefreshRatesHz: [60, 120] }
      }),
      execText: async () => '',
      forward: async () => {},
      removeForward: async () => {},
      getInputMethodState: async () => ({ shown: false })
    };

    const inspector = new WebViewInspectorService({
      adb: adbStub,
      desktop: { getTarget: async () => desktopTarget }
    });

    const clicked = await inspector.click({ projectId: 'proj-dom', selector: '#submit-btn' });
    expect(clicked).toMatchObject({ selector: '#submit-btn', clicked: true });
    expect(cdpLog[0]!.userGesture).toBe(true);

    await expect(inspector.click({ projectId: 'proj-dom', selector: '#missing-btn' })).rejects.toThrow(/missing-btn/);

    const typed = await inspector.type({
      projectId: 'proj-dom',
      selector: '#email',
      text: 'user@example.com',
      clear: true,
      submit: true
    });
    expect(typed).toMatchObject({
      selector: '#email',
      typed: true,
      typedLength: 16,
      valueLength: 16,
      cleared: true,
      submitted: true,
      formSubmitted: true
    });

    const waited = await inspector.waitFor({
      projectId: 'proj-dom',
      selector: '#toast',
      timeoutMs: 1000,
      pollIntervalMs: 50
    });
    expect(waited).toMatchObject({ selector: '#toast', found: true, visible: true });
    expect(waitAttempts).toBe(2);

    // 2. Safety policy pause & sensitive-screen gate vs read-only allowance through MCP
    let promptCount = 0;
    let shouldApprove = false;
    const safetyPolicy = new AgentSafetyPolicyEngine(
      {
        onApprovalRequested: req => {
          promptCount += 1;
          setTimeout(() => safetyPolicy.resolveApproval(req.approvalId, shouldApprove), 10);
        }
      },
      250
    );

    const { registry } = createStubRegistry({
      safetyPolicy,
      webview: {
        peekTargetPolicyContext: async () => ({
          packageName: 'com.phonepe.app',
          foregroundPackage: 'com.phonepe.app'
        })
      }
    });
    const handler = new McpProtocolHandler(registry);

    // webview_wait_for is read-only: succeeds without prompting even on a gated sensitive screen
    expect(isReadOnlyMcpTool('webview_wait_for')).toBe(true);
    const waitCall = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 30,
      method: 'tools/call',
      params: { name: 'webview_wait_for', arguments: { deviceId: 'PIXEL-ZERO-1', selector: '.balance' } }
    });
    expect((waitCall.response?.result as { isError?: boolean }).isError).toBeUndefined();
    expect(promptCount).toBe(0);

    // webview_click & webview_type are mutations: trigger sensitive gate when unapproved
    const deniedClick = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: { name: 'webview_click', arguments: { deviceId: 'PIXEL-ZERO-1', selector: '#pay-now' } }
    });
    expect((deniedClick.response?.result as { isError?: boolean }).isError).toBe(true);
    expect(JSON.stringify(deniedClick.response?.result)).toContain('AGENT_APPROVAL_DENIED');
    expect(promptCount).toBe(1);

    const deniedType = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 32,
      method: 'tools/call',
      params: { name: 'webview_type', arguments: { deviceId: 'PIXEL-ZERO-1', selector: '#pin', text: '1234' } }
    });
    expect((deniedType.response?.result as { isError?: boolean }).isError).toBe(true);
    expect(JSON.stringify(deniedType.response?.result)).toContain('AGENT_APPROVAL_DENIED');
    expect(promptCount).toBe(2);

    // When approved, mutations succeed
    shouldApprove = true;
    const approvedClick = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 33,
      method: 'tools/call',
      params: { name: 'webview_click', arguments: { deviceId: 'PIXEL-ZERO-1', selector: '#confirm' } }
    });
    expect((approvedClick.response?.result as { isError?: boolean }).isError).toBeUndefined();

    // When paused, ALL three (including webview_wait_for) abort with AGENT_PAUSED
    safetyPolicy.setPaused(true);
    for (const [idx, tool, args] of [
      [34, 'webview_click', { deviceId: 'PIXEL-ZERO-1', selector: '#a' }],
      [35, 'webview_type', { deviceId: 'PIXEL-ZERO-1', selector: '#b', text: 'x' }],
      [36, 'webview_wait_for', { deviceId: 'PIXEL-ZERO-1', selector: '#c' }]
    ] as const) {
      const res = await handler.handleMessage({
        jsonrpc: '2.0',
        id: idx,
        method: 'tools/call',
        params: { name: tool, arguments: args }
      });
      expect((res.response?.result as { isError?: boolean }).isError).toBe(true);
      expect(JSON.stringify(res.response?.result)).toContain('AGENT_PAUSED');
    }
  });
});
