import React, { useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ChevronDown, ChevronRight, CircleAlert, Compass, Copy, Globe, Info, Play, TerminalSquare, Trash2, TriangleAlert, Bug } from 'lucide-react';
import { ConsoleEntry, ProjectMetadata } from '../../../shared/types';
import { useProjectHub } from '../../context/ProjectHubContext';
import { latestLoadId, useConsole } from '../../store/feeds';
import { useDebounced, useStickToBottom, useStoredState } from '../../lib/hooks';
import { clockTime, copyText, projectName } from '../../lib/format';
import { Button, EmptyState, IconButton, SearchInput, Segmented, Switch } from '../ui';

type LevelFilter = 'all' | 'error' | 'warning' | 'info' | 'verbose';

function fileLabel(url?: string, line?: number): string {
  if (!url) return '';
  let name = url;
  try {
    const u = new URL(url);
    const segs = u.pathname.split('/').filter(Boolean);
    name = segs[segs.length - 1] || u.host;
  } catch {
    /* keep raw */
  }
  return line ? `${name}:${line}` : name;
}

const LevelIcon: React.FC<{ entry: ConsoleEntry }> = ({ entry }) => {
  if (entry.source === 'navigation') return <Compass size={13} />;
  if (entry.level === 'error') return entry.source === 'exception' ? <Bug size={13} /> : <CircleAlert size={13} />;
  if (entry.level === 'warning') return <TriangleAlert size={13} />;
  if (entry.level === 'verbose') return <TerminalSquare size={13} />;
  return <Info size={13} />;
};

/** Memoized: a new batch renders only the new rows, not every message already on screen. */
const Row = React.memo(function Row({ entry, showTime }: { entry: ConsoleEntry; showTime: boolean }) {
  const [open, setOpen] = useState(entry.source === 'exception');
  const cls = entry.source === 'navigation' ? 'con-row--navigation' : `con-row--${entry.level}`;
  return (
    <div className={`con-row ${cls}`}>
      <span className="con-row__icon">
        <LevelIcon entry={entry} />
      </span>
      <div className="con-row__main">
        <div className="con-row__text">
          {entry.text || ' '}
          {entry.stack && (
            <button type="button" className="con-row__toggle" onClick={() => setOpen(o => !o)} title={open ? 'Hide stack trace' : 'Show stack trace'}>
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          )}
        </div>
        {open && entry.stack && <div className="con-row__stack">{entry.stack}</div>}
      </div>
      <div className="con-row__meta">
        {entry.url && entry.source !== 'navigation' && (
          <span className="con-row__src" title={`${entry.url}${entry.lineNumber ? `:${entry.lineNumber}` : ''}`}>
            {fileLabel(entry.url, entry.lineNumber)}
          </span>
        )}
        {showTime && <span className="tnum">{clockTime(entry.timestamp, true)}</span>}
      </div>
    </div>
  );
});

export const ConsolePanel = React.memo(function ConsolePanel({ project }: { project: ProjectMetadata }) {
  const { browserSessions, openInBrowser, openDevTools, clearConsole, toast } = useProjectHub();
  const entries = useConsole(project.id);
  const [level, setLevel] = useState<LevelFilter>('all');
  const [query, setQuery] = useState('');
  const q = useDebounced(query, 120).trim().toLowerCase();
  const [preserve, setPreserve] = useStoredState('neemo.console.preserve', true);
  const [showTime, setShowTime] = useStoredState('neemo.console.time', true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const session = browserSessions[project.id];

  const latest = useMemo(() => latestLoadId(entries), [entries]);
  const base = useMemo(() => (preserve ? entries : entries.filter(e => (e.loadId || 0) === latest)), [entries, preserve, latest]);

  const counts = useMemo(() => {
    const c = { error: 0, warning: 0, info: 0, verbose: 0 };
    for (const e of base) if (e.source !== 'navigation') c[e.level]++;
    return c;
  }, [base]);

  const visible = useMemo(
    () =>
      base.filter(e => {
        if (level !== 'all' && e.source !== 'navigation' && e.level !== level) return false;
        if (level !== 'all' && e.source === 'navigation') return false;
        if (q && !e.text.toLowerCase().includes(q) && !(e.url || '').toLowerCase().includes(q)) return false;
        return true;
      }),
    [base, level, q]
  );

  const [pinned, jump] = useStickToBottom(scrollRef, [visible]);
  const live = project.status === 'running' || project.status === 'starting';

  const copyAll = async () => {
    const text = visible
      .map(e => `[${clockTime(e.timestamp, true)}] ${e.level.toUpperCase()} ${e.text}${e.url ? `  (${fileLabel(e.url, e.lineNumber)})` : ''}${e.stack ? `\n${e.stack}` : ''}`)
      .join('\n');
    if (await copyText(text)) toast('Console copied', 'success');
  };

  return (
    <div className="panel">
      <div className="panel__toolbar">
        <Segmented
          size="sm"
          value={level}
          onChange={setLevel}
          options={[
            { value: 'all', label: 'All' },
            { value: 'error', label: 'Errors', count: counts.error },
            { value: 'warning', label: 'Warnings', count: counts.warning },
            { value: 'info', label: 'Info', count: counts.info },
            { value: 'verbose', label: 'Verbose', count: counts.verbose }
          ]}
        />
        <SearchInput value={query} onChange={setQuery} size="sm" placeholder="Filter messages" />
        <span className="spacer" />
        <Switch size="sm" checked={showTime} onChange={setShowTime} label="Timestamps" />
        <Switch size="sm" checked={preserve} onChange={setPreserve} label="Preserve log" title="Keep messages from previous page loads" />
        <IconButton label="Copy visible messages" size="sm" onClick={copyAll} disabled={!visible.length}>
          <Copy size={14} />
        </IconButton>
        <IconButton label="Clear console" size="sm" onClick={() => clearConsole(project.id)} disabled={!entries.length}>
          <Trash2 size={14} />
        </IconButton>
        {session && (
          <Button size="sm" variant="secondary" icon={<TerminalSquare size={13} />} onClick={() => openDevTools(project.id, 'console')}>
            Open DevTools
          </Button>
        )}
      </div>

      {entries.length === 0 ? (
        <EmptyState
          fill
          icon={<TerminalSquare size={22} />}
          title={session ? 'No console messages yet' : 'Open the app in the Neemo browser'}
          text={
            session
              ? 'console.log calls, uncaught exceptions, failed resources and browser warnings from the page appear here as they happen.'
              : 'Neemo captures console output, errors and warnings from the page through the Chrome DevTools Protocol — nothing is injected into your app.'
          }
          actions={
            !session && (
              <Button variant="primary" icon={live ? <Globe size={15} /> : <Play size={15} />} onClick={() => openInBrowser(project)}>
                {live ? 'Open in Neemo browser' : `Start ${projectName(project)} & open`}
              </Button>
            )
          }
        />
      ) : (
        <div ref={scrollRef} className="console">
          {visible.length === 0 ? (
            <div className="term-empty" style={{ color: 'var(--text-3)' }}>
              No messages match the filters.
            </div>
          ) : (
            visible.map(e => <Row key={e.id} entry={e} showTime={showTime} />)
          )}
        </div>
      )}

      {!pinned && visible.length > 0 && (
        <Button size="sm" variant="secondary" className="jump-latest" icon={<ArrowDownToLine size={13} />} onClick={jump}>
          Jump to latest
        </Button>
      )}

      <div className="panel__footer">
        <span>
          <b>{visible.length}</b> {visible.length === base.length ? 'messages' : `of ${base.length} messages`}
        </span>
        {counts.error > 0 && (
          <span className="text-danger">
            <b className="text-danger">{counts.error}</b> errors
          </span>
        )}
        {counts.warning > 0 && (
          <span className="text-warning">
            <b className="text-warning">{counts.warning}</b> warnings
          </span>
        )}
        <span className="spacer" />
        <span>{session ? 'Live from the Neemo browser' : 'Browser not open'}</span>
      </div>
    </div>
  );
});
