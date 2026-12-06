import React, { useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Copy, Trash2 } from 'lucide-react';
import { LogEntry } from '../../../shared/types';
import { useDebounced, useStickToBottom } from '../../lib/hooks';
import { clockTime, copyText } from '../../lib/format';
import { Button, IconButton, SearchInput, Segmented } from '../ui';

type StreamFilter = 'all' | 'errors' | 'system';

export function highlight(text: string, query: string): React.ReactNode {
  if (!query) return text;
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  const parts: React.ReactNode[] = [];
  let i = 0;
  let idx = lower.indexOf(q);
  let key = 0;
  while (idx !== -1 && key < 50) {
    if (idx > i) parts.push(text.slice(i, idx));
    parts.push(
      <mark key={key++} className="hl">
        {text.slice(idx, idx + q.length)}
      </mark>
    );
    i = idx + q.length;
    idx = lower.indexOf(q, i);
  }
  parts.push(text.slice(i));
  return parts;
}

/**
 * One output line. Memoized: when a batch arrives only the new lines render —
 * the thousands already on screen are skipped (formatting their timestamps and
 * highlights again was the main cost of following a busy dev server).
 */
const TermLine = React.memo(function TermLine({ entry, query, showProject }: { entry: LogEntry; query: string; showProject?: boolean }) {
  return (
    <div className={`term-line term-line--${entry.stream}${entry.isError ? ' term-line--error' : ''}`}>
      <span className="term-line__time">{clockTime(entry.timestamp)}</span>
      {showProject && <span className="term-line__project">{entry.projectName}</span>}
      <span className="term-line__text">{highlight(entry.text.replace(/\n$/, ''), query)}</span>
    </div>
  );
});

export const TerminalPanel = React.memo(function TerminalPanel({
  logs,
  showProject,
  onClear,
  toolbarStart,
  emptyText = 'No output yet.',
  onCopied
}: {
  logs: LogEntry[];
  showProject?: boolean;
  onClear?: () => void;
  toolbarStart?: React.ReactNode;
  emptyText?: React.ReactNode;
  onCopied?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [stream, setStream] = useState<StreamFilter>('all');
  const q = useDebounced(query, 120).trim();
  const scrollRef = useRef<HTMLDivElement>(null);

  const errorCount = useMemo(() => {
    let n = 0;
    for (const l of logs) if (l.isError) n++;
    return n;
  }, [logs]);

  const visible = useMemo(() => {
    const lower = q.toLowerCase();
    // No filter: the logs array itself (no copy, and its identity only changes with new output).
    if (stream === 'all' && !lower) return logs;
    return logs.filter(l => {
      if (stream === 'errors' && !l.isError) return false;
      if (stream === 'system' && l.stream !== 'system') return false;
      if (lower && !l.text.toLowerCase().includes(lower) && !(showProject && l.projectName.toLowerCase().includes(lower))) return false;
      return true;
    });
  }, [logs, stream, q, showProject]);

  const [pinned, jump] = useStickToBottom(scrollRef, [visible]);

  const copyAll = async () => {
    const text = visible
      .map(l => `[${clockTime(l.timestamp)}]${showProject ? ` [${l.projectName}]` : ''} ${l.text}`)
      .join('\n');
    if (await copyText(text)) onCopied?.();
  };

  return (
    <div className="panel">
      <div className="panel__toolbar">
        {toolbarStart}
        <SearchInput value={query} onChange={setQuery} size="sm" placeholder="Search output" />
        <Segmented
          size="sm"
          value={stream}
          onChange={setStream}
          options={[
            { value: 'all', label: 'All' },
            { value: 'errors', label: 'Errors', count: errorCount },
            { value: 'system', label: 'Neemo' }
          ]}
        />
        <span className="spacer" />
        <IconButton label="Copy visible output" size="sm" onClick={copyAll} disabled={!visible.length}>
          <Copy size={14} />
        </IconButton>
        {onClear && (
          <IconButton label="Clear output" size="sm" onClick={onClear} disabled={!logs.length}>
            <Trash2 size={14} />
          </IconButton>
        )}
      </div>

      <div ref={scrollRef} className="terminal">
        {visible.length === 0 ? (
          <div className="term-empty">{logs.length === 0 ? emptyText : 'No lines match the current filter.'}</div>
        ) : (
          visible.map(l => <TermLine key={l.id} entry={l} query={q} showProject={showProject} />)
        )}
      </div>

      {!pinned && visible.length > 0 && (
        <Button size="sm" variant="secondary" className="jump-latest" icon={<ArrowDownToLine size={13} />} onClick={jump}>
          Jump to latest
        </Button>
      )}

      <div className="panel__footer">
        <span>
          <b>{visible.length}</b> {visible.length === logs.length ? 'lines' : `of ${logs.length} lines`}
        </span>
        {errorCount > 0 && (
          <span className="text-danger">
            <b className="text-danger">{errorCount}</b> error lines
          </span>
        )}
        <span className="spacer" />
        <span>{pinned ? 'Following new output' : 'Paused — scrolled up'}</span>
      </div>
    </div>
  );
});
