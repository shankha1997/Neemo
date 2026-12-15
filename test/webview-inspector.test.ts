import crypto from 'crypto';
import http from 'http';
import type net from 'net';
import { describe, expect, it } from 'vitest';
import {
  extractAndroidPackageFromProcessName,
  isPackageDebuggable,
  parseInputMethodState,
  parseProcessList,
  parseWebViewUnixSockets
} from '../src/main/services/mirror/adb-parsers';
import { extractAndroidPackagesFromTexts } from '../src/main/services/mcp/android-package-detector';
import { CdpWebSocketClient, httpGetJson, normalizeLocalWsUrl, type CdpClientConnection } from '../src/main/services/mcp/cdp-client';
import { analyzeMatchedStyles, computeSelectorSpecificity } from '../src/main/services/mcp/css-cascade';
import {
  REDACTED_VALUE,
  capObjectResponse,
  capToolOutput,
  containsRestrictedBrowserStorageAccess,
  redactHeaders,
  redactNetworkEntry
} from '../src/main/services/mcp/output-limiter';
import {
  WebViewInspectorService,
  agentActivityText,
  agentGlideMs,
  type DesktopBrowserTarget,
  type WebViewAdbDriver
} from '../src/main/services/mcp/webview-inspector';
import { ValidationError, type MirrorDeviceInfo } from '../src/shared/mirror-types';
import type { NetworkRequestEntry, ProjectMetadata } from '../src/shared/types';

function encodeServerWsFrame(opcode: number, payload: Buffer, fin = true): Buffer {
  const len = payload.length;
  const firstByte = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  if (len < 126) {
    return Buffer.concat([Buffer.from([firstByte, len]), payload]);
  }
  if (len <= 0xffff) {
    const hdr = Buffer.allocUnsafe(4);
    hdr[0] = firstByte;
    hdr[1] = 126;
    hdr.writeUInt16BE(len, 2);
    return Buffer.concat([hdr, payload]);
  }
  const hdr = Buffer.allocUnsafe(10);
  hdr[0] = firstByte;
  hdr[1] = 127;
  hdr.writeBigUInt64BE(BigInt(len), 2);
  return Buffer.concat([hdr, payload]);
}

function createFakeProject(partial: Partial<ProjectMetadata> = {}): ProjectMetadata {
  return {
    id: 'proj-ionic',
    name: 'demo-ionic',
    path: '/nonexistent/demo-ionic',
    framework: 'ionic',
    technology: 'Ionic',
    runtime: 'node',
    packageManager: 'npm',
    availableScripts: {},
    defaultScript: 'start',
    configuredPort: 8100,
    preferredPort: 8100,
    allocatedPort: null,
    fallbackPorts: [],
    status: 'running',
    pid: null,
    lastStarted: null,
    lastUsed: null,
    uptimeSeconds: 0,
    ...partial
  };
}

function makeFakeDevice(serial = 'PIXEL-1'): MirrorDeviceInfo {
  return {
    id: serial,
    serial,
    model: 'Pixel 8',
    manufacturer: 'Google',
    androidVersion: '15',
    sdkLevel: 35,
    connectionType: 'usb',
    status: 'connected',
    display: { widthPx: 1080, heightPx: 2400, densityDpi: 420, refreshRateHz: 60, supportedRefreshRatesHz: [60] },
    orientation: 0,
    isMirroring: false
  };
}

describe('ADB WebView & IME parsers and Android package detection', () => {
  it('parses /proc/net/unix sockets, deduplicates listening rows, and maps PIDs to packages', () => {
    const procNetUnix = [
      'Num       RefCount Protocol Flags    Type St Inode Path',
      '0000000000000000: 00000002 00000000 00010000 0001 01 101 @webview_devtools_remote_4120',
      '0000000000000000: 00000003 00000000 00000000 0001 03 102 @webview_devtools_remote_4120',
      '0000000000000000: 00000002 00000000 00010000 0001 01 103 @chrome_devtools_remote',
      '0000000000000000: 00000002 00000000 00010000 0001 01 104 @custom_devtools_remote_5500',
      '0000000000000000: 00000002 00000000 00010000 0001 01 105 @zygote'
    ].join('\n');

    const sockets = parseWebViewUnixSockets(procNetUnix);
    expect(sockets).toEqual([
      { socketName: 'webview_devtools_remote_4120', pid: 4120, isListening: true },
      { socketName: 'chrome_devtools_remote', isListening: true },
      { socketName: 'custom_devtools_remote_5500', pid: 5500, isListening: true }
    ]);

    const psOut = [
      'USER           PID  PPID     VSZ    RSS WCHAN  ADDR S NAME',
      'u0_a210       4120   800 1234567 120000 0      0 S com.example.shop:webview',
      'u0_a211       5500   800 1234567 110000 0      0 S com.thirdparty.bank'
    ].join('\n');
    const pids = parseProcessList(psOut);
    expect(extractAndroidPackageFromProcessName(pids.get(4120))).toBe('com.example.shop');
    expect(extractAndroidPackageFromProcessName(pids.get(5500))).toBe('com.thirdparty.bank');

    expect(isPackageDebuggable('Package [com.example.shop]\n  pkgFlags=[ DEBUGGABLE HAS_CODE ]')).toBe(true);
    expect(isPackageDebuggable('Package [com.thirdparty.bank]\n  pkgFlags=[ HAS_CODE ALLOW_BACKUP ]')).toBe(false);

    expect(parseInputMethodState('  mCurId=com.google.android.inputmethod.latin/.LatinIME\n  mInputShown=true')).toEqual({
      shown: true,
      inputMethodId: 'com.google.android.inputmethod.latin/.LatinIME'
    });
    expect(parseInputMethodState('  mInputShown=false')).toEqual({ shown: false });
  });

  it('extracts Android package IDs from Capacitor, Expo, Cordova, Gradle, and Manifest files', () => {
    expect(
      extractAndroidPackagesFromTexts({
        capacitorJson: '{"appId":"com.demo.cap"}',
        appJson: '{"expo":{"android":{"package":"com.demo.expo"}}}',
        configXml: '<widget id="com.demo.cordova" version="1.0.0"></widget>',
        buildGradle: 'defaultConfig { applicationId "com.demo.gradle" }',
        manifestXml: '<manifest package="com.demo.manifest">'
      })
    ).toEqual(['com.demo.cap', 'com.demo.expo', 'com.demo.cordova', 'com.demo.gradle', 'com.demo.manifest']);
  });
});

describe('CDP WebSocket client & HTTP JSON plumbing', () => {
  it('handles HTTP /json, WebSocket upgrade, fragmented frames, 16-bit payloads, ping/pong, and events', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: 'T1',
              type: 'page',
              title: 'Demo',
              url: 'http://localhost:8100/',
              description: JSON.stringify({ attached: true, visible: true, width: 412, height: 892 }),
              webSocketDebuggerUrl: 'ws://localhost/devtools/page/T1'
            }
          ])
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    server.on('upgrade', (req, socket: net.Socket) => {
      const key = String(req.headers['sec-websocket-key'] || '');
      const accept = crypto
        .createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n'
        ].join('\r\n')
      );

      let buf = Buffer.alloc(0);
      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 6) {
          const b1 = buf[1]!;
          const lenByte = b1 & 0x7f;
          let len = lenByte;
          let offset = 2;
          if (lenByte === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          }
          if (buf.length < offset + 4 + len) return;
          const mask = buf.subarray(offset, offset + 4);
          const masked = buf.subarray(offset + 4, offset + 4 + len);
          const raw = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i++) raw[i] = masked[i]! ^ mask[i % 4]!;
          const opcode = buf[0]! & 0x0f;
          buf = buf.subarray(offset + 4 + len);

          if (opcode === 0x8) {
            socket.end();
            return;
          }
          if (opcode !== 0x1) continue;

          const msg = JSON.parse(raw.toString('utf8')) as { id: number; method: string; params?: any };
          if (msg.method === 'Test.fragmented') {
            // Send ping mid-stream + fragmented 2-part text response > 125 bytes
            const fullJson = JSON.stringify({ id: msg.id, result: { big: 'A'.repeat(260) } });
            const half = Math.floor(fullJson.length / 2);
            socket.write(encodeServerWsFrame(0x1, Buffer.from(fullJson.slice(0, half)), false));
            socket.write(encodeServerWsFrame(0x9, Buffer.from('hb'), true));
            socket.write(encodeServerWsFrame(0x0, Buffer.from(fullJson.slice(half)), true));
          } else if (msg.method === 'Test.emitEvent') {
            socket.write(
              encodeServerWsFrame(
                0x1,
                Buffer.from(JSON.stringify({ method: 'Runtime.consoleAPICalled', params: { type: 'log', args: [{ type: 'string', value: 'hi' }] } }))
              )
            );
            socket.write(encodeServerWsFrame(0x1, Buffer.from(JSON.stringify({ id: msg.id, result: { ok: true } }))));
          } else if (msg.method === 'Test.fail') {
            socket.write(encodeServerWsFrame(0x1, Buffer.from(JSON.stringify({ id: msg.id, error: { message: 'Boom' } }))));
          }
        }
      });
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as net.AddressInfo).port;

    try {
      const targets = await httpGetJson<Array<{ id: string; webSocketDebuggerUrl?: string }>>(`http://127.0.0.1:${port}/json`);
      expect(targets).toHaveLength(1);
      const wsUrl = normalizeLocalWsUrl(targets[0]!.webSocketDebuggerUrl, port, targets[0]!.id);
      expect(wsUrl).toBe(`ws://127.0.0.1:${port}/devtools/page/T1`);

      const client = await CdpWebSocketClient.connect(wsUrl);
      const events: Array<{ method: string; params: any }> = [];
      client.onEvent((method, params) => events.push({ method, params }));

      const frag = await client.send<{ big: string }>('Test.fragmented');
      expect(frag.big).toHaveLength(260);

      const evAck = await client.send<{ ok: boolean }>('Test.emitEvent');
      expect(evAck.ok).toBe(true);
      expect(events).toHaveLength(1);
      expect(events[0]!.method).toBe('Runtime.consoleAPICalled');

      await expect(client.send('Test.fail')).rejects.toThrow(/Boom/);
      client.close();
    } finally {
      server.close();
    }
  });
});

describe('Output limiter, redaction, and CSS cascade analyzer', () => {
  it('redacts sensitive headers unless enabled per project and blocks cookie/localStorage eval probes', () => {
    const entry: NetworkRequestEntry = {
      id: 'r1',
      projectId: 'p1',
      name: 'me',
      url: 'https://api.example.com/me',
      method: 'GET',
      status: 200,
      statusText: 'OK',
      type: 'fetch',
      sizeBytes: 10,
      transferredBytes: 10,
      timeMs: 5,
      startTimeOffsetMs: 0,
      timestamp: 1,
      headers: { Authorization: 'Bearer secret', Cookie: 'sid=123', Accept: 'application/json' },
      responseHeaders: { 'Set-Cookie': 'sid=456; HttpOnly', 'Content-Type': 'application/json' }
    };

    const redacted = redactNetworkEntry(entry, false);
    expect(redacted.headers?.Authorization).toBe(REDACTED_VALUE);
    expect(redacted.headers?.Cookie).toBe(REDACTED_VALUE);
    expect(redacted.headers?.Accept).toBe('application/json');
    expect(redacted.responseHeaders?.['Set-Cookie']).toBe(REDACTED_VALUE);
    expect(redacted.responseHeaders?.['Content-Type']).toBe('application/json');

    const unredacted = redactHeaders(entry.headers, true);
    expect(unredacted?.Authorization).toBe('Bearer secret');

    expect(containsRestrictedBrowserStorageAccess('document.cookie')).toBe('document.cookie');
    expect(containsRestrictedBrowserStorageAccess('window["localStorage"].getItem("jwt")')).toBe('localStorage');
    expect(containsRestrictedBrowserStorageAccess('cookieStore.getAll()')).toBe('cookieStore');
    expect(containsRestrictedBrowserStorageAccess('document.querySelector(".cookie-banner")?.textContent')).toBeNull();
  });

  it('truncates long strings and large arrays and notes truncation in the result', () => {
    const longRes = capObjectResponse({
      value: 'x'.repeat(12_000),
      items: Array.from({ length: 150 }, (_, i) => i)
    });
    expect(longRes['truncated']).toBe(true);
    expect(String(longRes['truncationNote'])).toContain('truncated');
    expect((longRes['value'] as string).length).toBeLessThan(8500);
    expect((longRes['items'] as number[]).length).toBe(100);

    const small = capToolOutput({ ok: true, items: [1, 2, 3] });
    expect(small.truncated).toBe(false);
  });

  it('computes selector specificity and resolves CSS cascade winners across @layer, !important, and inline styles', () => {
    expect(computeSelectorSpecificity('#main .card > button:hover')).toEqual([1, 2, 1]);
    expect(computeSelectorSpecificity('div:where(#id, .cls)')).toEqual([0, 0, 1]);
    expect(computeSelectorSpecificity('ul li:is(#nav, .item)::before')).toEqual([1, 0, 3]);
    expect(computeSelectorSpecificity('li:nth-child(2n of .active)')).toEqual([0, 2, 1]);

    const sheets = new Map<string, string>([
      ['s1', 'https://app.local/base.css'],
      ['s2', 'https://app.local/theme.css']
    ]);

    const analysis = analyzeMatchedStyles(
      {
        matchedCSSRules: [
          {
            matchingSelectors: [0],
            rule: {
              origin: 'regular',
              styleSheetId: 's1',
              layers: [{ text: 'base' }],
              selectorList: { selectors: [{ text: '.btn' }] },
              style: {
                cssProperties: [
                  { name: 'color', value: 'red', important: true },
                  { name: 'display', value: 'block' }
                ]
              }
            }
          },
          {
            matchingSelectors: [0],
            rule: {
              origin: 'regular',
              styleSheetId: 's2',
              media: [{ text: '(min-width: 320px)' }],
              layers: [{ text: 'overrides' }],
              selectorList: { selectors: [{ text: '#submit.btn' }] },
              style: {
                cssProperties: [
                  { name: 'color', value: 'blue', important: true },
                  { name: 'display', value: 'inline-flex' }
                ]
              }
            }
          }
        ],
        inlineStyle: {
          cssProperties: [{ name: 'color', value: 'green', important: false }]
        }
      },
      { property: 'color', styleSheetUrls: sheets, computedStyles: [{ name: 'color', value: 'rgb(255, 0, 0)' }] }
    );

    // For !important in @layers, earlier layer (`base`) beats later layer (`overrides`) AND inline normal!
    expect(analysis.rules).toHaveLength(3);
    expect(analysis.rules[0]!.stylesheetUrl).toBe('https://app.local/base.css');
    expect(analysis.rules[0]!.layers).toEqual(['base']);
    expect(analysis.rules[1]!.media).toEqual(['(min-width: 320px)']);
    expect(analysis.winner?.value).toBe('red');
    expect(analysis.winner?.stylesheetUrl).toBe('https://app.local/base.css');
    expect(analysis.computedValue).toBe('rgb(255, 0, 0)');
  });
});

describe('WebViewInspectorService target discovery, forward reuse, eval timeouts, and desktop browser parity', () => {
  it('enforces registration/debuggable safety gate, reuses forwards, cleans up on pid change & disconnect, and buffers console/network', async () => {
    let currentPid = 4120;
    let deviceConnected = true;
    let allocatedPort = 19100;
    const forwardsCreated: string[] = [];
    const forwardsRemoved: string[] = [];
    let foregroundPackage = 'com.example.registered';
    let softKeyboardShown = true;

    const adb: WebViewAdbDriver = {
      requireReadyDevice: async id => {
        if (!deviceConnected) throw new ValidationError(`Device ${id} offline`);
        return makeFakeDevice(id);
      },
      getDeviceState: async deviceId => ({
        deviceId,
        foregroundPackage,
        foregroundActivity: '.MainActivity',
        orientation: 0,
        battery: { levelPercent: 90, temperatureCelsius: 30, charging: true },
        activeWindowBounds: [0, 0, 1080, 2400],
        display: { widthPx: 1080, heightPx: 2400, densityDpi: 420, refreshRateHz: 60, supportedRefreshRatesHz: [60] }
      }),
      execText: async (_id, cmd) => {
        if (cmd.includes('/proc/net/unix')) {
          return [
            `0000: 2 0 00010000 1 01 1 @webview_devtools_remote_${currentPid}`,
            '0000: 2 0 00010000 1 01 2 @webview_devtools_remote_7777', // debug build
            '0000: 2 0 00010000 1 01 3 @webview_devtools_remote_8888' // arbitrary release app -> MUST BE SKIPPED!
          ].join('\n');
        }
        if (cmd.includes('ps -A')) {
          return [
            'PID ARGS',
            `${currentPid} com.example.registered`,
            '7777 com.debug.unregistered',
            '8888 com.arbitrary.release'
          ].join('\n');
        }
        if (cmd.includes('dumpsys package com.debug.unregistered')) {
          return 'Package [com.debug.unregistered]\n  pkgFlags=[ DEBUGGABLE HAS_CODE ]';
        }
        if (cmd.includes('dumpsys package com.arbitrary.release')) {
          return 'Package [com.arbitrary.release]\n  pkgFlags=[ HAS_CODE ]';
        }
        return '';
      },
      forward: async (_id, local, remote) => {
        forwardsCreated.push(`${local}->${remote}`);
      },
      removeForward: async (_id, local) => {
        forwardsRemoved.push(local);
      },
      getInputMethodState: async () => ({ shown: softKeyboardShown, inputMethodId: 'latinime' })
    };

    const eventHandlers = new Set<(m: string, p: any) => void>();
    const closeHandlers = new Set<(reason: string) => void>();
    let terminateCalled = false;
    let terminateShouldFail = false;

    const fakeCdp: CdpClientConnection = {
      send: (async (method: string, params?: any) => {
        if (method === 'Runtime.enable') {
          // Replay buffered console log on attach
          for (const h of eventHandlers) {
            h('Runtime.consoleAPICalled', {
              type: 'warn',
              timestamp: 1700000000000,
              args: [{ type: 'string', value: 'attached-warning' }]
            });
          }
          return {};
        }
        if (method === 'Network.enable') {
          for (const h of eventHandlers) {
            h('Network.requestWillBeSent', {
              requestId: 'req-1',
              loaderId: 'L1',
              timestamp: 100,
              wallTime: 1700000000,
              type: 'Fetch',
              request: {
                url: 'https://api.example.com/orders',
                method: 'GET',
                headers: { Authorization: 'Bearer topsecret', Cookie: 'a=b', Accept: 'application/json' }
              }
            });
            h('Network.responseReceived', {
              requestId: 'req-1',
              timestamp: 100.05,
              type: 'Fetch',
              response: { status: 200, statusText: 'OK', headers: { 'Set-Cookie': 'x=1' }, mimeType: 'application/json' }
            });
            h('Network.loadingFinished', { requestId: 'req-1', timestamp: 100.06, encodedDataLength: 50 });
          }
          return {};
        }
        if (method === 'CSS.enable') {
          for (const h of eventHandlers) {
            h('CSS.styleSheetAdded', {
              header: { styleSheetId: 'ss-1', sourceURL: 'http://localhost:8100/app.css', origin: 'regular' }
            });
          }
          return {};
        }
        if (method === 'DOM.getDocument') {
          return { root: { nodeId: 1 } };
        }
        if (method === 'DOM.querySelector') {
          return { nodeId: 12 };
        }
        if (method === 'CSS.getMatchedStylesForNode') {
          return {
            matchedCSSRules: [
              {
                matchingSelectors: [0],
                rule: {
                  origin: 'regular',
                  styleSheetId: 'ss-1',
                  selectorList: { selectors: [{ text: '.form-input' }] },
                  style: { cssProperties: [{ name: 'overflow-y', value: 'auto' }] }
                }
              }
            ]
          };
        }
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression || '');
          if (expr.includes('while(true)')) {
            return await new Promise(() => undefined); // Hang until timeout + terminateExecution
          }
          if (expr.includes('querySelectorAll')) {
            return {
              result: {
                type: 'object',
                value: {
                  totalMatches: 1,
                  matches: [
                    {
                      tag: 'div',
                      id: 'scroll-box',
                      classes: Array.from({ length: 16 }, (_, i) => `c${i}`),
                      rect: { x: 0, y: 100, width: 390, height: 600, top: 100, right: 390, bottom: 700, left: 0 },
                      scrollTop: 140,
                      scrollHeight: 1400,
                      clientHeight: 600,
                      scrollLeft: 0,
                      scrollWidth: 390,
                      clientWidth: 390,
                      styles: { display: 'block', 'overflow-y': 'auto' }
                    }
                  ]
                }
              }
            };
          }
          if (expr.includes('document.documentElement')) {
            return {
              result: {
                type: 'object',
                value: {
                  found: true,
                  elements: [
                    {
                      depth: 0,
                      tag: 'input',
                      id: 'email',
                      classes: ['field'],
                      rect: { x: 16, y: 200, width: 350, height: 44, top: 200, right: 366, bottom: 244, left: 16 },
                      scrollTop: 0,
                      scrollHeight: 44,
                      clientHeight: 44,
                      scrollLeft: 0,
                      scrollWidth: 350,
                      clientWidth: 350,
                      canScroll: false,
                      styles: { display: 'block', 'overflow-y': 'visible' }
                    },
                    {
                      depth: 1,
                      tag: 'div',
                      id: 'scroll-box',
                      classes: ['content'],
                      rect: { x: 0, y: 100, width: 390, height: 600, top: 100, right: 390, bottom: 700, left: 0 },
                      scrollTop: 140,
                      scrollHeight: 1400,
                      clientHeight: 600,
                      scrollLeft: 0,
                      scrollWidth: 390,
                      clientWidth: 390,
                      canScroll: true,
                      styles: { display: 'block', 'overflow-y': 'auto' }
                    }
                  ]
                }
              }
            };
          }
          if (expr.includes('window.innerHeight')) {
            return {
              result: {
                type: 'object',
                value: {
                  hasFocus: true,
                  activeElement: {
                    tag: 'input',
                    id: 'email',
                    classes: ['field'],
                    type: 'email',
                    isContentEditable: false,
                    rect: { x: 0, y: 200, width: 300, height: 40, top: 200, right: 300, bottom: 240, left: 0 }
                  },
                  viewport: {
                    innerWidth: 412,
                    innerHeight: 892,
                    visualViewport: { width: 412, height: 520, offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1 },
                    keyboardInsetPx: 372
                  }
                }
              }
            };
          }
          return { result: { type: 'number', value: 42 } };
        }
        if (method === 'Runtime.terminateExecution') {
          terminateCalled = true;
          if (terminateShouldFail) throw new Error('Inspector transport dead');
          return {};
        }
        if (method === 'Page.captureScreenshot') {
          return { data: 'iVBORw0KGgo=' };
        }
        if (method === 'Page.navigate') {
          for (const h of eventHandlers) h('Page.loadEventFired', { timestamp: 101 });
          return { frameId: 'F1', loaderId: 'L2' };
        }
        return {};
      }) as CdpClientConnection['send'],
      onEvent: l => {
        eventHandlers.add(l);
        return () => eventHandlers.delete(l);
      },
      onClose: l => {
        closeHandlers.add(l);
        return () => closeHandlers.delete(l);
      },
      isOpen: () => true,
      close: () => {
        for (const h of closeHandlers) h('closed');
      }
    };

    const inspector = new WebViewInspectorService({
      adb,
      projects: {
        getProjects: () => [createFakeProject({ id: 'proj-reg', androidPackage: 'com.example.registered', mcpAllowSensitiveData: false })]
      },
      allocatePort: async () => ++allocatedPort,
      fetchJson: async url => {
        const portNum = Number(new URL(url).port);
        if (portNum === 19101) {
          return [
            {
              id: 'PAGE_REG',
              type: 'page',
              title: 'Registered App',
              url: 'http://localhost:8100/home',
              description: JSON.stringify({ attached: true, visible: true }),
              webSocketDebuggerUrl: 'ws://localhost/devtools/page/PAGE_REG'
            }
          ];
        }
        return [
          {
            id: 'PAGE_DBG',
            type: 'page',
            title: 'Debug Build',
            url: 'http://localhost:8100/debug',
            description: JSON.stringify({ attached: false, visible: false }),
            webSocketDebuggerUrl: 'ws://localhost/devtools/page/PAGE_DBG'
          }
        ];
      },
      connectCdp: async () => fakeCdp
    });

    // 1. Discover targets: arbitrary release app must NOT be forwarded
    const first = await inspector.listWebViews('PIXEL-1');
    expect(first.count).toBe(2);
    expect(first.webviews.map(w => w.packageName)).toEqual(['com.example.registered', 'com.debug.unregistered']);
    expect(first.skipped?.some(s => s.packageName === 'com.arbitrary.release')).toBe(true);
    expect(forwardsCreated).toHaveLength(2);

    // 2. Reuse forwards across calls when PID has not changed
    const second = await inspector.listWebViews('PIXEL-1');
    expect(second.count).toBe(2);
    expect(forwardsCreated).toHaveLength(2);

    // 3. Default target picks foreground app's visible page + redacts cookies/auth in webview_network
    const evalOk = await inspector.eval({ deviceId: 'PIXEL-1', expression: '21 * 2' });
    expect(evalOk['value']).toBe(42);

    // Restricted storage eval is blocked by safety limit
    await expect(inspector.eval({ deviceId: 'PIXEL-1', expression: 'document.cookie' })).rejects.toThrow(ValidationError);

    const consoleRes = await inspector.getConsole({ deviceId: 'PIXEL-1' });
    expect((consoleRes['entries'] as any[]).some(e => e.text === 'attached-warning')).toBe(true);

    const netRes = await inspector.getNetwork({ deviceId: 'PIXEL-1' });
    const reqs = netRes['requests'] as NetworkRequestEntry[];
    expect(reqs).toHaveLength(1);
    expect(reqs[0]!.headers?.Authorization).toBe(REDACTED_VALUE);
    expect(reqs[0]!.headers?.Cookie).toBe(REDACTED_VALUE);
    expect(reqs[0]!.responseHeaders?.['Set-Cookie']).toBe(REDACTED_VALUE);

    const focus = await inspector.focusState({ deviceId: 'PIXEL-1' });
    expect((focus['softKeyboard'] as any).shown).toBe(true);
    expect((focus['viewport'] as any).keyboardInsetPx).toBe(372);

    const queryRes = await inspector.query({ deviceId: 'PIXEL-1', selector: '#scroll-box' });
    const qMatches = queryRes['matches'] as any[];
    expect(qMatches[0].scrollTop).toBe(140);
    expect(qMatches[0].classesTruncated).toBe(true);
    expect(qMatches[0].classes).toHaveLength(12);

    const ancRes = await inspector.ancestors({ deviceId: 'PIXEL-1', selector: '#email' });
    expect((ancRes['elements'] as any[])[1].canScroll).toBe(true);

    const stylesRes = await inspector.matchedStyles({ deviceId: 'PIXEL-1', selector: '#email', property: 'overflow-y' });
    expect((stylesRes['winner'] as any).stylesheetUrl).toBe('http://localhost:8100/app.css');

    const fullNav = await inspector.navigate({ deviceId: 'PIXEL-1', url: 'http://localhost:8100/next' });
    expect(fullNav['mode']).toBe('full_load');
    expect(fullNav['loaded']).toBe(true);

    // 4. Eval timeout calls Runtime.terminateExecution; also fails cleanly if terminateExecution fails
    await expect(inspector.eval({ deviceId: 'PIXEL-1', expression: 'while(true){}', timeoutMs: 120 })).rejects.toThrow(
      /Runtime\.terminateExecution/
    );
    expect(terminateCalled).toBe(true);

    terminateShouldFail = true;
    await expect(inspector.eval({ deviceId: 'PIXEL-1', expression: 'while(true){}', timeoutMs: 120 })).rejects.toThrow(
      /Runtime\.terminateExecution failed/
    );

    // 5. App restart (pid change) cleans up old forward and allocates a new one
    currentPid = 9999;
    await inspector.listWebViews('PIXEL-1');
    expect(forwardsRemoved).toContain('tcp:19101');
    expect(forwardsCreated.some(f => f.endsWith('webview_devtools_remote_9999'))).toBe(true);

    // 6. Device disconnect cleans up remaining forwards
    deviceConnected = false;
    await expect(inspector.listWebViews('PIXEL-1')).rejects.toThrow();
    expect(inspector.getActiveForwardCount()).toBe(0);
    expect(inspector.getActiveSessionCount()).toBe(0);
  });

  it('supports desktop browser { projectId } inspection including webview_screenshot and spa navigation', async () => {
    const desktopCommands: Array<{ method: string; params: any }> = [];
    const desktopTarget: DesktopBrowserTarget = {
      projectId: 'proj-web',
      sendCommand: (async (method, params) => {
        desktopCommands.push({ method, params });
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression || '');
          if (expr.includes('getBoundingClientRect')) {
            return { result: { type: 'object', value: { found: true, x: 10, y: 20, width: 200, height: 80, scrollX: 0, scrollY: 50 } } };
          }
          if (expr.includes('history.pushState')) {
            return { result: { type: 'object', value: { mode: 'history_pushState', previousUrl: 'http://localhost:4200/', url: 'http://localhost:4200/orders', path: '/orders' } } };
          }
          return { result: { type: 'string', value: 'hello-desktop' } };
        }
        if (method === 'Page.captureScreenshot') {
          return { data: 'ZGVza3RvcA==' };
        }
        return {};
      }) as DesktopBrowserTarget['sendCommand'],
      onCdpEvent: () => () => undefined,
      getConsoleLogs: () => [{ id: 'c1', projectId: 'proj-web', timestamp: 1, level: 'error', source: 'console', text: 'boom' }],
      getNetworkRequests: () => [
        {
          id: 'n1',
          projectId: 'proj-web',
          name: 'api',
          url: 'http://localhost:4200/api',
          method: 'GET',
          status: 200,
          statusText: 'OK',
          type: 'fetch',
          sizeBytes: 10,
          transferredBytes: 10,
          timeMs: 4,
          startTimeOffsetMs: 0,
          timestamp: 1,
          headers: { Authorization: 'Bearer abc' }
        }
      ],
      getNetworkDetails: async id => ({ id, responseBody: '{}' }),
      getUrl: () => 'http://localhost:4200/'
    };

    const inspector = new WebViewInspectorService({
      adb: {
        requireReadyDevice: async id => makeFakeDevice(id),
        getDeviceState: async id => ({
          deviceId: id,
          foregroundPackage: '',
          foregroundActivity: '',
          orientation: 0,
          battery: { levelPercent: 100, temperatureCelsius: 25, charging: true },
          activeWindowBounds: [0, 0, 1080, 2400],
          display: { widthPx: 1080, heightPx: 2400, densityDpi: 420, refreshRateHz: 60, supportedRefreshRatesHz: [60] }
        }),
        execText: async () => '',
        forward: async () => {},
        removeForward: async () => {},
        getInputMethodState: async () => ({ shown: false })
      },
      desktop: { getTarget: async () => desktopTarget },
      projects: { getProjects: () => [createFakeProject({ id: 'proj-web', mcpAllowSensitiveData: true })] }
    });

    const shot = await inspector.screenshot({ projectId: 'proj-web', selector: '#card' });
    expect(shot.dataBase64).toBe('ZGVza3RvcA==');
    expect(shot.mimeType).toBe('image/png');
    expect(shot.metadata['source']).toBe('neemo_desktop_browser');
    expect(desktopCommands.some(c => c.method === 'Page.captureScreenshot' && c.params?.clip?.y === 70)).toBe(true);

    const nav = await inspector.navigate({ projectId: 'proj-web', path: '/orders' });
    expect(nav['mode']).toBe('history_pushState');
    expect(nav['path']).toBe('/orders');

    // Sensitive data opted-in for proj-web -> localStorage eval allowed & Authorization kept
    const lsEval = await inspector.eval({ projectId: 'proj-web', expression: 'localStorage.getItem("k")' });
    expect(lsEval['value']).toBe('hello-desktop');

    const net = await inspector.getNetwork({ projectId: 'proj-web' });
    expect((net['requests'] as NetworkRequestEntry[])[0]!.headers?.Authorization).toBe('Bearer abc');

    const cons = await inspector.getConsole({ projectId: 'proj-web' });
    expect((cons['entries'] as any[])[0]!.text).toBe('boom');
  });
});

describe('agent cursor on the desktop browser', () => {
  it('points at the element centre before clicking, and a pointer failure never fails the click', async () => {
    const calls: string[] = [];
    const desktopTarget: DesktopBrowserTarget = {
      projectId: 'proj-web',
      sendCommand: (async (_method: string, params?: Record<string, unknown>) => {
        const expr = String(params?.['expression'] ?? '');
        if (expr.includes('dispatchEvent')) {
          calls.push('click');
          return { result: { value: { found: true, element: { tag: 'button', id: 'go', classes: [], text: 'Go', rect: null } } } };
        }
        calls.push('locate');
        return { result: { value: { x: 50, y: 70, label: 'Go', secret: false } } };
      }) as DesktopBrowserTarget['sendCommand'],
      onCdpEvent: () => () => undefined,
      getConsoleLogs: () => [],
      getNetworkRequests: () => [],
      getNetworkDetails: async () => null,
      getUrl: () => 'http://localhost:3000/',
      pointAt: async ({ x, y, action, agent, message }) => {
        calls.push(`point ${x},${y} ${action} ${agent} ${message}`);
        throw new Error('window gone');
      }
    };
    const inspector = new WebViewInspectorService({
      adb: {} as WebViewAdbDriver,
      desktop: { getTarget: async () => desktopTarget }
    });

    await expect(inspector.click({ projectId: 'proj-web', selector: '#go', agentName: 'claude-code' })).resolves.toMatchObject({ clicked: true });
    expect(calls).toEqual(['locate', 'point 50,70 click claude-code Clicking “Go”', 'click']);
  });
});

describe('desktop browser CDP calls that never answer', () => {
  it('webview_wait_for still gives up at its timeout (page paused / showing a dialog)', async () => {
    const desktopTarget: DesktopBrowserTarget = {
      projectId: 'proj-web',
      sendCommand: (() => new Promise(() => undefined)) as DesktopBrowserTarget['sendCommand'],
      onCdpEvent: () => () => undefined,
      getConsoleLogs: () => [],
      getNetworkRequests: () => [],
      getNetworkDetails: async () => null,
      getUrl: () => 'http://localhost:3000/'
    };
    const inspector = new WebViewInspectorService({ adb: {} as WebViewAdbDriver, desktop: { getTarget: async () => desktopTarget } });
    const started = Date.now();
    await expect(inspector.waitFor({ projectId: 'proj-web', selector: '#x', timeoutMs: 300 })).rejects.toThrow(/Timed out/);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe('agentActivityText (agent cursor bubble)', () => {
  it('prefers the agent intent, else describes the action and element, and never shows secret input', () => {
    expect(agentActivityText({ action: 'click', intent: '  Opening   settings ', label: 'Gear' })).toBe('Opening settings');
    expect(agentActivityText({ action: 'click', label: 'Sign in' })).toBe('Clicking “Sign in”');
    expect(agentActivityText({ action: 'click' })).toBe('Clicking');
    expect(agentActivityText({ action: 'type', label: 'Email', text: 'alice@example.com' })).toBe('Typing “alice@example.com” into Email');
    expect(agentActivityText({ action: 'type', label: 'Password', text: 'hunter2', secret: true })).toBe('Typing •••••• into Password');
    expect(agentActivityText({ action: 'type', label: 'Notes', text: 'x'.repeat(50) })).toBe(`Typing “${'x'.repeat(29)}…” into Notes`);
    expect(agentActivityText({ action: 'click', intent: 'y'.repeat(100) })).toHaveLength(80);
  });
});

describe('agent cursor for every browser action', () => {
  it('describes navigate, eval and reload, with the agent intent still winning', () => {
    expect(agentActivityText({ action: 'navigate', label: '/settings' })).toBe('Opening /settings');
    expect(agentActivityText({ action: 'navigate' })).toBe('Opening a page');
    expect(agentActivityText({ action: 'eval' })).toBe('Running a script on the page');
    expect(agentActivityText({ action: 'eval', intent: 'Reading the cart total' })).toBe('Reading the cart total');
    expect(agentActivityText({ action: 'reload' })).toBe('Reloading the page');
  });

  it('glides short hops quickly and caps long ones', () => {
    expect(agentGlideMs(undefined, 500, 500)).toBe(160);
    expect(agentGlideMs({ x: 100, y: 100 }, 100, 100)).toBe(160);
    expect(agentGlideMs({ x: 0, y: 0 }, 300, 400)).toBe(335); // 500 px
    expect(agentGlideMs({ x: 0, y: 0 }, 2000, 0)).toBe(420);
  });

  it('shows the cursor before navigate and eval run on the desktop browser', async () => {
    const calls: string[] = [];
    const desktopTarget: DesktopBrowserTarget = {
      projectId: 'proj-web',
      sendCommand: (async (method: string) => {
        calls.push(method);
        if (method === 'Page.navigate') return { frameId: 'f' };
        return { result: { value: 42 } };
      }) as DesktopBrowserTarget['sendCommand'],
      onCdpEvent: listener => { setTimeout(() => listener('Page.loadEventFired', {}), 5); return () => undefined; },
      getConsoleLogs: () => [],
      getNetworkRequests: () => [],
      getNetworkDetails: async () => null,
      getUrl: () => 'http://localhost:3000/',
      pointAt: async ({ x, action, agent, message }) => { calls.push(`point ${action} ${agent} ${message} x=${x}`); }
    };
    const inspector = new WebViewInspectorService({ adb: {} as WebViewAdbDriver, desktop: { getTarget: async () => desktopTarget } });

    await inspector.eval({ projectId: 'proj-web', expression: '1+1', agentName: 'claude-code' });
    await inspector.navigate({ projectId: 'proj-web', url: 'http://localhost:3000/about', agentName: 'claude-code' });
    expect(calls.filter(c => c.startsWith('point'))).toEqual([
      'point eval claude-code Running a script on the page x=undefined',
      'point navigate claude-code Opening http://localhost:3000/about x=undefined'
    ]);
    expect(calls.indexOf('point eval claude-code Running a script on the page x=undefined')).toBeLessThan(calls.indexOf('Runtime.evaluate'));
  });

  it('uses trusted CDP Input.dispatchMouseEvent when desktop target supports native input (selector & coordinates)', async () => {
    const events: string[] = [];
    const desktopTarget: DesktopBrowserTarget = {
      projectId: 'proj-web',
      supportsNativeInput: true,
      sendCommand: (async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.['expression'] ?? '');
          expect(expr).not.toContain('dispatchEvent');
          if (!expr.includes('zeroSize')) {
            events.push('probe-coords');
            return { result: { value: { label: 'Canvas', secret: false, element: { tag: 'canvas', id: 'cv', classes: [], text: '' } } } };
          }
          events.push('locate-selector');
          return {
            result: {
              value: {
                found: true,
                x: 120,
                y: 240,
                label: 'Submit',
                secret: false,
                element: { tag: 'button', id: 'submit', classes: [], text: 'Submit' }
              }
            }
          };
        }
        if (method === 'Input.dispatchMouseEvent') {
          events.push(`cdp:${params?.['type']}@${params?.['x']},${params?.['y']}`);
          return {};
        }
        return {};
      }) as DesktopBrowserTarget['sendCommand'],
      onCdpEvent: () => () => undefined,
      getConsoleLogs: () => [],
      getNetworkRequests: () => [],
      getNetworkDetails: async () => null,
      getUrl: () => 'http://localhost:3000/',
      pointAt: async ({ x, y, action }) => {
        events.push(`point:${action}@${x},${y}`);
      }
    };
    const inspector = new WebViewInspectorService({ adb: {} as WebViewAdbDriver, desktop: { getTarget: async () => desktopTarget } });

    const r1 = await inspector.click({ projectId: 'proj-web', selector: '#submit', agentName: 'claude-code' });
    expect(r1['clicked']).toBe(true);
    expect(r1['trustedInput']).toBe(true);
    expect(events).toEqual([
      'locate-selector',
      'point:click@120,240',
      'cdp:mouseMoved@120,240',
      'cdp:mousePressed@120,240',
      'cdp:mouseReleased@120,240'
    ]);

    events.length = 0;
    const r2 = await inspector.click({ projectId: 'proj-web', x: 300, y: 150, agentName: 'claude-code' });
    expect(r2['clicked']).toBe(true);
    expect(r2['trustedInput']).toBe(true);
    expect(events).toEqual([
      'probe-coords',
      'point:click@300,150',
      'cdp:mouseMoved@300,150',
      'cdp:mousePressed@300,150',
      'cdp:mouseReleased@300,150'
    ]);

    await expect(inspector.click({ projectId: 'proj-web' })).rejects.toThrow(/selector|coordinates/i);
  });

  it('glides cursor for scroll and dispatches mouseWheel on desktop browser', async () => {
    const trace: string[] = [];
    const desktopTarget: DesktopBrowserTarget = {
      projectId: 'proj-web',
      supportsNativeInput: true,
      sendCommand: (async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.['expression'] ?? '');
          if (expr.includes('allowFallback')) {
            trace.push('commit-scroll');
            return { result: { value: { scrollTop: 400, scrollLeft: 0, scrollHeight: 2000, clientHeight: 800, movedByY: 400, movedByX: 0, usedFallback: false } } };
          }
          trace.push('prepare-scroll');
          return { result: { value: { found: true, px: 500, py: 360, label: 'Orders', before: { scrollTop: 0, scrollLeft: 0 } } } };
        }
        if (method === 'Input.dispatchMouseEvent') {
          trace.push(`wheel:${params?.['deltaX']},${params?.['deltaY']}@${params?.['x']},${params?.['y']}`);
          return {};
        }
        return {};
      }) as DesktopBrowserTarget['sendCommand'],
      onCdpEvent: () => () => undefined,
      getConsoleLogs: () => [],
      getNetworkRequests: () => [],
      getNetworkDetails: async () => null,
      getUrl: () => 'http://localhost:3000/',
      pointAt: async ({ x, y, action, message }) => {
        trace.push(`point:${action}@${x},${y}:${message}`);
      }
    };
    const inspector = new WebViewInspectorService({ adb: {} as WebViewAdbDriver, desktop: { getTarget: async () => desktopTarget } });

    const scrolled = await inspector.scroll({ projectId: 'proj-web', selector: '.orders-list', direction: 'down', amount: 400, agentName: 'claude-code' });
    expect(scrolled['scrolled']).toBe(true);
    expect(scrolled['deltaY']).toBe(400);
    expect(trace).toEqual([
      'prepare-scroll',
      'point:scroll@500,360:Scrolling “Orders” down',
      'wheel:0,400@500,360',
      'commit-scroll'
    ]);
    expect(agentActivityText({ action: 'scroll', direction: 'up' })).toBe('Scrolling up');
  });

  it('uses capturePageFast immediately when desktop browser window is minimized', async () => {
    let cdpScreenshotCalled = false;
    const desktopTarget: DesktopBrowserTarget = {
      projectId: 'proj-web',
      supportsNativeInput: true,
      isMinimized: () => true,
      capturePageFast: async opts => {
        expect(opts?.format).toBe('jpeg');
        return { dataBase64: 'ZmFzdA==', mimeType: 'image/jpeg', widthPx: 1000, heightPx: 700 };
      },
      sendCommand: (async (method: string) => {
        if (method === 'Page.captureScreenshot') cdpScreenshotCalled = true;
        return {};
      }) as DesktopBrowserTarget['sendCommand'],
      onCdpEvent: () => () => undefined,
      getConsoleLogs: () => [],
      getNetworkRequests: () => [],
      getNetworkDetails: async () => null,
      getUrl: () => 'http://localhost:3000/'
    };
    const inspector = new WebViewInspectorService({ adb: {} as WebViewAdbDriver, desktop: { getTarget: async () => desktopTarget } });

    const shot = await inspector.screenshot({ projectId: 'proj-web', format: 'jpeg', quality: 78 });
    expect(cdpScreenshotCalled).toBe(false);
    expect(shot.dataBase64).toBe('ZmFzdA==');
    expect(shot.mimeType).toBe('image/jpeg');
    expect(shot.metadata['captureMode']).toBe('fast_page_minimized');
  });
});
