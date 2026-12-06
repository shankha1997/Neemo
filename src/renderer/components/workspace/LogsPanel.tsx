import React, { useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ChevronDown, ChevronRight, Copy, TerminalSquare, Trash2 } from 'lucide-react';
import { ProjectMetadata } from '../../../shared/types';
import { useHubActions, useProjectHub } from '../../context/ProjectHubContext';
import { latestLoadId, useConsole, useNetwork, useProjectLogs } from '../../store/feeds';
import { useDebounced, useStickToBottom, useStoredState } from '../../lib/hooks';
import { clockTime, copyText } from '../../lib/format';
import { Button, IconButton, SearchInput, Segmented, Switch } from '../ui';
import { highlight } from './TerminalPanel';
import { fromConsole, fromLog, fromNetwork, LogItem, LogSource, mergeByTime, TAG } from './logStream';

export type { LogSource } from './logStream';

// One LogItem per feed entry for the entry's lifetime, so memoized rows skip the lines already on screen.
const cache = new WeakMap<object, LogItem | null>();
function cached<T extends object>(entry: T, convert: (e: T) => LogItem | null): LogItem | null {
  let item = cache.get(entry);
  if (item === undefined) cache.set(entry, (item = convert(entry)));
  return item;
}

const LogRow = React.memo(function LogRow({ item, query }: { item: LogItem; query: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`term-line log-line log-line--${item.kind} log-line--${item.level}`}>
      <span className="term-line__time">{clockTime(item.time)}</span>
      <span className={`log-tag log-tag--${item.kind}`}>{TAG[item.kind]}</span>
      <span className="term-line__text">
        {highlight(item.text || ' ', query)}
        {item.where && <span className="log-line__where"> {item.where}</span>}
        {item.stack && (
          <button type="button" className="con-row__toggle" onClick={() => setOpen(o => !o)} title={open ? 'Hide stack trace' : 'Show stack trace'}>
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        )}
        {open && item.stack && <span className="log-line__stack">{item.stack}</span>}
      </span>
    </div>
  );
});

/**
 * The project's Logs tab: dev server output, browser console, failed requests and
 * Neemo's own messages in one time-ordered stream.
 */
export const LogsPanel = React.memo(function LogsPanel({ project, initialSource = 'all' }: { project: ProjectMetadata; initialSource?: LogSource }) {
  const { clearLogs, clearConsole, openDevTools, toast } = useHubActions();
  const { browserSessions } = useProjectHub();
  const logs = useProjectLogs(project.id);
  const consoleEntries = useConsole(project.id);
  const network = useNetwork(project.id);
  const [source, setSource] = useState<LogSource>(initialSource);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [preserve, setPreserve] = useStoredState('neemo.console.preserve', true);
  const [query, setQuery] = useState('');
  const q = useDebounced(query, 120).trim();
  const scrollRef = useRef<HTMLDivElement>(null);
  const session = browserSessions[project.id];
  const live = project.status === 'running' || project.status === 'starting';

  const serverItems = useMemo(() => logs.map(l => cached(l, fromLog) as LogItem), [logs]);
  const consoleItems = useMemo(() => {
    const latest = preserve ? 0 : latestLoadId(consoleEntries);
    const out: LogItem[] = [];
    for (const e of consoleEntries) {
      if (!preserve && (e.loadId || 0) !== latest) continue;
      const item = cached(e, fromConsole);
      if (item) out.push(item);
    }
    return out;
  }, [consoleEntries, preserve]);
  const networkItems = useMemo(() => {
    const latest = preserve ? 0 : latestLoadId(network);
    const out: LogItem[] = [];
    for (const r of network) {
      if (!preserve && (r.loadId || 0) !== latest) continue;
      const item = cached(r, fromNetwork);
      if (item) out.push(item);
    }
    return out.sort((a, b) => a.time - b.time);
  }, [network, preserve]);
  const all = useMemo(() => mergeByTime([serverItems, consoleItems, networkItems]), [serverItems, consoleItems, networkItems]);

  const counts = useMemo(() => {
    const c = { server: 0, console: 0, network: 0, neemo: 0, errors: 0 };
    for (const i of all) {
      c[i.kind]++;
      if (i.level === 'error') c.errors++;
    }
    return c;
  }, [all]);

  const visible = useMemo(() => {
    const lower = q.toLowerCase();
    if (source === 'all' && !errorsOnly && !lower) return all;
    return all.filter(
      i => (source === 'all' || i.kind === source) && (!errorsOnly || i.level === 'error') && (!lower || i.text.toLowerCase().includes(lower))
    );
  }, [all, source, errorsOnly, q]);

  const [pinned, jump] = useStickToBottom(scrollRef, [visible]);

  const copyAll = async () => {
    const text = visible.map(i => `[${clockTime(i.time)}] ${TAG[i.kind]} ${i.text}${i.stack ? `\n${i.stack}` : ''}`).join('\n');
    if (await copyText(text)) toast('Logs copied', 'success');
  };
  const clear = () => {
    // Network failures stay: they are the Network tab's records (clear them there).
    clearLogs(project.id);
    clearConsole(project.id);
  };

  const empty = live ? 'Waiting for output…' : 'Start the project to see its dev server output, browser console and failed requests here.';

  return (
    <div className="panel">
      <div className="panel__toolbar">
        <SearchInput value={query} onChange={setQuery} size="sm" placeholder="Filter logs" />
        <Segmented
          size="sm"
          value={source}
          onChange={setSource}
          options={[
            { value: 'all', label: 'All' },
            { value: 'server', label: 'Server', count: counts.server || undefined },
            { value: 'console', label: 'Console', count: counts.console || undefined },
            { value: 'network', label: 'Network', count: counts.network || undefined },
            { value: 'neemo', label: 'Neemo' }
          ]}
        />
        <span className="spacer" />
        <Switch size="sm" checked={errorsOnly} onChange={setErrorsOnly} label="Errors only" />
        <Switch size="sm" checked={preserve} onChange={setPreserve} label="Preserve log" title="Keep browser messages from previous page loads" />
        <IconButton label="Copy visible logs" size="sm" onClick={copyAll} disabled={!visible.length}>
          <Copy size={14} />
        </IconButton>
        <IconButton label="Clear server output and console" size="sm" onClick={clear} disabled={!logs.length && !consoleEntries.length}>
          <Trash2 size={14} />
        </IconButton>
        {session && (
          <Button size="sm" variant="secondary" icon={<TerminalSquare size={13} />} onClick={() => openDevTools(project.id, 'console')}>
            DevTools
          </Button>
        )}
      </div>

      <div ref={scrollRef} className="terminal">
        {visible.length === 0 ? (
          <div className="term-empty">{all.length === 0 ? empty : 'Nothing matches the current filter.'}</div>
        ) : (
          visible.map(i => <LogRow key={i.id} item={i} query={q} />)
        )}
      </div>

      {!pinned && visible.length > 0 && (
        <Button size="sm" variant="secondary" className="jump-latest" icon={<ArrowDownToLine size={13} />} onClick={jump}>
          Jump to latest
        </Button>
      )}

      <div className="panel__footer">
        <span>
          <b>{visible.length}</b> {visible.length === all.length ? 'lines' : `of ${all.length} lines`}
        </span>
        {counts.errors > 0 && (
          <span className="text-danger">
            <b className="text-danger">{counts.errors}</b> errors
          </span>
        )}
        <span className="spacer" />
        <span>{pinned ? 'Following new output' : 'Paused — scrolled up'}</span>
      </div>
    </div>
  );
});
