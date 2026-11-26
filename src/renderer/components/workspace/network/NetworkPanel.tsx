import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Braces,
  Cable,
  CircleDot,
  ExternalLink,
  FileCode,
  FileJson,
  FileText,
  Film,
  Globe,
  Hash,
  Image as ImageIcon,
  Package,
  Play,
  Puzzle,
  Radio,
  Trash2,
  Type
} from 'lucide-react';
import { NetworkRequestEntry, NetworkResourceType, ProjectMetadata } from '../../../../shared/types';
import { useProjectHub } from '../../../context/ProjectHubContext';
import { latestLoadId, useNetwork, usePageLoads } from '../../../store/feeds';
import { useDebounced, useStoredState } from '../../../lib/hooks';
import { formatBytes, formatMs, projectName } from '../../../lib/format';
import { Button, EmptyState, IconButton, MenuItem, SearchInput, Switch, useContextMenu } from '../../ui';
import { DetailTab, RequestDetail } from './RequestDetail';
import { copyMenuItems } from './copy';
import { FacetFilter } from './FacetFilter';
import { facetMatch, methodKey, methodOptions, STATUS_GROUP_LABELS, statusKey, statusOptions } from './netFilters';

const ROW_HEIGHT = 28;

type TypeFilter = NetworkResourceType | 'all';
type SortKey = 'start' | 'name' | 'status' | 'method' | 'type' | 'size' | 'time';

const TYPE_FILTERS: Array<{ value: TypeFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'fetch', label: 'Fetch/XHR' },
  { value: 'doc', label: 'Doc' },
  { value: 'js', label: 'JS' },
  { value: 'css', label: 'CSS' },
  { value: 'img', label: 'Img' },
  { value: 'font', label: 'Font' },
  { value: 'media', label: 'Media' },
  { value: 'socket', label: 'WS' },
  { value: 'wasm', label: 'Wasm' },
  { value: 'manifest', label: 'Manifest' },
  { value: 'other', label: 'Other' }
];

function TypeIcon({ type }: { type: NetworkResourceType }) {
  const p = { size: 13, className: 'net__type-icon' };
  switch (type) {
    case 'fetch':
      return <Braces {...p} />;
    case 'doc':
      return <FileText {...p} />;
    case 'js':
      return <FileCode {...p} />;
    case 'css':
      return <Hash {...p} />;
    case 'img':
      return <ImageIcon {...p} />;
    case 'font':
      return <Type {...p} />;
    case 'media':
      return <Film {...p} />;
    case 'socket':
      return <Radio {...p} />;
    case 'manifest':
      return <FileJson {...p} />;
    case 'wasm':
      return <Puzzle {...p} />;
    default:
      return <Package {...p} />;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function matchesFilter(e: NetworkRequestEntry, query: string): boolean {
  for (const raw of query.split(/\s+/).filter(Boolean)) {
    const negate = raw.startsWith('-') && raw.length > 1;
    const term = (negate ? raw.slice(1) : raw).toLowerCase();
    const sep = term.indexOf(':');
    const key = sep > 0 ? term.slice(0, sep) : '';
    const value = sep > 0 ? term.slice(sep + 1) : '';
    let hit: boolean;
    if (value && key === 'method') hit = e.method.toLowerCase() === value;
    else if (value && key === 'status') hit = String(e.status).startsWith(value) || (value === 'failed' && !!e.failed);
    else if (value && (key === 'domain' || key === 'host')) hit = hostOf(e.url).toLowerCase().includes(value);
    else if (value && key === 'type') hit = e.type === value || (e.resourceType || '').toLowerCase() === value;
    else hit = `${e.url} ${e.method} ${e.status} ${e.statusText}`.toLowerCase().includes(term);
    if (negate ? hit : !hit) return false;
  }
  return true;
}

function isErrorEntry(e: NetworkRequestEntry): boolean {
  return !!e.failed || e.status >= 400;
}

function statusCell(e: NetworkRequestEntry): string {
  if (e.failed) return e.canceled ? '(canceled)' : e.statusText || '(failed)';
  if (!e.status) return e.type === 'socket' ? 'Pending' : '(pending)';
  return String(e.status);
}

function sizeCell(e: NetworkRequestEntry): string {
  if (e.fromCache === 'memory') return '(memory cache)';
  if (e.fromCache === 'disk') return '(disk cache)';
  if (e.fromCache === 'service-worker') return '(ServiceWorker)';
  if (e.fromCache === 'prefetch') return '(prefetch cache)';
  if (!e.finished && !e.transferredBytes) return '—';
  return formatBytes(e.transferredBytes || e.sizeBytes);
}

export const NetworkPanel = React.memo(function NetworkPanel({ project }: { project: ProjectMetadata }) {
  const { browserSessions, openInBrowser, clearNetwork, toast } = useProjectHub();
  const entries = useNetwork(project.id);
  const loads = usePageLoads(project.id);
  const session = browserSessions[project.id];

  const [filterText, setFilterText] = useState('');
  const query = useDebounced(filterText, 100);
  const [type, setType] = useStoredState<TypeFilter>('neemo.net.type', 'all');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [methods, setMethods] = useStoredState<string[]>('neemo.net.methods', []);
  const [statuses, setStatuses] = useStoredState<string[]>('neemo.net.statuses', []);
  const [preserve, setPreserve] = useStoredState('neemo.net.preserve', true);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'start', dir: 1 });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useStoredState<DetailTab>('neemo.net.detailTab', 'headers');
  const [listWidth, setListWidth] = useStoredState('neemo.net.listWidth', 36);
  const [dragging, setDragging] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Kept in whole rows: scrolling re-renders the list when a row boundary is crossed, not on every pixel.
  const [scrollRow, setScrollRow] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(400);
  const stickToBottom = useRef(true);
  const ctxMenu = useContextMenu();

  const latestLoad = useMemo(() => latestLoadId(entries), [entries]);
  const base = useMemo(
    () => (preserve ? entries : entries.filter(e => (e.loadId || 0) === latestLoad)),
    [entries, preserve, latestLoad]
  );

  const typeCounts = useMemo(() => {
    const counts: Partial<Record<TypeFilter, number>> = { all: base.length };
    for (const e of base) counts[e.type] = (counts[e.type] || 0) + 1;
    return counts;
  }, [base]);

  // Entries passing every filter except Method / Status, so each facet's counts
  // reflect the other one (like a faceted search).
  const preFacet = useMemo(
    () =>
      base.filter(e => {
        if (type !== 'all' && e.type !== type) return false;
        if (errorsOnly && !isErrorEntry(e)) return false;
        return !query || matchesFilter(e, query);
      }),
    [base, type, errorsOnly, query]
  );
  const methodOpts = useMemo(
    () =>
      methodOptions(preFacet, methods, preFacet.filter(e => facetMatch(statuses, statusKey(e)))).map(o => ({
        ...o,
        className: `method method--${o.value}`
      })),
    [preFacet, statuses, methods]
  );
  const statusOpts = useMemo(
    () => statusOptions(preFacet, statuses, preFacet.filter(e => facetMatch(methods, methodKey(e)))),
    [preFacet, methods, statuses]
  );

  const filtered = useMemo(() => {
    const list = preFacet.filter(e => facetMatch(methods, methodKey(e)) && facetMatch(statuses, statusKey(e)));
    if (sort.key !== 'start') {
      const val = (e: NetworkRequestEntry): number | string => {
        switch (sort.key) {
          case 'name':
            return e.name.toLowerCase();
          case 'status':
            return e.failed ? -1 : e.status;
          case 'method':
            return e.method;
          case 'type':
            return e.resourceType || e.type;
          case 'size':
            return e.transferredBytes || e.sizeBytes;
          case 'time':
            return e.timeMs;
          default:
            return e.timestamp;
        }
      };
      list.sort((a, b) => {
        const va = val(a);
        const vb = val(b);
        return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
      });
    } else if (sort.dir === -1) {
      list.reverse();
    }
    return list;
  }, [preFacet, methods, statuses, sort]);

  const selected = useMemo(() => (selectedId ? entries.find(e => e.id === selectedId) || null : null), [entries, selectedId]);

  // Waterfall scale
  const range = useMemo(() => {
    if (!filtered.length) return { start: 0, span: 1 };
    let start = Infinity;
    let end = 0;
    const now = Date.now();
    for (const e of filtered) {
      start = Math.min(start, e.timestamp);
      end = Math.max(end, e.timestamp + (e.finished ? e.timeMs : Math.max(e.timeMs, now - e.timestamp)));
    }
    return { start, span: Math.max(1, end - start) };
  }, [filtered]);

  // Summary footer
  const summary = useMemo(() => {
    let transferred = 0;
    let resources = 0;
    for (const e of filtered) {
      if (!e.fromCache) transferred += e.transferredBytes || 0;
      resources += e.sizeBytes || 0;
    }
    const latest = base.filter(e => (e.loadId || 0) === latestLoad);
    let finish = 0;
    if (latest.length) {
      const start = Math.min(...latest.map(e => e.timestamp));
      finish = Math.max(...latest.map(e => e.timestamp + e.timeMs)) - start;
    }
    const load = loads.find(l => l.loadId === latestLoad);
    return { transferred, resources, finish, dcl: load?.domContentLoadedMs, load: load?.loadMs };
  }, [filtered, base, latestLoad, loads]);

  // ----------------------------------------------------------- virtual list

  const listEmpty = filtered.length === 0;
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) {
      // The list emptied (cleared or filtered out) and its scroll container
      // unmounted. The next one starts at the top and follows new requests.
      stickToBottom.current = true;
      setScrollRow(0);
      return;
    }
    // A remounted container starts at scrollTop 0 without firing a scroll event.
    setScrollRow(Math.floor(el.scrollTop / ROW_HEIGHT));
    const update = () => setViewportHeight(el.clientHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [selected === null, listEmpty]);

  const onScroll = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < ROW_HEIGHT;
    setScrollRow(Math.floor(el.scrollTop / ROW_HEIGHT));
  }, []);

  // Keep following new requests while scrolled to the bottom (like DevTools).
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (el && stickToBottom.current && sort.key === 'start' && sort.dir === 1) {
      el.scrollTop = el.scrollHeight;
    }
  }, [filtered.length, sort]);

  // Clamp: a scroll offset left over from a longer list must never push the
  // render window past the end of a shorter one (that renders no rows at all).
  const top = Math.min(scrollRow * ROW_HEIGHT, Math.max(0, filtered.length * ROW_HEIGHT - viewportHeight));
  const overscan = 8;
  const first = Math.max(0, Math.floor(top / ROW_HEIGHT) - overscan);
  const last = Math.min(filtered.length, Math.ceil((top + viewportHeight) / ROW_HEIGHT) + overscan);
  const visibleRows = filtered.slice(first, last);

  const selectByOffset = (delta: number) => {
    if (!filtered.length) return;
    const idx = selectedId ? filtered.findIndex(e => e.id === selectedId) : -1;
    const next = Math.min(filtered.length - 1, Math.max(0, idx + delta));
    setSelectedId(filtered[next].id);
    const el = viewportRef.current;
    if (el) {
      const top = next * ROW_HEIGHT;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT - el.clientHeight;
    }
  };

  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target as HTMLElement)?.closest?.('input,textarea')) setSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  // ------------------------------------------------------------- splitter

  const onSplitDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const body = bodyRef.current?.getBoundingClientRect();
    if (!body) return;
    setDragging(true);
    let pct = listWidth;
    const move = (ev: PointerEvent) => {
      pct = Math.min(70, Math.max(18, ((ev.clientX - body.left) / body.width) * 100));
      bodyRef.current?.style.setProperty('--net-list-width', `${pct}%`);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDragging(false);
      setListWidth(Math.round(pct));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const notify = (text: string, t?: 'success' | 'error' | 'info') => toast(text, t);
  const closeDetail = useCallback(() => setSelectedId(null), []);

  const rowMenu = (e: NetworkRequestEntry): MenuItem[] => [
    ...copyMenuItems(e, notify),
    { type: 'separator' },
    {
      key: 'open',
      label: 'Open in default browser',
      icon: <ExternalLink size={15} />,
      disabled: e.method !== 'GET' || e.type === 'socket',
      onSelect: () => window.projectHubAPI.openExternal(e.url)
    },
    { key: 'clear', label: 'Clear network log', icon: <Trash2 size={15} />, onSelect: () => clearNetwork(project.id) }
  ];

  const headerCell = (key: SortKey, label: string, cls = '') => (
    <button
      type="button"
      className={`net__th ${cls}${sort.key === key ? ' is-sorted' : ''}`}
      onClick={() => setSort(s => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === 'start' ? 1 : -1 }))}
    >
      {label}
      {sort.key === key && (sort.dir === 1 ? <ArrowUp size={10} /> : <ArrowDown size={10} />)}
    </button>
  );

  const live = project.status === 'running' || project.status === 'starting';
  const recording = !!session?.attached;

  return (
    <div className="net">
      <div className="net__toolbar">
        <span className="row" style={{ gap: 6, fontSize: 'var(--text-xs)', color: recording ? 'var(--success)' : 'var(--text-3)' }} title={recording ? 'Capturing from the Neemo browser via the Chrome DevTools Protocol' : 'Open the Neemo browser to capture traffic'}>
          <CircleDot size={13} className={recording ? 'pulse-soft' : undefined} />
          {recording ? 'Recording' : 'Not recording'}
        </span>
        <IconButton label="Clear network log" size="sm" onClick={() => clearNetwork(project.id)} disabled={!entries.length}>
          <Ban size={14} />
        </IconButton>
        <span className="net__divider" />
        <SearchInput value={filterText} onChange={setFilterText} size="sm" placeholder="Filter  (method:POST  status:4  -analytics)" />
        <FacetFilter label="Method" testId="net-filter-method" options={methodOpts} selected={methods} onChange={setMethods} />
        <FacetFilter
          label="Status"
          testId="net-filter-status"
          options={statusOpts}
          selected={statuses}
          onChange={setStatuses}
          groupLabels={STATUS_GROUP_LABELS}
        />
        <span className="net__divider" />
        <div className="chips">
          {TYPE_FILTERS.filter(t => t.value === 'all' || t.value === type || (typeCounts[t.value] || 0) > 0 || ['fetch', 'doc', 'js', 'css', 'img'].includes(t.value)).map(t => (
            <button key={t.value} type="button" className={`chip${type === t.value ? ' is-active' : ''}`} onClick={() => setType(t.value)}>
              {t.label}
              {t.value !== 'all' && (typeCounts[t.value] || 0) > 0 && <span className="chip__count">{typeCounts[t.value]}</span>}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <Switch size="sm" checked={errorsOnly} onChange={setErrorsOnly} label="Errors only" />
        <Switch size="sm" checked={preserve} onChange={setPreserve} label="Preserve log" title="Keep requests from previous page loads" />
      </div>

      <div ref={bodyRef} className={`net__body${selected ? ' has-detail' : ''}`} style={{ ['--net-list-width' as string]: `${listWidth}%` }}>
        <div className="net__list">
          <div className="net__grid net__head">
            {headerCell('name', 'Name')}
            {headerCell('status', 'Status')}
            {headerCell('method', 'Method', 'net__col-hide')}
            {headerCell('type', 'Type', 'net__col-hide')}
            <div className="net__th net__col-hide">Initiator</div>
            {headerCell('size', 'Size', 'net__col-hide')}
            {headerCell('time', 'Time', 'net__col-hide')}
            {headerCell('start', 'Waterfall', 'net__col-hide')}
          </div>

          {filtered.length === 0 ? (
            entries.length === 0 ? (
              <EmptyState
                fill
                icon={<Globe size={22} />}
                title={recording ? 'Recording network activity' : 'Open the app in the Neemo browser'}
                text={
                  recording
                    ? 'Interact with the page or reload it (Ctrl+R in the browser) — every request shows up here with its exact headers, cookies, payload and response.'
                    : 'Neemo reads every request straight from Chromium — exact headers, cookies, payloads and responses. Copy any call as cURL and it replays identically in Bruno or Postman.'
                }
                actions={
                  !recording && (
                    <Button variant="primary" icon={live ? <Globe size={15} /> : <Play size={15} />} onClick={() => openInBrowser(project)}>
                      {live ? 'Open in Neemo browser' : `Start ${projectName(project)} & open`}
                    </Button>
                  )
                }
              />
            ) : (
              <EmptyState
                fill
                title="No requests match the filters"
                actions={
                  <Button
                    onClick={() => {
                      setFilterText('');
                      setType('all');
                      setErrorsOnly(false);
                      setMethods([]);
                      setStatuses([]);
                    }}
                  >
                    Clear filters
                  </Button>
                }
              />
            )
          ) : (
            <div
              ref={viewportRef}
              className="net__viewport"
              tabIndex={0}
              onScroll={onScroll}
              onKeyDown={e => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  selectByOffset(1);
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  selectByOffset(-1);
                }
              }}
            >
              <div className="net__rows" style={{ height: filtered.length * ROW_HEIGHT }}>
                {visibleRows.map((e, i) => {
                  const index = first + i;
                  const err = isErrorEntry(e);
                  const left = ((e.timestamp - range.start) / range.span) * 100;
                  const dur = e.finished ? e.timeMs : Math.max(e.timeMs, Date.now() - e.timestamp);
                  const width = Math.max(0.3, (dur / range.span) * 100);
                  const ttfbShare = e.timing && e.timeMs ? Math.min(1, ((e.timing.queueing || 0) + (e.timing.stalled || 0) + (e.timing.waitingTTFB || 0)) / e.timeMs) : 0;
                  return (
                    <div
                      key={e.id}
                      className={`net__row net__grid${e.id === selectedId ? ' is-selected' : ''}${err ? ' is-error' : ''}${!e.finished ? ' is-pending' : ''}`}
                      style={{ top: index * ROW_HEIGHT }}
                      onMouseDown={() => setSelectedId(e.id)}
                      onContextMenu={ev => {
                        setSelectedId(e.id);
                        ctxMenu.open(ev, rowMenu(e));
                      }}
                      title={e.url}
                    >
                      <div className="net__cell net__name">
                        <TypeIcon type={e.type} />
                        <span>{e.name || e.url}</span>
                      </div>
                      <div className="net__cell net__status">
                        <span>{statusCell(e)}</span>
                      </div>
                      <div className="net__cell net__col-hide">
                        <span className={`method method--${e.method}`}>{e.method}</span>
                      </div>
                      <div className="net__cell net__muted net__col-hide">
                        <span>{e.resourceType === 'Preflight' ? 'preflight' : (e.resourceType || e.type).toLowerCase()}</span>
                      </div>
                      <div className="net__cell net__muted net__col-hide" title={e.initiatorUrl || e.initiator}>
                        <span>{e.initiator}</span>
                      </div>
                      <div className="net__cell net__cell--num net__muted net__col-hide">
                        <span>{sizeCell(e)}</span>
                      </div>
                      <div className="net__cell net__cell--num net__col-hide">
                        <span>{e.finished ? formatMs(e.timeMs) : 'Pending'}</span>
                      </div>
                      <div className="net__cell net__col-hide">
                        <div className="wf">
                          {!e.finished ? (
                            <div className="wf__bar wf__bar--pending" style={{ left: `${left}%`, width: `${width}%` }} />
                          ) : err ? (
                            <div className="wf__bar wf__bar--error" style={{ left: `${left}%`, width: `${width}%` }} />
                          ) : (
                            <>
                              <div className="wf__bar wf__bar--wait" style={{ left: `${left}%`, width: `${width}%` }} />
                              <div className="wf__bar" style={{ left: `${left + width * ttfbShare}%`, width: `${Math.max(0.3, width * (1 - ttfbShare))}%` }} />
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {selected && (
          <>
            <div className={`net__splitter${dragging ? ' is-dragging' : ''}`} onPointerDown={onSplitDown} />
            <RequestDetail entry={selected} tab={detailTab} onTab={setDetailTab} onClose={closeDetail} />
          </>
        )}
      </div>

      <div className="panel__footer">
        <span>
          <b>{filtered.length}</b>
          {filtered.length !== base.length ? ` / ${base.length}` : ''} requests
        </span>
        <span>
          <b>{formatBytes(summary.transferred)}</b> transferred
        </span>
        <span>
          <b>{formatBytes(summary.resources)}</b> resources
        </span>
        {summary.finish > 0 && (
          <span>
            Finish: <b>{formatMs(summary.finish)}</b>
          </span>
        )}
        {summary.dcl !== undefined && (
          <span style={{ color: 'var(--info)' }}>
            DOMContentLoaded: <b style={{ color: 'inherit' }}>{formatMs(summary.dcl)}</b>
          </span>
        )}
        {summary.load !== undefined && (
          <span style={{ color: 'var(--danger)' }}>
            Load: <b style={{ color: 'inherit' }}>{formatMs(summary.load)}</b>
          </span>
        )}
        <span className="spacer" />
        {session && (
          <span className="row" style={{ gap: 5 }}>
            <Cable size={11} /> exact capture via Chrome DevTools Protocol
          </span>
        )}
      </div>
      {ctxMenu.element}
    </div>
  );
});
