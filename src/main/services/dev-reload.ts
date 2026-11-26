/**
 * Reading dev-server output for reload events, and a watchdog that makes sure
 * the Neemo browser actually reloads when the dev server says it told it to.
 * No Electron imports (unit-tested).
 */

/** A (re)build finished — a browser waiting for the server should reconnect. */
export const REBUILD_PATTERNS: RegExp[] = [
  /bundle generation complete/i,
  /compiled successfully/i,
  /\[vite\] (?:\(\w+\) )?(?:hmr update|page reload)/i,
  /webpack compiled/i,
  /wdm: compiled/i,
  /build at: \d/i,
  /ready in \d+/i
];

/**
 * The dev server sent its connected pages a full-reload message. If the page
 * doesn't reload, its live-reload connection missed it.
 *   Angular (@angular/build dev-server): "Page reload sent to client(s)."
 *   Vite: "[vite] page reload src/main.ts", Vite 6+: "[vite] (client) page reload …"
 * Hot updates ("Component update sent…", "[vite] hmr update …") patch the page
 * in place and are deliberately not included.
 */
export const FULL_RELOAD_PATTERNS: RegExp[] = [/page reload sent to client/i, /\[vite\] (?:\(\w+\) )?page reload/i];

export interface DevServerSignals {
  rebuilt: boolean;
  fullReload: boolean;
}

export function readDevServerOutput(text: string): DevServerSignals {
  return {
    rebuilt: REBUILD_PATTERNS.some(p => p.test(text)),
    fullReload: FULL_RELOAD_PATTERNS.some(p => p.test(text))
  };
}

/**
 * Local ports a server says it listens on, e.g.
 *   ASP.NET Core: "Now listening on: http://localhost:44372"
 *   Vite: "➜  Local:   http://localhost:5174/"   Angular: "Local: http://localhost:4201/"
 *   Uvicorn: "Uvicorn running on http://127.0.0.1:8000"   Django: "Starting development server at http://127.0.0.1:8000/"
 *   Spring Boot: "Tomcat started on port 8090"   Express-style: "listening on port 3000"
 */
export function announcedPorts(raw: string): number[] {
  // Vite and others colour the URL (even the port digits on their own), so strip ANSI first.
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  const ports = new Set<number>();
  const url = /(?:listening on|running (?:on|at)|local:|server at|available on|started (?:on|at)|serving (?:on|at))[:\s]+(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\*|\+):(\d{2,5})/gi;
  const bare = /(?:started|listening|running) on port[:\s]+(\d{2,5})/gi;
  for (const re of [url, bare]) {
    for (const m of text.matchAll(re)) {
      const port = Number(m[1]);
      if (port > 0 && port < 65536) ports.add(port);
    }
  }
  return [...ports];
}

/**
 * After the dev server announces a full reload, waits for the page to start a
 * new main-frame navigation. If none starts within the grace period, calls
 * `onMissed` (the caller reloads the page).
 */
export class ReloadWatchdog {
  /** How long the page gets to reload by itself. Background pages run timers at ~1/s, so allow a few seconds. */
  static readonly GRACE_MS = 3500;
  /** The page can start reloading before Neemo reads the log line (socket vs. stdout pipe). */
  static readonly LOOKBACK_MS = 1500;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastNavigation = -Infinity;

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly graceMs = ReloadWatchdog.GRACE_MS,
    private readonly lookbackMs = ReloadWatchdog.LOOKBACK_MS
  ) {}

  /** The page started a main-frame (document) navigation: a reload, or any other load. */
  navigationStarted(): void {
    this.lastNavigation = this.now();
  }

  /** The dev server says it sent a full reload. Repeated calls restart the wait. */
  expectReload(onMissed: () => void): void {
    const requestedAt = this.now();
    this.cancel();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.lastNavigation >= requestedAt - this.lookbackMs) return;
      onMissed();
    }, this.graceMs);
  }

  get pending(): boolean {
    return this.timer !== null;
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
