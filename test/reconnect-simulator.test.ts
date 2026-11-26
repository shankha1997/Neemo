import { describe, it, expect, afterAll } from 'vitest';
import http from 'http';
import { ChromiumBrowserManager, probeUrl, isLocalHost } from '../src/main/services/chromium-browser';

describe('Neemo browser — reconnect support', () => {
  let server: http.Server | null = null;

  afterAll(() => {
    server?.close();
  });

  it('probeUrl reports whether a dev server answers HTTP', async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(503);
      res.end('compiling');
    });
    await new Promise<void>(resolve => server!.listen(49310, '127.0.0.1', resolve));

    // Any HTTP answer (even 503 while compiling) means the server is back.
    expect(await probeUrl('http://127.0.0.1:49310/dashboard')).toBe(true);
    expect(await probeUrl('http://127.0.0.1:49311/')).toBe(false);
    expect(await probeUrl('not a url')).toBe(false);
    expect(await probeUrl('chrome-error://chromewebdata/')).toBe(false);
  });

  it('recognises loopback hosts', () => {
    expect(isLocalHost('localhost')).toBe(true);
    expect(isLocalHost('127.0.0.1')).toBe(true);
    expect(isLocalHost('[::1]')).toBe(true);
    expect(isLocalHost('app.localhost')).toBe(true);
    expect(isLocalHost('example.com')).toBe(false);
  });

  it('commands to a project without an open browser are safe no-ops', () => {
    expect(() => ChromiumBrowserManager.notifyProjectRebuilt('missing')).not.toThrow();
    expect(() => ChromiumBrowserManager.reloadBrowser('missing')).not.toThrow();
    expect(ChromiumBrowserManager.isBrowserOpen('missing')).toBe(false);
    expect(ChromiumBrowserManager.getSessions()).toEqual([]);
  });
});
