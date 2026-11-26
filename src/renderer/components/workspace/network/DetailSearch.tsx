import React, { createContext, RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { IconButton } from '../../ui';
import { searchRegExp } from './searchText';

/** The active search query, for content that opens or expands itself to show matches. */
export const DetailSearchContext = createContext('');

const HL_ALL = 'neemo-search';
const HL_ACTIVE = 'neemo-search-active';
/** Painting more highlights than this gets slow (~0.1 ms each in a large body); the counter then shows "1000+", like the tab badges' "999+". */
export const MAX_RANGES = 1000;

/** UI chrome that is never searched: controls, section titles, JSON punctuation and summaries. */
const SKIP = 'button, input, textarea, select, iframe, [data-nosearch], .json__punct, .json__summary, .net-section__head';

function findRanges(root: HTMLElement, query: string): { ranges: Range[]; capped: boolean } {
  const re = searchRegExp(query);
  const ranges: Range[] = [];
  if (!re) return { ranges, capped: false };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || !node.nodeValue || parent.closest(SKIP)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue || '';
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (ranges.length >= MAX_RANGES) return { ranges, capped: true };
      const range = new Range();
      range.setStart(node, m.index);
      range.setEnd(node, m.index + m[0].length);
      ranges.push(range);
    }
  }
  return { ranges, capped: false };
}

/** Scroll the match into view inside the detail body (and inside horizontally scrolling code blocks). */
function revealRange(range: Range, container: HTMLElement): void {
  let el = range.startContainer.parentElement;
  while (el && el !== container) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const overflowX = getComputedStyle(el).overflowX;
      if (overflowX === 'auto' || overflowX === 'scroll') {
        const r = range.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        if (r.left < box.left + 8 || r.right > box.right - 8) el.scrollLeft += r.left - box.left - box.width / 3;
      }
    }
    el = el.parentElement;
  }
  const r = range.getBoundingClientRect();
  const box = container.getBoundingClientRect();
  if (r.top < box.top + 8 || r.bottom > box.bottom - 8) container.scrollTop += r.top - box.top - box.height / 3;
}

function highlightRegistry(): HighlightRegistry | null {
  return typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : null;
}

/**
 * Indexes [first, last] of the matches within about one screen of the visible
 * area. Matches are in document order, which is top-to-bottom here, so a
 * binary search finds the first one with a handful of measurements.
 */
function nearViewport(ranges: Range[], container: HTMLElement): [number, number] {
  const box = container.getBoundingClientRect();
  const top = box.top - box.height;
  const bottom = box.bottom + box.height;
  let lo = 0;
  let hi = ranges.length - 1;
  let first = ranges.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid].getBoundingClientRect().bottom >= top) {
      first = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  let last = first - 1;
  for (let i = first; i < ranges.length && ranges[i].getBoundingClientRect().top <= bottom; i++) last = i;
  return [first, last];
}

/**
 * Highlights every match of `query` inside `containerRef` with the CSS Custom
 * Highlight API (no DOM changes, so React's tree is untouched) and tracks the
 * current match. Re-scans whenever the content changes (bodies loading, JSON
 * nodes expanding, Pretty/Raw toggles). `resetKey` (tab + request) starts
 * again from the first match — or the last, after `startAt('last')`.
 *
 * Only matches near the visible area are painted (re-done on scroll):
 * Chromium spends ~0.75 ms per highlight inside one large text block, so
 * painting all 1000 at once would stall a big response for most of a second.
 */
export function useDetailHighlights(containerRef: RefObject<HTMLElement | null>, query: string, resetKey: string) {
  const [state, setState] = useState({ count: 0, active: 0, capped: false });
  const rangesRef = useRef<Range[]>([]);
  const activeRef = useRef(0);
  const revealRef = useRef<'first' | 'last' | null>(null);
  const nextStartRef = useRef<'first' | 'last' | null>(null);
  /**
   * Right after the first reveal, content often keeps expanding to show more
   * matches (JSON nodes opening, clipped text growing), which can put new
   * matches before the one shown. Until this time, re-land on the first/last.
   */
  const settleRef = useRef<{ mode: 'first' | 'last'; until: number } | null>(null);

  /** Paint the matches near the viewport, and the current one. */
  const paint = useCallback(() => {
    const registry = highlightRegistry();
    const el = containerRef.current;
    if (!registry || !el) return;
    const ranges = rangesRef.current;
    const all = new Highlight();
    if (ranges.length) {
      const [first, last] = nearViewport(ranges, el);
      for (let i = first; i <= last; i++) all.add(ranges[i]);
    }
    registry.set(HL_ALL, all);
    const current = ranges[activeRef.current];
    const active = current ? new Highlight(current) : new Highlight();
    active.priority = 1;
    registry.set(HL_ACTIVE, active);
  }, [containerRef]);

  useEffect(() => {
    const el = containerRef.current;
    const registry = highlightRegistry();
    if (!el || !registry) return;
    revealRef.current = nextStartRef.current || 'first';
    nextStartRef.current = null;
    settleRef.current = null;
    activeRef.current = 0;
    let scanFrame = 0;
    let paintFrame = 0;

    const scan = () => {
      scanFrame = 0;
      const { ranges, capped } = findRanges(el, query);
      rangesRef.current = ranges;
      const settling = settleRef.current && performance.now() < settleRef.current.until ? settleRef.current.mode : null;
      const mode = revealRef.current || settling;
      if (ranges.length && mode) {
        activeRef.current = mode === 'last' ? ranges.length - 1 : 0;
        if (revealRef.current) settleRef.current = { mode, until: performance.now() + 800 };
        revealRef.current = null;
        revealRange(ranges[activeRef.current], el);
      } else if (activeRef.current >= ranges.length) {
        activeRef.current = Math.max(0, ranges.length - 1);
      }
      paint();
      setState({ count: ranges.length, active: activeRef.current, capped });
    };
    const schedulePaint = () => {
      if (!paintFrame && rangesRef.current.length) {
        paintFrame = requestAnimationFrame(() => {
          paintFrame = 0;
          paint();
        });
      }
    };

    scan();
    const observer = new MutationObserver(() => {
      if (!scanFrame) scanFrame = requestAnimationFrame(scan);
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    // Horizontal scrolling inside code blocks doesn't bubble, so listen in the capture phase.
    el.addEventListener('scroll', schedulePaint, { capture: true, passive: true });
    const resize = new ResizeObserver(schedulePaint);
    resize.observe(el);
    return () => {
      observer.disconnect();
      resize.disconnect();
      el.removeEventListener('scroll', schedulePaint, { capture: true });
      if (scanFrame) cancelAnimationFrame(scanFrame);
      if (paintFrame) cancelAnimationFrame(paintFrame);
      registry.delete(HL_ALL);
      registry.delete(HL_ACTIVE);
    };
  }, [containerRef, query, resetKey, paint]);

  /** Make `index` the current match and scroll to it. */
  const go = useCallback(
    (index: number) => {
      const ranges = rangesRef.current;
      const el = containerRef.current;
      if (!ranges.length || !el) return;
      settleRef.current = null; // the user is stepping — don't move the current match for them
      activeRef.current = ((index % ranges.length) + ranges.length) % ranges.length;
      revealRange(ranges[activeRef.current], el);
      paint();
      setState(s => ({ ...s, active: activeRef.current }));
    },
    [containerRef, paint]
  );

  /** Where to land after the next reset (switching tabs while stepping backwards lands on the last match). */
  const startAt = useCallback((position: 'first' | 'last') => {
    nextStartRef.current = position;
  }, []);

  return { ...state, go, startAt };
}

export const DetailSearchBar: React.FC<{
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (v: string) => void;
  count: number;
  active: number;
  capped: boolean;
  /** Matches anywhere in the request (any tab) — enables stepping when this tab has none. */
  anyMatches: boolean;
  onStep: (dir: 1 | -1) => void;
}> = ({ inputRef, value, onChange, count, active, capped, anyMatches, onStep }) => (
  <div className={`net__dsearch${value && !anyMatches ? ' no-match' : ''}`} role="search">
    <Search size={13} className="net__dsearch-icon" />
    <input
      ref={inputRef}
      className="net__dsearch-input"
      value={value}
      spellCheck={false}
      autoComplete="off"
      placeholder="Search this request"
      aria-label="Search headers, payload and response"
      onChange={e => onChange(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onStep(e.shiftKey ? -1 : 1);
        } else if (e.key === 'Escape') {
          e.stopPropagation();
          if (value) onChange('');
          else e.currentTarget.blur();
        }
      }}
    />
    {value && (
      <span className="net__dsearch-count" aria-live="polite">
        {count ? `${active + 1}/${count}${capped ? '+' : ''}` : '0/0'}
      </span>
    )}
    <IconButton label="Previous match (Shift+Enter)" size="xs" disabled={!anyMatches} onClick={() => onStep(-1)}>
      <ChevronUp size={14} />
    </IconButton>
    <IconButton label="Next match (Enter)" size="xs" disabled={!anyMatches} onClick={() => onStep(1)}>
      <ChevronDown size={14} />
    </IconButton>
    {value && (
      <IconButton label="Clear search (Esc)" size="xs" onClick={() => onChange('')}>
        <X size={13} />
      </IconButton>
    )}
  </div>
);
