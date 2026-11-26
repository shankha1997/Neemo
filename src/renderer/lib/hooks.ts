import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

/**
 * One shared clock per interval for every live label in the window: a single
 * timer (not one per component), aligned to whole intervals so all uptimes
 * tick together, and stopped while the window is hidden or minimized.
 */
class SharedClock {
  now = Date.now();
  private listeners = new Set<() => void>();
  private timer: number | null = null;

  constructor(private readonly intervalMs: number) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      document.addEventListener('visibilitychange', this.onVisibility);
      this.tick();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        document.removeEventListener('visibilitychange', this.onVisibility);
        this.stop();
      }
    };
  };

  get = (): number => this.now;

  private stop(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
  }

  private tick = (): void => {
    this.stop();
    const now = Date.now();
    if (now !== this.now) {
      this.now = now;
      for (const l of this.listeners) l();
    }
    if (document.visibilityState === 'hidden') return;
    // Wake at the next whole interval (+ a few ms so the label has changed).
    this.timer = window.setTimeout(this.tick, this.intervalMs - (now % this.intervalMs) + 8);
  };

  private onVisibility = (): void => {
    if (document.visibilityState === 'hidden') this.stop();
    else this.tick();
  };
}

const clocks = new Map<number, SharedClock>();
function clockFor(intervalMs: number): SharedClock {
  let clock = clocks.get(intervalMs);
  if (!clock) {
    clock = new SharedClock(intervalMs);
    clocks.set(intervalMs, clock);
  }
  return clock;
}
const noSubscribe = () => () => undefined;

/** The current time, re-rendering the caller every `intervalMs` (for live uptimes, "x ago"). */
export function useNow(intervalMs = 1000, enabled = true): number {
  const clock = clockFor(intervalMs);
  return useSyncExternalStore(enabled ? clock.subscribe : noSubscribe, clock.get);
}

/** useState persisted in localStorage (per-viewer UI preferences only). */
export function useStoredState<T>(key: string, initial: T): [T, (v: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw !== null ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: T | ((prev: T) => T)) => {
      setValue(prev => {
        const next = typeof v === 'function' ? (v as (p: T) => T)(prev) : v;
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {
          /* storage unavailable */
        }
        return next;
      });
    },
    [key]
  );
  return [value, set];
}

export function useDebounced<T>(value: T, delay = 150): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

/** Track an element's size with ResizeObserver. */
export function useElementSize<T extends HTMLElement>(): [React.RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
/** A scroll this soon after a wheel/touch/key gesture counts as the user's. */
const USER_SCROLL_WINDOW_MS = 600;

/**
 * Keeps a scroll container pinned to the bottom while new content arrives.
 *
 * Only the user can unpin it — by scrolling up with the wheel, a touchpad,
 * the keyboard, or by dragging the scrollbar / selecting text. Content
 * growing, lines re-wrapping or the container resizing never unpin it; they
 * keep it at the bottom. Works for containers that mount after the hook
 * (e.g. once the first line arrives). Returns whether we are pinned and a
 * jump-to-bottom function.
 */
export function useStickToBottom(ref: React.RefObject<HTMLElement | null>, deps: unknown[]): [boolean, () => void] {
  const [pinned, setPinned] = useState(true);
  const pinnedRef = useRef(true);
  const bound = useRef<{ el: HTMLElement; unbind: () => void } | null>(null);

  const setPin = useCallback((value: boolean) => {
    if (pinnedRef.current === value) return;
    pinnedRef.current = value;
    setPinned(value);
  }, []);

  // (Re)bind whenever the container element changes — no deps on purpose.
  useLayoutEffect(() => {
    const el = ref.current;
    if (bound.current?.el === el) return;
    bound.current?.unbind();
    bound.current = null;
    if (!el) return;

    let lastGesture = -Infinity;
    let pointerHeld = false;
    const gesture = () => {
      lastGesture = performance.now();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (SCROLL_KEYS.has(e.key)) gesture();
    };
    const onPointerDown = () => {
      pointerHeld = true;
      gesture();
    };
    const onPointerUp = () => {
      pointerHeld = false;
    };
    const toBottom = () => {
      el.scrollTop = el.scrollHeight;
    };
    const onScroll = () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      if (atBottom) setPin(true);
      else if (pointerHeld || performance.now() - lastGesture < USER_SCROLL_WINDOW_MS) setPin(false);
      else if (pinnedRef.current) toBottom(); // a layout shift moved us — stay at the bottom
    };
    // The container resizing (window resize, tab becoming visible) keeps a pinned view at the bottom.
    const ro = new ResizeObserver(() => {
      if (pinnedRef.current) toBottom();
    });

    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', gesture, { passive: true });
    el.addEventListener('touchmove', gesture, { passive: true });
    el.addEventListener('keydown', onKeyDown);
    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('blur', onPointerUp);
    ro.observe(el);
    if (pinnedRef.current) toBottom();

    bound.current = {
      el,
      unbind: () => {
        el.removeEventListener('scroll', onScroll);
        el.removeEventListener('wheel', gesture);
        el.removeEventListener('touchmove', gesture);
        el.removeEventListener('keydown', onKeyDown);
        el.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        window.removeEventListener('blur', onPointerUp);
        ro.disconnect();
      }
    };
  });

  useEffect(
    () => () => {
      bound.current?.unbind();
      bound.current = null;
    },
    []
  );

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const jump = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setPin(true);
  }, [ref, setPin]);

  return [pinned, jump];
}

export function useEventListener<K extends keyof WindowEventMap>(type: K, handler: (e: WindowEventMap[K]) => void): void {
  const saved = useRef(handler);
  saved.current = handler;
  useEffect(() => {
    const fn = (e: WindowEventMap[K]) => saved.current(e);
    window.addEventListener(type, fn);
    return () => window.removeEventListener(type, fn);
  }, [type]);
}
