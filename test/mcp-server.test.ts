import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { describe, expect, it } from 'vitest';
import {
  AgentApprovalDeniedError,
  AgentApprovalTimeoutError,
  AgentPausedError
} from '../src/shared/mirror-types';
import { AgentSafetyPolicyEngine } from '../src/main/services/mirror/agent-safety-policy';
import { McpStreamableHttpServer } from '../src/main/services/mcp/http-transport';
import { generateIdeClientConfigs } from '../src/main/services/mcp/ide-config-generator';
import { McpProtocolHandler } from '../src/main/services/mcp/mcp-protocol-handler';
import { validateAgainstSchema } from '../src/main/services/mcp/schema-validator';
import { McpToolRegistry } from '../src/main/services/mcp/tool-registry';

function createTestRegistry() {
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
    workspace: {
      listProjects: async () => [{ id: 'proj-1', name: 'Berger.HRMS.mobile', framework: 'react-native', status: 'running', allocatedPort: 8081 }],
      getProject: async id => (id === 'proj-1' ? { id: 'proj-1', name: 'Berger.HRMS.mobile', status: 'running' } : null),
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
      })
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
    expect(specs.map(s => s.id)).toEqual(['antigravity', 'claude-code', 'cursor', 'vscode']);
    expect(specs[0]!.stdioConfigJson).toContain('NEEMO_MCP_TOKEN');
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
      'list_devices'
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
});

