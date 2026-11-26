import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readDevServerOutput, ReloadWatchdog, announcedPorts } from '../src/main/services/dev-reload';

describe('readDevServerOutput', () => {
  it('spots a full reload from the Angular dev server', () => {
    const out = 'Application bundle generation complete. [1.204 seconds]\n\nPage reload sent to client(s).\n';
    expect(readDevServerOutput(out)).toEqual({ rebuilt: true, fullReload: true });
  });

  it('treats Angular hot updates as a rebuild without a full reload', () => {
    expect(readDevServerOutput('Component update sent to client(s).')).toEqual({ rebuilt: false, fullReload: false });
    expect(readDevServerOutput('Stylesheet update sent to client(s).').fullReload).toBe(false);
    expect(readDevServerOutput('Application bundle generation complete. [0.5 seconds]').fullReload).toBe(false);
  });

  it('spots Vite full reloads, with and without the Vite 6 environment tag', () => {
    expect(readDevServerOutput('12:01:02 PM [vite] page reload src/main.ts')).toEqual({ rebuilt: true, fullReload: true });
    expect(readDevServerOutput('12:01:02 PM [vite] (client) page reload index.html')).toEqual({ rebuilt: true, fullReload: true });
    expect(readDevServerOutput('12:01:02 PM [vite] (client) hmr update /src/App.tsx')).toEqual({ rebuilt: true, fullReload: false });
  });

  it('ignores unrelated output', () => {
    expect(readDevServerOutput('Watch mode enabled. Watching for file changes...')).toEqual({ rebuilt: false, fullReload: false });
  });
});

describe('ReloadWatchdog', () => {
  let now = 0;
  const clock = () => now;
  const advance = (ms: number) => {
    now += ms;
    vi.advanceTimersByTime(ms);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    now = 100_000;
  });
  afterEach(() => vi.useRealTimers());

  it('reloads when the page never reloads by itself', () => {
    const w = new ReloadWatchdog(clock, 3000, 1000);
    const missed = vi.fn();
    w.expectReload(missed);
    advance(2999);
    expect(missed).not.toHaveBeenCalled();
    advance(1);
    expect(missed).toHaveBeenCalledTimes(1);
    expect(w.pending).toBe(false);
  });

  it('does nothing when the page reloads within the grace period', () => {
    const w = new ReloadWatchdog(clock, 3000, 1000);
    const missed = vi.fn();
    w.expectReload(missed);
    advance(400);
    w.navigationStarted();
    advance(5000);
    expect(missed).not.toHaveBeenCalled();
  });

  it('counts a reload that started just before the log line was read', () => {
    const w = new ReloadWatchdog(clock, 3000, 1000);
    const missed = vi.fn();
    w.navigationStarted();
    advance(300);
    w.expectReload(missed);
    advance(5000);
    expect(missed).not.toHaveBeenCalled();
  });

  it('does not count an older navigation', () => {
    const w = new ReloadWatchdog(clock, 3000, 1000);
    const missed = vi.fn();
    w.navigationStarted();
    advance(10_000);
    w.expectReload(missed);
    advance(3000);
    expect(missed).toHaveBeenCalledTimes(1);
  });

  it('restarts the wait on back-to-back reload messages and fires once', () => {
    const w = new ReloadWatchdog(clock, 3000, 1000);
    const first = vi.fn();
    const second = vi.fn();
    w.expectReload(first);
    advance(2000);
    w.expectReload(second);
    advance(2000);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    advance(1000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('can be cancelled', () => {
    const w = new ReloadWatchdog(clock, 3000, 1000);
    const missed = vi.fn();
    w.expectReload(missed);
    w.cancel();
    advance(10_000);
    expect(missed).not.toHaveBeenCalled();
  });
});

describe('announcedPorts', () => {
  it('reads the ports servers say they listen on', () => {
    expect(announcedPorts('info: Microsoft.Hosting.Lifetime[14]\n      Now listening on: http://localhost:44372')).toEqual([44372]);
    expect(announcedPorts('  \u279c  Local:   http://localhost:\u001b[1m5174\u001b[22m/')).toEqual([5174]);
    expect(announcedPorts('INFO:     Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)')).toEqual([8000]);
    expect(announcedPorts('Starting development server at http://127.0.0.1:8001/')).toEqual([8001]);
    expect(announcedPorts('Tomcat started on port 8090 (http) with context path')).toEqual([8090]);
    expect(announcedPorts('Server listening on port 3000')).toEqual([3000]);
  });

  it('ignores remote URLs and ordinary text', () => {
    expect(announcedPorts('connected to postgres://db.internal:5432/orders')).toEqual([]);
    expect(announcedPorts('GET /api/orders 200 6ms')).toEqual([]);
  });
});