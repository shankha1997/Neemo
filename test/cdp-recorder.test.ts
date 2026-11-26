import { describe, it, expect } from 'vitest';
import {
  CdpSessionRecorder,
  RecorderSink,
  computeTiming,
  formatConsoleArgs,
  mapResourceType
} from '../src/main/services/cdp-recorder';
import { ConsoleEntry, NetworkEntryDetails, NetworkRequestEntry, PageLoadInfo } from '../src/shared/types';
import { generateCurlBash } from '../src/shared/curl-generator';

function setup(responses: Record<string, (params: any) => any> = {}) {
  const entries = new Map<string, NetworkRequestEntry>();
  const details = new Map<string, Partial<NetworkEntryDetails>>();
  const consoleEntries: ConsoleEntry[] = [];
  const loads: PageLoadInfo[] = [];
  const calls: Array<{ method: string; params: any }> = [];
  const sink: RecorderSink = {
    upsertRequest: e => entries.set(e.id, e),
    setDetails: (_p, id, patch) => details.set(id, { ...(details.get(id) || {}), ...patch }),
    appendFrame: () => undefined,
    addConsole: e => consoleEntries.push(e),
    pageLoad: info => loads.push(info)
  };
  const send = async (method: string, params?: any) => {
    calls.push({ method, params });
    const handler = responses[method];
    if (handler) return handler(params);
    return {};
  };
  const recorder = new CdpSessionRecorder('p1', send, sink);
  const flush = () => new Promise(r => setTimeout(r, 0));
  return { recorder, entries, details, consoleEntries, loads, calls, flush };
}

const T0 = 1000; // monotonic seconds
const WALL = 1_762_000_000; // epoch seconds

describe('CDP recorder — network', () => {
  it('captures the exact wire headers, cookie, body and response of a fetch call', async () => {
    const responseBody = '{"data":[{"id":7,"name":"Ada"}]}';
    const { recorder, entries, details, flush } = setup({
      'Network.getResponseBody': () => ({ body: responseBody, base64Encoded: false })
    });

    // ExtraInfo can arrive BEFORE requestWillBeSent.
    recorder.handle('Network.requestWillBeSentExtraInfo', {
      requestId: '42.1',
      headers: {
        ':authority': 'api.example.com',
        ':method': 'POST',
        ':path': '/v1/users?page=2',
        ':scheme': 'https',
        accept: 'application/json, text/plain, */*',
        'accept-encoding': 'gzip, deflate, br',
        authorization: 'Bearer abc.def',
        'content-type': 'application/json',
        'content-length': '24',
        cookie: 'session=xyz; theme=dark',
        origin: 'http://localhost:4200'
      }
    });
    recorder.handle('Network.requestWillBeSent', {
      requestId: '42.1',
      loaderId: 'L1',
      documentURL: 'http://localhost:4200/',
      request: {
        url: 'https://api.example.com/v1/users?page=2',
        method: 'POST',
        headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json' },
        postData: '{"filter":{"q":"it\'s"}}',
        hasPostData: true,
        referrerPolicy: 'strict-origin-when-cross-origin'
      },
      timestamp: T0,
      wallTime: WALL,
      initiator: {
        type: 'script',
        stack: { callFrames: [{ functionName: 'loadUsers', url: 'http://localhost:4200/main.js', lineNumber: 120, columnNumber: 4 }] }
      },
      type: 'Fetch',
      frameId: 'F1'
    });
    recorder.handle('Network.responseReceived', {
      requestId: '42.1',
      timestamp: T0 + 0.08,
      type: 'Fetch',
      response: {
        url: 'https://api.example.com/v1/users?page=2',
        status: 200,
        statusText: '',
        headers: { 'content-type': 'application/json' },
        mimeType: 'application/json',
        protocol: 'h2',
        remoteIPAddress: '93.184.216.34',
        remotePort: 443,
        timing: {
          requestTime: T0 + 0.002,
          dnsStart: 1,
          dnsEnd: 5,
          connectStart: 5,
          connectEnd: 30,
          sslStart: 12,
          sslEnd: 30,
          sendStart: 31,
          sendEnd: 32,
          receiveHeadersStart: 70,
          receiveHeadersEnd: 75
        }
      }
    });
    recorder.handle('Network.responseReceivedExtraInfo', {
      requestId: '42.1',
      statusCode: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'set-cookie': 'a=1\nb=2' }
    });
    recorder.handle('Network.dataReceived', { requestId: '42.1', dataLength: responseBody.length, encodedDataLength: 40 });
    recorder.handle('Network.loadingFinished', { requestId: '42.1', timestamp: T0 + 0.1, encodedDataLength: 312 });
    await flush();

    const e = entries.get('p1:42.1:0')!;
    expect(e.status).toBe(200);
    expect(e.statusText).toBe('OK'); // filled in for HTTP/2
    expect(e.type).toBe('fetch');
    expect(e.headers?.cookie).toBe('session=xyz; theme=dark');
    expect(e.headers?.authorization).toBe('Bearer abc.def');
    expect(e.responseHeaders?.['set-cookie']).toBe('a=1\nb=2');
    expect(e.remoteAddress).toBe('93.184.216.34:443');
    expect(e.transferredBytes).toBe(312);
    expect(e.sizeBytes).toBe(responseBody.length);
    expect(e.timeMs).toBeCloseTo(100, 0);
    expect(e.timestamp).toBe(WALL * 1000);
    expect(e.initiator).toBe('main.js:121');
    expect(e.timing?.dns).toBe(4);
    expect(e.timing?.ssl).toBe(18);
    expect(e.timing?.waitingTTFB).toBe(38);

    const d = details.get('p1:42.1:0')!;
    expect(d.requestBody).toBe('{"filter":{"q":"it\'s"}}');
    expect(d.responseBody).toBe(responseBody);

    // The generated cURL replays the request byte-for-byte.
    const curl = generateCurlBash({ ...e, requestBody: d.requestBody });
    expect(curl).toContain("curl 'https://api.example.com/v1/users?page=2'");
    expect(curl).toContain("-H 'cookie: session=xyz; theme=dark'");
    expect(curl).toContain("-H 'authorization: Bearer abc.def'");
    expect(curl).toContain(`--data-raw '{"filter":{"q":"it'\\''s"}}'`);
    expect(curl).not.toContain(':authority');
    expect(curl).not.toContain('accept-encoding');
    expect(curl).not.toContain('content-length');
    expect(curl).not.toContain('-X'); // POST is inferred from --data-raw
  });

  it('records each hop of a redirect chain separately', () => {
    const { recorder, entries } = setup();
    recorder.handle('Network.requestWillBeSent', {
      requestId: 'nav',
      loaderId: 'nav',
      request: { url: 'http://localhost:4200/login', method: 'GET', headers: {} },
      timestamp: T0,
      wallTime: WALL,
      type: 'Document',
      frameId: 'main'
    });
    recorder.handle('Network.responseReceivedExtraInfo', {
      requestId: 'nav',
      statusCode: 302,
      headers: { location: '/dashboard' }
    });
    recorder.handle('Network.requestWillBeSent', {
      requestId: 'nav',
      loaderId: 'nav',
      request: { url: 'http://localhost:4200/dashboard', method: 'GET', headers: {} },
      redirectResponse: { status: 302, statusText: 'Found', headers: { Location: '/dashboard' }, mimeType: '', encodedDataLength: 120 },
      timestamp: T0 + 0.02,
      wallTime: WALL + 0.02,
      type: 'Document',
      frameId: 'main'
    });
    recorder.handle('Network.responseReceived', {
      requestId: 'nav',
      timestamp: T0 + 0.05,
      type: 'Document',
      response: { status: 200, statusText: 'OK', headers: { 'content-type': 'text/html' }, mimeType: 'text/html' }
    });
    recorder.handle('Network.loadingFinished', { requestId: 'nav', timestamp: T0 + 0.06, encodedDataLength: 900 });

    const first = entries.get('p1:nav:0')!;
    const second = entries.get('p1:nav:1')!;
    expect(first.status).toBe(302);
    expect(first.responseHeaders?.location).toBe('/dashboard');
    expect(first.finished).toBe(true);
    expect(second.url).toBe('http://localhost:4200/dashboard');
    expect(second.status).toBe(200);
    expect(second.initiator).toBe('Redirect');
    expect(second.loadId).toBe(first.loadId);
  });

  it('marks failed and CORS-blocked requests without inventing a status', () => {
    const { recorder, entries } = setup();
    recorder.handle('Network.requestWillBeSent', {
      requestId: 'c1',
      loaderId: 'L',
      request: { url: 'https://api.other.com/x', method: 'GET', headers: {} },
      timestamp: T0,
      wallTime: WALL,
      type: 'XHR'
    });
    recorder.handle('Network.loadingFailed', {
      requestId: 'c1',
      timestamp: T0 + 0.01,
      type: 'XHR',
      errorText: 'net::ERR_FAILED',
      canceled: false,
      corsErrorStatus: { corsError: 'MissingAllowOriginHeader', failedParameter: '' }
    });
    const e = entries.get('p1:c1:0')!;
    expect(e.status).toBe(0);
    expect(e.failed).toBe(true);
    expect(e.statusText).toBe('CORS error');
    expect(e.errorText).toBe('net::ERR_FAILED');
    expect(e.blockedReason).toBe('MissingAllowOriginHeader');
  });

  // Recorded from Chromium 130: a fetch the page aborts after the headers came
  // in (Angular withFetch teardown, switchMap). Chrome DevTools shows "200".
  it('keeps the status of a request the page canceled after the response arrived', async () => {
    const { recorder, entries, details, flush } = setup({
      'Network.getResponseBody': () => ({ body: '{"items":[1,2,3]}', base64Encoded: false })
    });
    const sent = (requestId: string) =>
      recorder.handle('Network.requestWillBeSent', {
        requestId,
        loaderId: 'L',
        request: { url: `https://3svb380f-5290.inc1.devtunnels.ms/api/Navigation/GetUserApplicableMenu?${requestId}`, method: 'POST', headers: {} },
        timestamp: T0,
        wallTime: WALL,
        type: 'Fetch'
      });

    sent('a1');
    recorder.handle('Network.responseReceived', {
      requestId: 'a1',
      type: 'Fetch',
      timestamp: T0 + 0.4,
      response: { url: 'x', status: 200, statusText: '', mimeType: 'application/json', headers: { 'content-type': 'application/json' } }
    });
    recorder.handle('Network.dataReceived', { requestId: 'a1', timestamp: T0 + 0.5, dataLength: 15360, encodedDataLength: 4100 });
    recorder.handle('Network.loadingFailed', { requestId: 'a1', timestamp: T0 + 0.83, type: 'Fetch', errorText: 'net::ERR_ABORTED', canceled: true });
    await flush();

    const done = entries.get('p1:a1:0')!;
    expect(done.status).toBe(200);
    expect(done.statusText).toBe('OK');
    expect(done.failed).toBeFalsy();
    expect(done.canceled).toBe(true);
    expect(done.errorText).toBe('net::ERR_ABORTED');
    expect(done.finished).toBe(true);
    expect(done.timeMs).toBe(830);
    expect(done.sizeBytes).toBe(15360);
    expect(done.transferredBytes).toBe(4100);
    expect(details.get('p1:a1:0')?.responseBody).toBe('{"items":[1,2,3]}');

    // Canceled before any response: still "(canceled)", as in Chrome.
    sent('a2');
    recorder.handle('Network.loadingFailed', { requestId: 'a2', timestamp: T0 + 0.006, type: 'Fetch', errorText: 'net::ERR_ABORTED', canceled: true });
    const early = entries.get('p1:a2:0')!;
    expect(early.status).toBe(0);
    expect(early.failed).toBe(true);
    expect(early.statusText).toBe('(canceled)');
  });

  it('says why there is no body when Chromium dropped it after a late cancel', async () => {
    const { recorder, details, flush } = setup({
      'Network.getResponseBody': () => Promise.reject(new Error('No data found for resource with given identifier'))
    });
    recorder.handle('Network.requestWillBeSent', {
      requestId: 'b1',
      loaderId: 'L',
      request: { url: 'https://api.example.com/list', method: 'GET', headers: {} },
      timestamp: T0,
      wallTime: WALL,
      type: 'XHR'
    });
    recorder.handle('Network.responseReceived', { requestId: 'b1', type: 'XHR', response: { status: 200, mimeType: 'application/json', headers: {} } });
    recorder.handle('Network.loadingFailed', { requestId: 'b1', timestamp: T0 + 0.1, type: 'XHR', errorText: 'net::ERR_ABORTED', canceled: true });
    await flush();
    expect(details.get('p1:b1:0')?.responseBodyError).toMatch(/canceled this request before its response finished/);
  });

  it('fetches large request bodies that Chromium did not inline', async () => {
    const big = 'x'.repeat(100);
    const { recorder, details, calls, flush } = setup({
      'Network.getRequestPostData': () => ({ postData: big })
    });
    recorder.handle('Network.requestWillBeSent', {
      requestId: 'u1',
      loaderId: 'L',
      request: { url: 'http://localhost:5000/upload', method: 'PUT', headers: {}, hasPostData: true },
      timestamp: T0,
      wallTime: WALL,
      type: 'Fetch'
    });
    await flush();
    expect(calls.some(c => c.method === 'Network.getRequestPostData' && c.params.requestId === 'u1')).toBe(true);
    expect(details.get('p1:u1:0')?.requestBody).toBe(big);
  });

  it('starts a new page load on main-frame navigations', () => {
    const { recorder, entries, loads } = setup();
    const nav = (id: string, t: number) =>
      recorder.handle('Network.requestWillBeSent', {
        requestId: id,
        loaderId: id,
        request: { url: `http://localhost:4200/${id}`, method: 'GET', headers: {} },
        timestamp: t,
        wallTime: WALL + t,
        type: 'Document',
        frameId: 'main'
      });
    nav('one', T0);
    recorder.handle('Network.requestWillBeSent', {
      requestId: 's1',
      loaderId: 'one',
      request: { url: 'http://localhost:4200/main.js', method: 'GET', headers: {} },
      timestamp: T0 + 0.25,
      wallTime: WALL + 0.25,
      type: 'Script',
      frameId: 'main'
    });
    nav('two', T0 + 5);
    expect(loads.map(l => l.loadId)).toEqual([1, 2]);
    expect(entries.get('p1:s1:0')?.startTimeOffsetMs).toBe(250);
    expect(entries.get('p1:s1:0')?.loadId).toBe(1);
    expect(entries.get('p1:two:0')?.loadId).toBe(2);
  });

  it('confirms navigations via Page.frameNavigated when frame ids change', () => {
    const { recorder, entries, loads } = setup();
    // Main frame known as "old"; the navigation request reports a new frame id
    // (Chromium swapped the renderer), so it is attributed on frameNavigated.
    recorder.handle('Page.frameNavigated', { frame: { id: 'old', url: 'about:blank', loaderId: 'L0' } });
    recorder.handle('Network.requestWillBeSent', {
      requestId: 'NAV2',
      loaderId: 'NAV2',
      request: { url: 'http://localhost:4200/', method: 'GET', headers: {} },
      timestamp: T0,
      wallTime: WALL,
      type: 'Document',
      frameId: 'new'
    });
    expect(loads).toHaveLength(0);
    recorder.handle('Page.frameNavigated', { frame: { id: 'new', url: 'http://localhost:4200/', loaderId: 'NAV2' } });
    expect(loads.map(l => l.loadId)).toEqual([1]);
    expect(entries.get('p1:NAV2:0')?.loadId).toBe(1);

    recorder.handle('Network.requestWillBeSent', {
      requestId: 'img',
      loaderId: 'NAV2',
      request: { url: 'http://localhost:4200/logo.svg', method: 'GET', headers: {} },
      timestamp: T0 + 0.1,
      wallTime: WALL + 0.1,
      type: 'Image',
      frameId: 'new'
    });
    expect(entries.get('p1:img:0')?.loadId).toBe(1);
    expect(entries.get('p1:img:0')?.startTimeOffsetMs).toBe(100);
  });

  it('keeps load ids increasing and console ids unique across re-attached recorders', () => {
    let counter = 0;
    const allocate = () => ++counter;
    const a = setup();
    const r1 = new CdpSessionRecorder('p1', async () => ({}), {
      upsertRequest: () => undefined,
      setDetails: () => undefined,
      appendFrame: () => undefined,
      addConsole: e => a.consoleEntries.push(e),
      pageLoad: () => undefined
    }, { allocateLoadId: allocate });
    const r2 = new CdpSessionRecorder('p1', async () => ({}), {
      upsertRequest: () => undefined,
      setDetails: () => undefined,
      appendFrame: () => undefined,
      addConsole: e => a.consoleEntries.push(e),
      pageLoad: () => undefined
    }, { allocateLoadId: allocate, initialLoadId: 1 });
    const nav = (r: CdpSessionRecorder, id: string) => {
      r.handle('Page.frameNavigated', { frame: { id: 'main', url: 'about:blank' } });
      r.handle('Network.requestWillBeSent', { requestId: id, loaderId: id, request: { url: 'http://x/', method: 'GET', headers: {} }, timestamp: T0, wallTime: WALL, type: 'Document', frameId: 'main' });
      r.handle('Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: id }], timestamp: WALL * 1000 });
    };
    nav(r1, 'a');
    nav(r2, 'b');
    expect(r1.currentLoadId).toBe(1);
    expect(r2.currentLoadId).toBe(2);
    const ids = a.consoleEntries.map(e => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('maps Chromium resource types', () => {
    expect(mapResourceType('XHR', 'x')).toBe('fetch');
    expect(mapResourceType('Preflight', 'x')).toBe('fetch');
    expect(mapResourceType('Script', 'x')).toBe('js');
    expect(mapResourceType('Other', 'http://x/app.wasm')).toBe('wasm');
  });

  it('computes timing phases from ResourceTiming', () => {
    const t = computeTiming(
      { requestTime: 10.001, dnsStart: -1, connectStart: -1, sslStart: -1, sendStart: 2, sendEnd: 3, receiveHeadersEnd: 50 },
      10,
      10.081
    )!;
    expect(t.queueing).toBe(1);
    expect(t.stalled).toBe(2);
    expect(t.dns).toBeUndefined();
    expect(t.requestSent).toBe(1);
    expect(t.waitingTTFB).toBe(47);
    expect(t.contentDownload).toBe(30);
  });
});

describe('CDP recorder — console', () => {
  it('formats console arguments like DevTools', () => {
    expect(
      formatConsoleArgs([
        { type: 'string', value: 'User %s has %d items %c(styled)' },
        { type: 'string', value: 'ada' },
        { type: 'number', value: 3.7 },
        { type: 'string', value: 'color: red' }
      ])
    ).toBe('User ada has 3 items (styled)');

    expect(
      formatConsoleArgs([
        { type: 'string', value: 'payload' },
        {
          type: 'object',
          preview: {
            type: 'object',
            description: 'Object',
            overflow: false,
            properties: [
              { name: 'id', type: 'number', value: '7' },
              { name: 'name', type: 'string', value: 'Ada' },
              { name: 'tags', type: 'object', subtype: 'array', value: 'Array(2)' }
            ]
          }
        }
      ])
    ).toBe("payload {id: 7, name: 'Ada', tags: Array(2)}");
  });

  it('records console calls, uncaught exceptions and browser log entries', () => {
    const { recorder, consoleEntries } = setup();
    recorder.handle('Runtime.consoleAPICalled', {
      type: 'error',
      args: [{ type: 'string', value: 'Failed to save' }],
      timestamp: WALL * 1000,
      stackTrace: { callFrames: [{ functionName: 'save', url: 'http://localhost:4200/main.js', lineNumber: 9, columnNumber: 1 }] }
    });
    recorder.handle('Runtime.exceptionThrown', {
      timestamp: WALL * 1000,
      exceptionDetails: {
        text: 'Uncaught',
        lineNumber: 4,
        columnNumber: 10,
        url: 'http://localhost:4200/main.js',
        exception: { type: 'object', subtype: 'error', description: "TypeError: Cannot read properties of undefined (reading 'x')\n    at foo (main.js:5:11)" }
      }
    });
    recorder.handle('Log.entryAdded', {
      entry: {
        source: 'network',
        level: 'error',
        text: 'Failed to load resource: the server responded with a status of 404 (Not Found)',
        timestamp: WALL * 1000,
        url: 'http://localhost:4200/missing.png'
      }
    });

    expect(consoleEntries).toHaveLength(3);
    expect(consoleEntries[0]).toMatchObject({ level: 'error', source: 'console', text: 'Failed to save', lineNumber: 10 });
    expect(consoleEntries[0].stack).toContain('at save (http://localhost:4200/main.js:10:2)');
    expect(consoleEntries[1].text).toBe("Uncaught TypeError: Cannot read properties of undefined (reading 'x')");
    expect(consoleEntries[1].stack).toContain('at foo');
    expect(consoleEntries[2]).toMatchObject({ level: 'error', source: 'network', url: 'http://localhost:4200/missing.png' });
  });
});
