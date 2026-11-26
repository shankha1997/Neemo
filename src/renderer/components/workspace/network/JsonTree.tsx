import React, { useContext, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { DetailSearchContext } from './DetailSearch';
import { lastMatchingChild } from './searchText';

const PAGE = 100;

function Primitive({ value }: { value: unknown }) {
  if (value === null) return <span className="json__null">null</span>;
  switch (typeof value) {
    case 'string':
      return <span className="json__string">"{value}"</span>;
    case 'number':
      return <span className="json__number">{String(value)}</span>;
    case 'boolean':
      return <span className="json__bool">{String(value)}</span>;
    default:
      return <span className="json__null">{String(value)}</span>;
  }
}

const Node: React.FC<{ name?: string; value: unknown; depth: number; last: boolean; defaultOpenDepth: number }> = ({
  name,
  value,
  depth,
  last,
  defaultOpenDepth
}) => {
  const isObject = value !== null && typeof value === 'object';
  const isArray = Array.isArray(value);
  const [open, setOpen] = useState(depth < defaultOpenDepth);
  const [limit, setLimit] = useState(PAGE);

  // While searching, open this node (and page far enough) when a child's key or subtree matches.
  const query = useContext(DetailSearchContext);
  const lastMatch = useMemo(() => (isObject && query ? lastMatchingChild(value, query) : -1), [isObject, value, query]);
  useEffect(() => {
    if (lastMatch < 0) return;
    setOpen(true);
    setLimit(l => (lastMatch >= l ? Math.ceil((lastMatch + 1) / PAGE) * PAGE : l));
  }, [lastMatch]);

  const keyLabel =
    name !== undefined ? (
      <>
        <span className="json__key">{name}</span>
        <span className="json__punct">: </span>
      </>
    ) : null;

  if (!isObject) {
    return (
      <div className="json__line" style={{ paddingLeft: depth * 14 }}>
        <span className="json__spacer" />
        <span>
          {keyLabel}
          <Primitive value={value} />
          {!last && <span className="json__punct">,</span>}
        </span>
      </div>
    );
  }

  const entries = isArray ? (value as unknown[]).map((v, i) => [String(i), v] as const) : Object.entries(value as object);
  const [openCh, closeCh] = isArray ? ['[', ']'] : ['{', '}'];

  if (entries.length === 0) {
    return (
      <div className="json__line" style={{ paddingLeft: depth * 14 }}>
        <span className="json__spacer" />
        <span>
          {keyLabel}
          <span className="json__punct">
            {openCh}
            {closeCh}
          </span>
          {!last && <span className="json__punct">,</span>}
        </span>
      </div>
    );
  }

  const summary = isArray ? `Array(${entries.length})` : `{…} ${entries.length} ${entries.length === 1 ? 'key' : 'keys'}`;

  return (
    <>
      <div className="json__line" style={{ paddingLeft: depth * 14 }}>
        <span className="json__toggle" onClick={() => setOpen(o => !o)}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </span>
        <span>
          {keyLabel}
          {open ? (
            <span className="json__punct">{openCh}</span>
          ) : (
            <>
              <span className="json__summary" onClick={() => setOpen(true)}>
                {summary}
              </span>
              {!last && <span className="json__punct">,</span>}
            </>
          )}
        </span>
      </div>
      {open && (
        <>
          {entries.slice(0, limit).map(([k, v], i) => (
            <Node
              key={k}
              name={isArray ? undefined : k}
              value={v}
              depth={depth + 1}
              last={i === Math.min(entries.length, limit) - 1 && limit >= entries.length}
              defaultOpenDepth={defaultOpenDepth}
            />
          ))}
          {entries.length > limit && (
            <div style={{ paddingLeft: (depth + 1) * 14 }}>
              <button type="button" className="link-btn json__more" onClick={() => setLimit(l => l + PAGE * 5)}>
                Show {Math.min(PAGE * 5, entries.length - limit)} more of {entries.length - limit} remaining
              </button>
            </div>
          )}
          <div className="json__line" style={{ paddingLeft: depth * 14 }}>
            <span className="json__spacer" />
            <span className="json__punct">
              {closeCh}
              {!last && ','}
            </span>
          </div>
        </>
      )}
    </>
  );
};

export const JsonTree: React.FC<{ data: unknown; defaultOpenDepth?: number }> = ({ data, defaultOpenDepth = 2 }) => (
  <div className="json">
    <Node value={data} depth={0} last defaultOpenDepth={defaultOpenDepth} />
  </div>
);

export function tryParseJson(text: string | undefined): { ok: true; value: unknown } | { ok: false } {
  if (!text) return { ok: false };
  const t = text.trim();
  if (!(t.startsWith('{') || t.startsWith('['))) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(t) };
  } catch {
    return { ok: false };
  }
}
