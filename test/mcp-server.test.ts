import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { describe, expect, it, vi } from 'vitest';
import { REVERSE_TETHER_LIMITS } from '../src/shared/constants';
import {
  AgentApprovalDeniedError,
  AgentApprovalTimeoutError,
  AgentPausedError
} from '../src/shared/mirror-types';
import { AgentSafetyPolicyEngine } from '../src/main/services/mirror/agent-safety-policy';
import { McpStreamableHttpServer } from '../src/main/services/mcp/http-transport';
import {
  generateIdeClientConfigs,
  installCursorGlobalMcpConfig,
  resolveCursorGlobalMcpPath
} from '../src/main/services/mcp/ide-config-generator';
import { McpProtocolHandler } from '../src/main/services/mcp/mcp-protocol-handler';
import { validateAgainstSchema } from '../src/main/services/mcp/schema-validator';
import { McpToolRegistry, type McpToolHost } from '../src/main/services/mcp/tool-registry';

function createTestRegistry(webviewOverrides?: Partial<NonNullable<McpToolHost['webview']>>) {
  const safetyPolicy = new AgentSafetyPolicyEngine({}, 500);
  const taps: Array<{ deviceId: string; x: number; y: number }> = [];
  const effects: string[] = [];
  let foregroundPackage = 'com.example.app';

  const registry = new McpToolRegistry({
    safetyPolicy,
    onVisualEffect: fx => effects.push(fx.kind),
    device: {
      listDevices: async () => [
        {
          id: 'PIXEL-USB-1',
          serial: 'PIXEL-USB-1',
          model: 'Pixel 8',
          manufacturer: 'Google',
          androidVersion: '15',
          sdkLevel: 35,
          connectionType: 'usb',
          status: 'connected',
          display: { widthPx: 1080, heightPx: 2400, densityDpi: 420, refreshRateHz: 120, supportedRefreshRatesHz: [60, 120] },
          orientation: 0,
          isMirroring: true
        }
      ],
      getDeviceState: async deviceId => ({
        deviceId,
        foregroundPackage,
        foregroundActivity: '.MainActivity',
        orientation: 0,
        battery: { levelPercent: 88, temperatureCelsius: 30, charging: true },
        activeWindowBounds: [0, 0, 1080, 2400],
        display: { widthPx: 1080, heightPx: 2400, densityDpi: 420, refreshRateHz: 120, supportedRefreshRatesHz: [60, 120] }
      }),
      requireReadyDevice: async deviceId => ({
        id: deviceId,
        serial: deviceId,
        model: 'Pixel 8',
        manufacturer: 'Google',
        androidVersion: '15',
        sdkLevel: 35,
        connectionType: 'usb',
        status: 'connected',
        display: { widthPx: 1080, heightPx: 2400, densityDpi: 420, refreshRateHz: 120, supportedRefreshRatesHz: [60, 120] },
        orientation: 0,
        isMirroring: true
      }),
      captureScreenshot: async () => ({
        mimeType: 'image/jpeg',
        dataBase64: 'AQID',
        widthPx: 1080,
        heightPx: 2400,
        source: 'live_mirror'
      }),
      dumpUiTree: async ({ deviceId }) => ({
        deviceId,
        capturedAtMs: Date.now(),
        root: null,
        flatNodes: [
          {
            elementId: 'e1',
            resourceId: 'com.example:id/submit',
            text: 'Continue',
            contentDesc: '',
            className: 'android.widget.Button',
            packageName: foregroundPackage,
            clickable: true,
            scrollable: false,
            focused: false,
            enabled: true,
            checked: false,
            bounds: [100, 1800, 980, 1940],
            center: [540, 1870],
            children: []
          }
        ],
        totalRawNodes: 5,
        prunedNodes: 4
      }),
      resolveElement: async (_id, sel) => {
        if (sel.text === 'Continue' || sel.elementId === 'e1') {
          return {
            elementId: 'e1',
            resourceId: 'com.example:id/submit',
            text: 'Continue',
            contentDesc: '',
            className: 'android.widget.Button',
            packageName: foregroundPackage,
            clickable: true,
            scrollable: false,
            focused: false,
            enabled: true,
            checked: false,
            bounds: [100, 1800, 980, 1940],
            center: [540, 1870],
            children: []
          };
        }
        return null;
      },
      readLogs: async () => [],
      tap: async (deviceId, x, y) => {
        taps.push({ deviceId, x, y });
      },
      longPress: async () => {},
      swipe: async () => {},
      typeText: async () => {},
      pressAndroidKey: async () => {},
      openUrl: async () => {},
      manageApp: async () => 'ok'
    },
    reverseTether: {
      start: async (deviceId, port) => ({ deviceId, port: port ?? 8888, previousProxy: null }),
      stop: async deviceId => ({ success: true, deviceId, stopped: true, restoredProxy: ':0', proxyStopped: true }),
      getStatus: async deviceId => ({
        running: false,
        host: '127.0.0.1',
        port: null,
        activeConnections: 0,
        totalConnections: 0,
        bytesUp: 0,
        bytesDown: 0,
        totalBytes: 0,
        activeDevices: [],
        pendingRecovery: [],
        limits: REVERSE_TETHER_LIMITS,
        ...(deviceId ? { deviceId, active: false, currentProxy: null, previousProxy: null } : {})
      })
    },
    workspace: {
      listProjects: async () => [{ id: 'proj-1', name: 'sample-mobile-app', framework: 'react-native', status: 'running', allocatedPort: 8081 }],
      getProject: async id => (id === 'proj-1' ? { id: 'proj-1', name: 'sample-mobile-app', status: 'running' } : null),
      startProject: async () => ({ success: true, port: 8081 }),
      stopProject: async () => ({ success: true }),
      restartProject: async () => ({ success: true, port: 8081 }),
      getLogs: async () => [{ id: 1, projectId: 'proj-1', stream: 'stdout', text: 'Metro ready', timestamp: 1 }],
      getNetworkRequests: async () => [
        {
          id: 'req-1',
          projectId: 'proj-1',
          name: 'profile',
          url: 'http://localhost:8081/profile',
          method: 'GET',
          status: 200,
          statusText: 'OK',
          type: 'fetch',
          sizeBytes: 12,
          transferredBytes: 12,
          timeMs: 3,
          startTimeOffsetMs: 0,
          timestamp: 1,
          headers: { Authorization: 'Bearer secret-jwt', Cookie: 'sid=xyz', Accept: 'application/json' },
          responseHeaders: { 'Set-Cookie': 'sid=new; HttpOnly', 'Content-Type': 'application/json' }
        }
      ],
      getNetworkDetails: async (_p, id) => ({ id }),
      getConsoleLogs: async () => [],
      openBrowser: async (id, url) => ({ opened: true, projectId: id, url: url || 'http://localhost:8081' }),
      listPortForwards: async () => [],
      startPortForward: async () => ({ success: true }),
      stopPortForward: async () => true,
      runOnDevice: async () => ({ success: true }),
      devAction: async () => ({ success: true })
    },
    webview: {
      listWebViews: async deviceId => ({
        deviceId,
        count: 1,
        webviews: [
          {
            targetId: 'T1',
            packageName: foregroundPackage,
            pid: 1234,
            socketName: 'webview_devtools_remote_1234',
            localPort: 19001,
            type: 'page',
            url: 'http://localhost:8100/',
            title: 'App',
            attached: true,
            visible: true,
            cdpAttached: false
          }
        ]
      }),
      eval: async args => ({ value: args.expression, type: 'string' }),
      query: async args => ({ selector: args.selector, totalMatches: 1, count: 1, matches: [] }),
      ancestors: async args => ({ selector: args.selector, found: true, count: 1, elements: [] }),
      matchedStyles: async args => ({ selector: args.selector, found: true, rules: [], winners: {} }),
      focusState: async () => ({ hasFocus: true, activeElement: null, viewport: { innerWidth: 400, innerHeight: 800, visualViewport: null, keyboardInsetPx: 0 }, softKeyboard: { shown: false } }),
      navigate: async args => ({ mode: args.path ? 'history_pushState' : 'full_load', url: args.url || 'http://localhost:8100' + args.path }),
      screenshot: async () => ({ dataBase64: 'AQID', mimeType: 'image/png', metadata: { mimeType: 'image/png' } }),
      getConsole: async () => ({ count: 0, entries: [] }),
      getNetwork: async () => ({ count: 0, requests: [] }),
      peekTargetPolicyContext: async args => ({
        ...(args.projectId ? { projectId: args.projectId } : { packageName: foregroundPackage }),
        foregroundPackage
      }),
      ...webviewOverrides
    }
  });

  return {
    registry,
    safetyPolicy,
    taps,
    effects,
    setForegroundPackage: (pkg: string) => {
      foregroundPackage = pkg;
    }
  };
}

describe('Embedded Neemo MCP server, validator, HTTP transport, safety policy & bridge', () => {
  it('api_request sends a pasted cURL and saves a large JSON body to bodyFile', async () => {
    const http = await import('http');
    const big = { items: Array.from({ length: 2000 }, (_, i) => ({ id: i, name: `item-${i}` })) };
    let seenAuth = '';
    const server = http.createServer((req, res) => {
      seenAuth = String(req.headers['authorization'] ?? '');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(big));
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    try {
      const { registry } = createTestRegistry();
      const ctx = { clientName: 'test', protocolVersion: '2025-03-26' } as never;
      const out = await registry.invokeTool(
        'api_request',
        { curl: `curl 'http://127.0.0.1:${port}/items?token=x' -H 'Authorization: Bearer abc'`, maxChars: 500 },
        ctx
      );
      const data = JSON.parse((out.result!.content[0] as { text: string }).text);
      expect(seenAuth).toBe('Bearer abc');
      expect(data.status).toBe(200);
      expect(data.bodyTruncated).toBe(true);
      expect(data.body).toHaveLength(500);
      expect(JSON.parse(fs.readFileSync(data.bodyFile, 'utf8'))).toEqual(big);
      fs.rmSync(data.bodyFile);

      const small = await registry.invokeTool('api_request', { url: `127.0.0.1:${port}`, method: 'post', body: '{"a":1}', maxChars: 200000 }, ctx);
      const smallData = JSON.parse((small.result!.content[0] as { text: string }).text);
      expect(smallData.bodyFile).toBeUndefined();
      expect(JSON.parse(smallData.body)).toEqual(big);
    } finally {
      server.close();
    }
  });

  it('validates schemas strictly including defaults and unknown-key rejection', () => {
    const schema = {
      type: 'object' as const,
      required: ['deviceId'],
      additionalProperties: false,
      properties: {
        deviceId: { type: 'string' as const, minLength: 1 },
        limit: { type: 'integer' as const, minimum: 1, default: 50 }
      }
    };
    const ok = validateAgainstSchema(schema, { deviceId: 'abc' });
    expect(ok).toEqual({ ok: true, value: { deviceId: 'abc', limit: 50 } });

    const bad = validateAgainstSchema(schema, { deviceId: 'abc', extra: true });
    expect(bad.ok).toBe(false);
  });

  it('supports dual-protocol 2026-07-28 stateless discovery and 2025-03-26 stateful sessions', async () => {
    const { registry, taps, effects } = createTestRegistry();
    const handler = new McpProtocolHandler(registry);

    const discover = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'server/discover'
    });
    expect((discover.response?.result as { supportedVersions: string[] }).supportedVersions).toContain('2026-07-28');

    const init2025 = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'Claude Code' } }
    });
    expect(init2025.sessionId).toBeTruthy();

    const tools = await handler.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const toolNames = ((tools.response?.result as { tools: Array<{ name: string }> }).tools).map(t => t.name);
    expect(toolNames).toContain('list_devices');
    expect(toolNames).toContain('tap');
    expect(toolNames).toContain('list_projects');
    expect(toolNames).toContain('get_network_requests');

    const tapCall = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'tap', arguments: { deviceId: 'PIXEL-USB-1', text: 'Continue' } }
    });
    expect((tapCall.response?.result as { isError?: boolean }).isError).toBeUndefined();
    expect(taps).toEqual([{ deviceId: 'PIXEL-USB-1', x: 540, y: 1870 }]);
    expect(effects).toContain('tap');

    const projCall = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'list_projects', arguments: {} }
    });
    const projResult = projCall.response?.result as { structuredContent?: { count: number } };
    expect(projResult.structuredContent?.count).toBe(1);
  });

  it('enforces kill-switch pause, sensitive-screen approval gate, and TypeScript replay export', async () => {
    let pendingId: string | null = null;
    const policy = new AgentSafetyPolicyEngine(
      {
        onApprovalRequested: req => {
          pendingId = req.approvalId;
          setTimeout(() => policy.resolveApproval(req.approvalId, false), 15);
        }
      },
      1000
    );

    policy.setPaused(true);
    expect(() => policy.assertNotPaused('tap')).toThrow(AgentPausedError);
    policy.setPaused(false);

    await expect(
      policy.enforceMutationAllowed({
        toolName: 'tap',
        callId: 'c1',
        deviceId: 'dev1',
        clientName: 'Cursor',
        foregroundPackage: 'com.phonepe.app',
        argumentsJson: { x: 100, y: 200 }
      })
    ).rejects.toThrow(AgentApprovalDeniedError);
    expect(pendingId).toBeTruthy();

    policy.startRecording();
    policy.recordStep('tap', { deviceId: 'dev1', x: 10, y: 20 }, 1000);
    policy.recordStep('press_key', { deviceId: 'dev1', key: 'HOME' }, 1250);
    const ts = policy.exportRecordingAsTypeScript('http://127.0.0.1:3848/mcp');
    expect(ts).toContain('http://127.0.0.1:3848/mcp');
    expect(ts).toContain('"tap"');
    expect(ts).toContain('"HOME"');
  });

  it('serves loopback HTTP transport with Origin protection, Bearer auth, and IDE config specs', async () => {
    const { registry } = createTestRegistry();
    const handler = new McpProtocolHandler(registry);
    const server = new McpStreamableHttpServer(handler, { port: 0, bearerToken: 'secret-token-1' });
    const bound = await server.start();

    try {
      // Bad Origin -> 403
      const badOriginRes = await fetch(bound.url, {
        method: 'POST',
        headers: { Origin: 'https://evil.example.com', Authorization: 'Bearer secret-token-1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
      });
      expect(badOriginRes.status).toBe(403);

      // Missing auth -> 401
      const unauthRes = await fetch(`http://127.0.0.1:${bound.port}/health`);
      expect(unauthRes.status).toBe(401);

      // Valid health & tools/list
      const healthRes = await fetch(`http://127.0.0.1:${bound.port}/health`, {
        headers: { Authorization: 'Bearer secret-token-1' }
      });
      expect(healthRes.status).toBe(200);

      const listRes = await fetch(bound.url, {
        method: 'POST',
        headers: { Authorization: 'Bearer secret-token-1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
      });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as { result: { tools: unknown[] } };
      expect(listJson.result.tools.length).toBeGreaterThanOrEqual(20);

      // Stdio bridge forwards line-delimited JSON-RPC into the live Streamable HTTP server
      // @ts-expect-error ESM script without TS declaration
      const bridgeMod = await import('../bin/neemo-mcp-bridge.mjs');
      const stdin = new PassThrough();
      const stdoutChunks: string[] = [];
      const stdout = new EventEmitter() as unknown as NodeJS.WritableStream;
      (stdout as unknown as { write: (s: string) => boolean }).write = (s: string) => {
        stdoutChunks.push(s);
        return true;
      };
      const bridge = new bridgeMod.NeemoMcpStdioBridge({
        targetUrl: bound.url,
        bearerToken: 'secret-token-1',
        input: stdin,
        output: stdout
      });
      bridge.start();
      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' })}\n`);
      await new Promise(r => setTimeout(r, 120));
      bridge.stop();
      expect(stdoutChunks.join('')).toContain('"id":99');
    } finally {
      await server.stop();
    }

    const specs = generateIdeClientConfigs({
      httpUrl: 'http://127.0.0.1:3848/mcp',
      bridgeScriptPath: 'C:/Neemo/resources/bin/neemo-mcp-bridge.mjs',
      bearerToken: 'tok'
    });
    expect(specs.map(s => s.id)).toEqual(['antigravity', 'claude-code', 'cursor', 'grok-build', 'vscode']);
    expect(specs[0]!.stdioConfigJson).toContain('NEEMO_MCP_TOKEN');

    const grokSpec = specs.find(s => s.id === 'grok-build')!;
    expect(grokSpec.tomlConfig).toContain('[mcp_servers.neemo]');
    expect(grokSpec.tomlConfig).toContain('neemo-mcp-bridge.mjs');
    expect(grokSpec.tomlConfig).toContain('NEEMO_MCP_TOKEN');
    expect(grokSpec.cliCommand).toContain('grok mcp add --transport http neemo http://127.0.0.1:3848/mcp');
    expect(grokSpec.cliCommandStdio).toContain('grok mcp add neemo -- node');
    expect(grokSpec.instructionsPath).toBe('~/.grok/GROK.md');
  });

  it('documents all 10 WebView inspection tools in tools/list and enforces read-only non-prompting, allow rules, timeout setting hints, and redaction', async () => {
    const approvals: Array<{ approvalId: string; toolName: string; action?: string; packageName?: string }> = [];
    const { registry, safetyPolicy, setForegroundPackage } = createTestRegistry();
    const handler = new McpProtocolHandler(registry);

    // 1. Verify all WebView tool schemas are present in tools/list
    const listResp = await handler.handleMessage({ jsonrpc: '2.0', id: 10, method: 'tools/list' });
    const tools = (listResp.response?.result as { tools: Array<{ name: string }> }).tools;
    const names = tools.map(t => t.name);
    for (const expected of [
      'list_webviews',
      'webview_eval',
      'webview_query',
      'webview_ancestors',
      'webview_matched_styles',
      'webview_focus_state',
      'webview_navigate',
      'webview_screenshot',
      'webview_console',
      'webview_network'
    ]) {
      expect(names).toContain(expected);
    }

    // 2. Read-only tools NEVER prompt even when the device is on a gated screen (e.g. com.phonepe.app)
    setForegroundPackage('com.phonepe.app');
    let prompted = false;
    const policyWithPrompt = new AgentSafetyPolicyEngine(
      {
        onApprovalRequested: req => {
          prompted = true;
          approvals.push({
            approvalId: req.approvalId,
            toolName: req.toolName,
            action: req.action,
            packageName: req.packageName
          });
        }
      },
      120
    );

    // All read-only WebView and get_*/list_* tools succeed immediately without prompting
    for (const roTool of [
      'list_webviews',
      'webview_query',
      'webview_ancestors',
      'webview_matched_styles',
      'webview_focus_state',
      'webview_screenshot',
      'webview_console',
      'webview_network',
      'get_device_state',
      'list_devices',
      'get_reverse_tether_status'
    ]) {
      await policyWithPrompt.enforceMutationAllowed({
        toolName: roTool,
        callId: `c-${roTool}`,
        deviceId: 'PIXEL-USB-1',
        clientName: 'Test',
        foregroundPackage: 'com.phonepe.app',
        argumentsJson: {}
      });
    }
    expect(prompted).toBe(false);

    // 3. Approval timeout returns a clear error naming the exact settings to change
    await expect(
      policyWithPrompt.enforceMutationAllowed({
        toolName: 'manage_app',
        callId: 'c-launch-timeout',
        deviceId: 'PIXEL-USB-1',
        clientName: 'Test',
        foregroundPackage: 'com.android.settings',
        argumentsJson: { deviceId: 'PIXEL-USB-1', action: 'launch', target: 'com.example.app' }
      })
    ).rejects.toThrow(/mcpAllowRules.*mcpAllowedTools.*sensitiveGateEnabled/);
    expect(approvals[0]).toMatchObject({
      toolName: 'manage_app',
      action: 'launch',
      packageName: 'com.example.app'
    });

    // 4. Per-app/per-tool allow rule skips approval prompts for launch/force_stop of com.example.app
    policyWithPrompt.updatePolicySettings({
      allowRules: [
        { tool: 'manage_app', action: 'launch', packageName: 'com.example.app' },
        { tool: 'manage_app', action: 'force_stop', packageName: 'com.example.app' }
      ]
    });
    prompted = false;
    await policyWithPrompt.enforceMutationAllowed({
      toolName: 'manage_app',
      callId: 'c-launch-allowed',
      deviceId: 'PIXEL-USB-1',
      clientName: 'Test',
      foregroundPackage: 'com.android.settings',
      argumentsJson: { deviceId: 'PIXEL-USB-1', action: 'launch', target: 'com.example.app' }
    });
    await policyWithPrompt.enforceMutationAllowed({
      toolName: 'manage_app',
      callId: 'c-stop-allowed',
      deviceId: 'PIXEL-USB-1',
      clientName: 'Test',
      foregroundPackage: 'com.android.settings',
      argumentsJson: { deviceId: 'PIXEL-USB-1', action: 'force_stop', target: 'com.example.app' }
    });
    expect(prompted).toBe(false);

    // 5. Per-project allow list also skips prompts
    policyWithPrompt.setProjectPolicyResolver(({ projectId }) =>
      projectId === 'proj-1' ? { projectId: 'proj-1', allowedTools: ['webview_eval'] } : null
    );
    await policyWithPrompt.enforceMutationAllowed({
      toolName: 'webview_eval',
      callId: 'c-eval-proj',
      deviceId: 'desktop-browser:proj-1',
      projectId: 'proj-1',
      clientName: 'Test',
      foregroundPackage: '',
      argumentsJson: { projectId: 'proj-1', expression: 'passwordInput.value' }
    });
    expect(prompted).toBe(false);

    // 6. get_network_requests redacts Authorization / Cookie / Set-Cookie
    const netResp = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'get_network_requests', arguments: { projectId: 'proj-1' } }
    });
    const reqs = (netResp.response?.result as { structuredContent?: { requests: Array<{ headers?: Record<string, string>; responseHeaders?: Record<string, string> }> } })
      .structuredContent?.requests;
    expect(reqs?.[0]?.headers?.Authorization).toBe('[REDACTED]');
    expect(reqs?.[0]?.headers?.Cookie).toBe('[REDACTED]');
    expect(reqs?.[0]?.responseHeaders?.['Set-Cookie']).toBe('[REDACTED]');
    expect(reqs?.[0]?.headers?.Accept).toBe('application/json');

    // Also test read-only WebView calls work cleanly through MCP protocol even on sensitive screen
    const qResp = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'webview_query', arguments: { deviceId: 'PIXEL-USB-1', selector: 'form input' } }
    });
    expect((qResp.response?.result as { isError?: boolean }).isError).toBeUndefined();
    expect(safetyPolicy.getState().alwaysAllowReadOnly).toBe(true);
  });

  it('recommends only user-global mcp.json for Cursor and installs idempotently without creating a second server', () => {
    const winSpecs = generateIdeClientConfigs({
      httpUrl: 'http://127.0.0.1:3848/mcp',
      bridgeScriptPath: 'C:/Neemo/resources/bin/neemo-mcp-bridge.mjs',
      platform: 'win32'
    });
    const winCursor = winSpecs.find(s => s.id === 'cursor')!;
    expect(winCursor.globalPath).toBe('%USERPROFILE%\\.cursor\\mcp.json');
    expect(winCursor.workspacePath).toBeUndefined();
    expect(winCursor.notes).not.toMatch(/(?:^|\s)\.cursor\/mcp\.json/);

    const macSpecs = generateIdeClientConfigs({
      httpUrl: 'http://127.0.0.1:3848/mcp',
      bridgeScriptPath: '/Applications/Neemo.app/Contents/Resources/bin/neemo-mcp-bridge.mjs',
      platform: 'darwin'
    });
    const macCursor = macSpecs.find(s => s.id === 'cursor')!;
    expect(macCursor.globalPath).toBe('~/.cursor/mcp.json');
    expect(macCursor.workspacePath).toBeUndefined();

    expect(resolveCursorGlobalMcpPath({ platform: 'win32', userProfile: 'C:\\Users\\Dev' })).toBe(
      'C:\\Users\\Dev\\.cursor\\mcp.json'
    );
    expect(resolveCursorGlobalMcpPath({ platform: 'linux', homeDir: '/home/dev' })).toBe('/home/dev/.cursor/mcp.json');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neemo-cursor-global-'));
    try {
      const globalConfigPath = path.join(tmpDir, '.cursor', 'mcp.json');
      fs.mkdirSync(path.dirname(globalConfigPath), { recursive: true });
      fs.writeFileSync(
        globalConfigPath,
        JSON.stringify(
          {
            theme: 'dark',
            mcpServers: {
              otherTool: { url: 'http://127.0.0.1:9000/mcp' }
            }
          },
          null,
          2
        ),
        'utf8'
      );

      // First install merges neemo alongside existing servers
      const first = installCursorGlobalMcpConfig({
        httpUrl: 'http://127.0.0.1:3848/mcp',
        bridgeScriptPath: 'C:/Neemo/bin/neemo-mcp-bridge.mjs',
        transport: 'http',
        configPath: globalConfigPath
      });
      expect(first.success).toBe(true);
      expect(first.status).toBe('installed');
      expect(first.changed).toBe(true);

      const afterFirst = JSON.parse(fs.readFileSync(globalConfigPath, 'utf8'));
      expect(afterFirst.theme).toBe('dark');
      expect(Object.keys(afterFirst.mcpServers)).toEqual(['otherTool', 'neemo']);
      expect(afterFirst.mcpServers.neemo).toEqual({ url: 'http://127.0.0.1:3848/mcp' });

      // Second click (even with different port/transport) with mode: 'install_if_missing' leaves neemo unchanged and creates no duplicate server
      const second = installCursorGlobalMcpConfig({
        httpUrl: 'http://127.0.0.1:9999/mcp',
        bearerToken: 'new-token',
        bridgeScriptPath: 'C:/Neemo/bin/neemo-mcp-bridge.mjs',
        transport: 'stdio',
        mode: 'install_if_missing',
        configPath: globalConfigPath
      });
      expect(second.success).toBe(true);
      expect(second.status).toBe('already_present');
      expect(second.changed).toBe(false);

      const afterSecond = JSON.parse(fs.readFileSync(globalConfigPath, 'utf8'));
      expect(Object.keys(afterSecond.mcpServers)).toEqual(['otherTool', 'neemo']);
      expect(afterSecond.mcpServers.neemo).toEqual({ url: 'http://127.0.0.1:3848/mcp' });

      // mode: 'sync' repairs a stale neemo entry (e.g. legacy local bridge path) without modifying sibling servers
      fs.writeFileSync(
        globalConfigPath,
        JSON.stringify(
          {
            theme: 'dark',
            mcpServers: {
              otherTool: { url: 'http://127.0.0.1:9000/mcp' },
              neemo: { command: 'node', args: ['D:\\old\\neemo-mcp.mjs'] }
            }
          },
          null,
          2
        ),
        'utf8'
      );

      const synced = installCursorGlobalMcpConfig({
        httpUrl: 'http://127.0.0.1:3848/mcp',
        bridgeScriptPath: 'C:/Neemo/bin/neemo-mcp-bridge.mjs',
        transport: 'stdio',
        mode: 'sync',
        configPath: globalConfigPath
      });
      expect(synced.success).toBe(true);
      expect(synced.status).toBe('updated');
      expect(synced.changed).toBe(true);

      const afterSync = JSON.parse(fs.readFileSync(globalConfigPath, 'utf8'));
      expect(afterSync.theme).toBe('dark');
      expect(Object.keys(afterSync.mcpServers)).toEqual(['otherTool', 'neemo']);
      expect(afterSync.mcpServers.otherTool).toEqual({ url: 'http://127.0.0.1:9000/mcp' });
      expect(afterSync.mcpServers.neemo).toEqual({
        command: 'node',
        args: ['C:/Neemo/bin/neemo-mcp-bridge.mjs', '--client', 'Cursor']
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports get_tunnel_status, start_tunnel_sign_in, cancel_tunnel_sign_in, non-blocking public start_port_forward, and run_only_project', async () => {
    const projects: Array<Record<string, unknown>> = [
      { id: 'p1', name: 'web', status: 'running', allocatedPort: 4200, pid: 101 },
      { id: 'p2', name: 'api', status: 'running', allocatedPort: 5000, pid: 102 },
      { id: 'p3', name: 'admin', status: 'stopped', allocatedPort: null, pid: null, preferredPort: 4300 }
    ];
    let forwards: Array<Record<string, unknown>> = [
      { projectId: 'p1', mode: 'lan', isActive: true, targetPort: 4200 },
      { projectId: 'p2', mode: 'public', isActive: true, targetPort: 5000 }
    ];
    let tunnelState: Record<string, unknown> = {
      available: true,
      state: 'signed-out',
      signedIn: false,
      needsSignIn: true,
      exePath: 'C:/secret/code-tunnel.exe',
      rawOutput: 'token=ghp_shouldBeStripped12345'
    };

    const safetyPolicy = new AgentSafetyPolicyEngine({}, 500);
    const base = createTestRegistry();
    const listToolsHost = (base.registry as unknown as { host: ConstructorParameters<typeof McpToolRegistry>[0] }).host;

    const registry = new McpToolRegistry({
      safetyPolicy,
      device: listToolsHost.device,
      workspace: {
        ...listToolsHost.workspace!,
        listProjects: async () => projects.map(p => ({ ...p })),
        getProject: async id => projects.find(p => p['id'] === id) ?? null,
        startProject: async (id, port) => {
          const p = projects.find(x => x['id'] === id);
          if (!p) return { success: false, error: 'Not found' };
          const assignedPort = port ?? (p['preferredPort'] as number) ?? 3000;
          p['status'] = 'running';
          p['allocatedPort'] = assignedPort;
          p['pid'] = 200;
          return { success: true, port: assignedPort, pid: 200 };
        },
        stopProject: async id => {
          const p = projects.find(x => x['id'] === id);
          if (!p || p['status'] !== 'running') return { success: false };
          p['status'] = 'stopped';
          p['allocatedPort'] = null;
          p['pid'] = null;
          return { success: true };
        },
        listPortForwards: async () => forwards.map(f => ({ ...f })),
        startPortForward: async (id, mode) => {
          if (mode === 'public' && !tunnelState['signedIn']) {
            tunnelState = {
              available: true,
              state: 'signing-in',
              signedIn: false,
              needsSignIn: true,
              verificationUri: 'https://github.com/login/device',
              userCode: 'ABCD-1234',
              rawOutput: 'ghp_leakCheck99999'
            };
            return {
              success: false,
              needsSignIn: true,
              state: 'signing-in',
              verificationUri: 'https://github.com/login/device',
              userCode: 'ABCD-1234',
              rawOutput: 'ghp_leakCheck99999'
            };
          }
          return { success: true, entry: { projectId: id, mode, isActive: true } };
        },
        stopPortForward: async id => {
          const had = forwards.some(f => f['projectId'] === id);
          forwards = forwards.filter(f => f['projectId'] !== id);
          return had;
        },
        getTunnelStatus: async () => ({ ...tunnelState }),
        startTunnelSignIn: async () => {
          tunnelState = {
            available: true,
            state: 'signing-in',
            signedIn: false,
            needsSignIn: true,
            verificationUri: 'https://github.com/login/device',
            userCode: 'SIGN-9999'
          };
          return { success: true, needsSignIn: true, verificationUri: 'https://github.com/login/device', userCode: 'SIGN-9999' };
        },
        cancelTunnelSignIn: async () => {
          const had = tunnelState['state'] === 'signing-in';
          tunnelState = { available: true, state: 'signed-out', signedIn: false, needsSignIn: true };
          return { cancelled: had, state: 'signed-out' };
        }
      }
    });

    const handler = new McpProtocolHandler(registry);
    const listResp = await handler.handleMessage({ jsonrpc: '2.0', id: 20, method: 'tools/list' });
    const toolNames = ((listResp.response?.result as { tools: Array<{ name: string }> }).tools).map(t => t.name);
    expect(toolNames).toEqual(
      expect.arrayContaining(['get_tunnel_status', 'start_tunnel_sign_in', 'cancel_tunnel_sign_in', 'run_only_project'])
    );

    // 1. get_tunnel_status strips exePath/rawOutput/tokens
    const statusResp = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: { name: 'get_tunnel_status', arguments: {} }
    });
    const statusText = JSON.stringify(statusResp.response?.result);
    expect(statusText).not.toContain('ghp_');
    expect(statusText).not.toContain('rawOutput');
    expect(statusText).not.toContain('exePath');

    // 2. start_port_forward mode=public returns needsSignIn + verificationUri + userCode without tokens/rawOutput
    const fwdResp = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: { name: 'start_port_forward', arguments: { projectId: 'p1', mode: 'public' } }
    });
    const fwdStructured = (fwdResp.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent;
    expect(fwdStructured?.['needsSignIn']).toBe(true);
    expect(fwdStructured?.['verificationUri']).toBe('https://github.com/login/device');
    expect(fwdStructured?.['userCode']).toBe('ABCD-1234');
    expect(JSON.stringify(fwdStructured)).not.toContain('ghp_');
    expect(JSON.stringify(fwdStructured)).not.toContain('rawOutput');

    // 3. start_tunnel_sign_in & cancel_tunnel_sign_in
    const signInResp = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 23,
      method: 'tools/call',
      params: { name: 'start_tunnel_sign_in', arguments: {} }
    });
    expect((signInResp.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent?.['userCode']).toBe(
      'SIGN-9999'
    );

    const cancelResp = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 24,
      method: 'tools/call',
      params: { name: 'cancel_tunnel_sign_in', arguments: {} }
    });
    expect((cancelResp.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({
      cancelled: true,
      state: 'signed-out'
    });

    // 4. run_only_project rejects unknown project without stopping anything
    const badOnly = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 25,
      method: 'tools/call',
      params: { name: 'run_only_project', arguments: { projectId: 'missing' } }
    });
    expect((badOnly.response?.result as { isError?: boolean }).isError).toBe(true);
    expect(projects.filter(p => p['status'] === 'running').map(p => p['id'])).toEqual(['p1', 'p2']);
    expect(forwards).toHaveLength(2);

    // 5. run_only_project on p1 keeps p1 + p1's forward, stops p2 + p2's forward
    const keepP1 = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 26,
      method: 'tools/call',
      params: { name: 'run_only_project', arguments: { projectId: 'p1' } }
    });
    const keepStructured = (keepP1.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent;
    expect(keepStructured).toMatchObject({
      success: true,
      projectId: 'p1',
      alreadyRunning: true,
      stoppedProjectIds: ['p2'],
      stoppedForwardProjectIds: ['p2']
    });
    expect(projects.filter(p => p['status'] === 'running').map(p => p['id'])).toEqual(['p1']);
    expect(forwards.map(f => f['projectId'])).toEqual(['p1']);

    // 6. run_only_project on stopped p3 stops p1 and p1's forward, then starts p3
    const switchP3 = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 27,
      method: 'tools/call',
      params: { name: 'run_only_project', arguments: { projectId: 'p3' } }
    });
    const switchStructured = (switchP3.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent;
    expect(switchStructured).toMatchObject({
      success: true,
      projectId: 'p3',
      port: 4300,
      stoppedProjectIds: ['p1'],
      stoppedForwardProjectIds: ['p1']
    });
    expect(projects.filter(p => p['status'] === 'running').map(p => p['id'])).toEqual(['p3']);
    expect(forwards).toHaveLength(0);

    // 7. Respects kill-switch pause
    safetyPolicy.setPaused(true);
    const pausedCall = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 28,
      method: 'tools/call',
      params: { name: 'run_only_project', arguments: { projectId: 'p1' } }
    });
    expect((pausedCall.response?.result as { isError?: boolean }).isError).toBe(true);
    expect(JSON.stringify(pausedCall.response?.result)).toContain('AGENT_PAUSED');
  });

  it('registers and executes start_reverse_tether, stop_reverse_tether, and get_reverse_tether_status with documented limits', async () => {
    const { registry, safetyPolicy } = createTestRegistry();
    const handler = new McpProtocolHandler(registry);

    const listResp = await handler.handleMessage({ jsonrpc: '2.0', id: 30, method: 'tools/list' });
    const tools = (listResp.response?.result as { tools: Array<{ name: string; description: string }> }).tools;
    const byName = new Map(tools.map(t => [t.name, t]));

    expect(byName.has('start_reverse_tether')).toBe(true);
    expect(byName.has('stop_reverse_tether')).toBe(true);
    expect(byName.has('get_reverse_tether_status')).toBe(true);

    const startDesc = byName.get('start_reverse_tether')!.description;
    expect(startDesc).toMatch(/system proxy/i);
    expect(startDesc).toMatch(/No internet connection/i);
    expect(startDesc).toMatch(/VPN|gnirehtet/i);

    const startResp = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: { name: 'start_reverse_tether', arguments: { deviceId: 'PIXEL-USB-1', port: 8899 } }
    });
    expect((startResp.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toEqual({
      deviceId: 'PIXEL-USB-1',
      port: 8899,
      previousProxy: null
    });

    const statusResp = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 32,
      method: 'tools/call',
      params: { name: 'get_reverse_tether_status', arguments: { deviceId: 'PIXEL-USB-1' } }
    });
    expect((statusResp.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({
      deviceId: 'PIXEL-USB-1',
      limits: REVERSE_TETHER_LIMITS
    });

    const stopResp = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 33,
      method: 'tools/call',
      params: { name: 'stop_reverse_tether', arguments: { deviceId: 'PIXEL-USB-1' } }
    });
    expect((stopResp.response?.result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({
      success: true,
      deviceId: 'PIXEL-USB-1',
      stopped: true,
      restoredProxy: ':0'
    });

    safetyPolicy.setPaused(true);
    const pausedTether = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 34,
      method: 'tools/call',
      params: { name: 'start_reverse_tether', arguments: { deviceId: 'PIXEL-USB-1' } }
    });
    expect((pausedTether.response?.result as { isError?: boolean }).isError).toBe(true);
    expect(JSON.stringify(pausedTether.response?.result)).toContain('AGENT_PAUSED');
  });

  it('registers webview_scroll, allows coordinate webview_click, and defaults webview_screenshot to compact JPEG with filePath option', async () => {
    const scrollMock = vi.fn().mockResolvedValue({ scrolled: true, direction: 'down', deltaY: 480, movedByY: 480 });
    const clickMock = vi.fn().mockResolvedValue({ x: 120, y: 200, clicked: true, trustedInput: true });
    const shotMock = vi.fn().mockResolvedValue({
      dataBase64: 'AQID',
      mimeType: 'image/jpeg',
      metadata: { mimeType: 'image/jpeg', filePath: 'C:/temp/shot.jpg', source: 'neemo_desktop_browser' }
    });
    const { registry, safetyPolicy } = createTestRegistry({
      click: clickMock,
      scroll: scrollMock,
      screenshot: shotMock
    });
    const handler = new McpProtocolHandler(registry);

    const listResp = await handler.handleMessage({ jsonrpc: '2.0', id: 40, method: 'tools/list' });
    const tools = (listResp.response?.result as { tools: Array<{ name: string; inputSchema: Record<string, any> }> }).tools;
    const byName = new Map(tools.map(t => [t.name, t]));

    expect(byName.has('webview_scroll')).toBe(true);
    const clickSchema = byName.get('webview_click')!.inputSchema;
    expect(clickSchema['required']).toBeUndefined();
    expect(clickSchema['properties']).toHaveProperty('x');
    expect(clickSchema['properties']).toHaveProperty('y');

    const shotSchema = byName.get('webview_screenshot')!.inputSchema;
    expect(shotSchema['properties']['format']['default']).toBe('jpeg');
    expect(shotSchema['properties']['maxWidth']['default']).toBe(1280);

    // Coordinate click works without selector
    const clickRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 41,
      method: 'tools/call',
      params: { name: 'webview_click', arguments: { projectId: 'proj-web', x: 120, y: 200 } }
    });
    expect(clickRes.response?.error).toBeUndefined();
    expect(clickMock).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'proj-web', x: 120, y: 200 }));

    // Scroll works & respects paused safety policy
    const scrollRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: { name: 'webview_scroll', arguments: { projectId: 'proj-web', direction: 'down', amount: 480 } }
    });
    expect(scrollRes.response?.error).toBeUndefined();
    expect(scrollMock).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'proj-web', direction: 'down', amount: 480 }));

    safetyPolicy.setPaused(true);
    const pausedScroll = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 43,
      method: 'tools/call',
      params: { name: 'webview_scroll', arguments: { projectId: 'proj-web', direction: 'down' } }
    });
    expect((pausedScroll.response?.result as { isError?: boolean }).isError).toBe(true);
    expect(JSON.stringify(pausedScroll.response?.result)).toContain('AGENT_PAUSED');
    safetyPolicy.setPaused(false);

    // inline:false omits base64 image block when filePath exists
    const metaOnlyShot = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 44,
      method: 'tools/call',
      params: { name: 'webview_screenshot', arguments: { projectId: 'proj-web', inline: false } }
    });
    const contentBlocks = (metaOnlyShot.response?.result as { content: Array<{ type: string }> }).content;
    expect(contentBlocks.map(b => b.type)).toEqual(['text']);
  });
});

