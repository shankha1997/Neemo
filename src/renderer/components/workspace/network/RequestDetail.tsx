import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, ClipboardCopy, LoaderCircle, WrapText, X } from 'lucide-react';
import { NetworkEntryDetails, NetworkRequestEntry } from '../../../../shared/types';
import { toHeaderPairs } from '../../../../shared/curl-generator';
import { useHubActions } from '../../../context/ProjectHubContext';
import { clockTime, copyText, formatBytes, formatMs } from '../../../lib/format';
import { useDebounced } from '../../../lib/hooks';
import { Button, CopyButton, Dropdown, IconButton, Segmented, Tabs } from '../../ui';
import { JsonTree, tryParseJson } from './JsonTree';
import { copyMenuItems, loadDetails } from './copy';
import { DetailSearchBar, DetailSearchContext, MAX_RANGES, useDetailHighlights } from './DetailSearch';
import { countInTexts, countJsonMatches, countMatches, hasMatchFrom } from './searchText';

export type DetailTab = 'headers' | 'payload' | 'preview' | 'response' | 'timing' | 'messages';

const MAX_TEXT = 300_000;

function statusTone(e: NetworkRequestEntry): string {
  if (e.failed || e.status >= 400) return 'var(--danger)';
  if (e.status >= 300) return 'var(--warning)';
  if (e.status >= 200) return 'var(--success)';
  return 'var(--text-3)';
}

const Section: React.FC<{
  title: string;
  count?: number;
  tools?: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
}> = ({ title, count, tools, defaultOpen = true, children }) => {
  const [open, setOpen] = useState(defaultOpen);
  // A new search opens collapsed sections so their matches show (they can be collapsed again).
  const query = useContext(DetailSearchContext);
  useEffect(() => {
    if (query) setOpen(true);
  }, [query]);
  return (
    <div className="net-section">
      <div className="net-section__head">
        <button type="button" className="row" style={{ gap: 6 }} onClick={() => setOpen(o => !o)}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {title}
          {count !== undefined && <span className="net-section__count">({count})</span>}
        </button>
        {open && tools && <span className="net-section__tools">{tools}</span>}
      </div>
      {open && <div className="net-section__body">{children}</div>}
    </div>
  );
};

const HeaderList: React.FC<{ headers?: Record<string, string> }> = ({ headers }) => {
  const pairs = toHeaderPairs(headers);
  if (!pairs.length) return <div className="subtle" style={{ fontSize: 'var(--text-xs)' }}>None</div>;
  return (
    <div className="hdr">
      {pairs.map(([k, v], i) => (
        <React.Fragment key={`${k}-${i}`}>
          <div className="hdr__name">{k}</div>
          <div className="hdr__value">{v}</div>
        </React.Fragment>
      ))}
    </div>
  );
};

const RawOrList: React.FC<{ headers?: Record<string, string> }> = ({ headers }) => {
  const [raw, setRaw] = useState(false);
  const text = toHeaderPairs(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  return (
    <>
      <div className="row" style={{ marginBottom: 6 }}>
        <Segmented
          size="sm"
          value={raw ? 'raw' : 'list'}
          onChange={v => setRaw(v === 'raw')}
          options={[
            { value: 'list', label: 'Parsed' },
            { value: 'raw', label: 'Raw' }
          ]}
        />
      </div>
      {raw ? <pre className="code-block">{text || '(none)'}</pre> : <HeaderList headers={headers} />}
    </>
  );
};

const TextBody: React.FC<{ text: string; wrap: boolean }> = ({ text, wrap }) => {
  const [full, setFull] = useState(false);
  const clipped = !full && text.length > MAX_TEXT;
  // Show everything when the search matches past the clipped part — unless the
  // visible part already has more matches than get highlighted (laying out a
  // multi-megabyte block is slow and would show nothing more).
  const query = useContext(DetailSearchContext);
  useEffect(() => {
    if (!query || !clipped || !hasMatchFrom(text, query, MAX_TEXT)) return;
    if (countMatches(text.slice(0, MAX_TEXT), query, MAX_RANGES) < MAX_RANGES) setFull(true);
  }, [query, clipped, text]);
  return (
    <>
      <pre className={`code-block${wrap ? '' : ' code-block--nowrap'}`}>{clipped ? text.slice(0, MAX_TEXT) : text}</pre>
      {clipped && (
        <div className="row" style={{ marginTop: 8 }} data-nosearch>
          <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
            Showing the first {formatBytes(MAX_TEXT)} of {formatBytes(text.length)}.
          </span>
          <Button size="xs" onClick={() => setFull(true)}>
            Show everything
          </Button>
        </div>
      )}
    </>
  );
};

function decodeBase64Text(b64: string): string {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
  } catch {
    return b64;
  }
}

function isTextual(mime = ''): boolean {
  return /json|text\/|xml|javascript|graphql|x-www-form-urlencoded|csv|yaml|svg/i.test(mime);
}

const TIMING_ROWS: Array<{ key: keyof NonNullable<NetworkRequestEntry['timing']>; label: string; color: string; group: string }> = [
  { key: 'queueing', label: 'Queueing', color: '#9aa0ab', group: 'Resource scheduling' },
  { key: 'stalled', label: 'Stalled', color: '#9aa0ab', group: 'Connection start' },
  { key: 'dns', label: 'DNS lookup', color: '#2bb5a5', group: 'Connection start' },
  { key: 'initialConnection', label: 'Initial connection', color: '#f2a33a', group: 'Connection start' },
  { key: 'ssl', label: 'SSL', color: '#c27cff', group: 'Connection start' },
  { key: 'requestSent', label: 'Request sent', color: '#5ab8ff', group: 'Request / response' },
  { key: 'waitingTTFB', label: 'Waiting for server response', color: '#3ecf8e', group: 'Request / response' },
  { key: 'contentDownload', label: 'Content download', color: '#3d8bff', group: 'Request / response' }
];

/** Memoized: scrolling the request list or new traffic doesn't re-render the open request unless it changed. */
export const RequestDetail = React.memo(function RequestDetail({ entry, tab, onTab, onClose }: {
  entry: NetworkRequestEntry;
  tab: DetailTab;
  onTab: (t: DetailTab) => void;
  onClose: () => void;
}) {
  const { toast } = useHubActions();
  const [details, setDetails] = useState<NetworkEntryDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [wrap, setWrap] = useState(true);
  const [prettyResponse, setPrettyResponse] = useState(true);
  const [payloadSource, setPayloadSource] = useState(false);
  const [showStack, setShowStack] = useState(false);

  const frameBucket = entry.type === 'socket' ? Math.floor((entry.frameCount || 0) / 5) : 0;

  useEffect(() => {
    setDetails(null);
    setLoading(true);
  }, [entry.id]);

  useEffect(() => {
    let cancelled = false;
    loadDetails(entry.projectId, entry.id)
      .then(d => {
        if (!cancelled) setDetails(d);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [entry.projectId, entry.id, entry.finished, frameBucket]);

  const query = useMemo(() => {
    try {
      const u = new URL(entry.url);
      return Array.from(u.searchParams.entries());
    } catch {
      return [];
    }
  }, [entry.url]);

  const isSocket = entry.type === 'socket';
  const hasPayload = !!entry.hasRequestBody || query.length > 0;
  const tabs = [
    { value: 'headers' as const, label: 'Headers' },
    ...(hasPayload ? [{ value: 'payload' as const, label: 'Payload' }] : []),
    ...(isSocket ? [{ value: 'messages' as const, label: 'Messages', count: entry.frameCount }] : []),
    ...(!isSocket ? [{ value: 'preview' as const, label: 'Preview' }, { value: 'response' as const, label: 'Response' }] : []),
    { value: 'timing' as const, label: 'Timing' }
  ];
  const activeTab: DetailTab = tabs.some(t => t.value === tab) ? tab : 'headers';

  const responseText = useMemo(() => {
    if (!details || details.responseBody === undefined) return undefined;
    if (details.responseBase64) return isTextual(entry.mimeType) ? decodeBase64Text(details.responseBody) : undefined;
    return details.responseBody;
  }, [details, entry.mimeType]);
  const responseJson = useMemo(() => tryParseJson(responseText), [responseText]);

  const requestText = useMemo(() => {
    if (!details || details.requestBody === undefined) return undefined;
    return details.requestBodyBase64 ? decodeBase64Text(details.requestBody) : details.requestBody;
  }, [details]);
  const requestJson = useMemo(() => tryParseJson(requestText), [requestText]);
  const formParams = useMemo(() => {
    const ct = Object.entries(entry.headers || {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '';
    if (!requestText || !/x-www-form-urlencoded/i.test(ct)) return null;
    try {
      return Array.from(new URLSearchParams(requestText).entries());
    } catch {
      return null;
    }
  }, [requestText, entry.headers]);

  // ------------------------------------------------------------- search

  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounced(searchInput, 120);
  // Clearing the box applies at once; typing is debounced.
  const searchQuery = searchInput.trim() && debouncedSearch.trim() ? debouncedSearch : '';
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const responseShown = useMemo(
    () => (responseJson.ok && prettyResponse ? JSON.stringify((responseJson as { ok: true; value: unknown }).value, null, 2) : responseText),
    [responseJson, prettyResponse, responseText]
  );

  /** Matches per tab, counted on the same text each tab renders (the active tab uses its live count). */
  const tabCounts = useMemo((): Partial<Record<DetailTab, number>> => {
    const q = searchQuery;
    if (!q) return {};
    const pairs = (h?: Record<string, string>) => toHeaderPairs(h).flatMap(([k, v]) => [k, v]);
    const general = [
      'Request URL', entry.url, 'Request method', entry.method,
      'Status code', entry.status ? `${entry.status} ${entry.statusText}` : entry.statusText, entry.fromCache ? `  (from ${entry.fromCache} cache)` : '',
      entry.errorText && (entry.failed || !entry.canceled ? 'Error' : 'Note'), entry.errorText, entry.errorText && entry.blockedReason ? ` — ${entry.blockedReason}` : '',
      entry.remoteAddress && 'Remote address', entry.remoteAddress,
      entry.protocol && 'Protocol', entry.protocol,
      entry.referrerPolicy && 'Referrer policy', entry.referrerPolicy,
      'Type', entry.resourceType || entry.type, entry.mimeType ? ` · ${entry.mimeType}` : '',
      'Initiator', entry.initiator || 'Other', showStack && entry.initiatorStack ? entry.initiatorStack.join('\n') : ''
    ];
    const counts: Partial<Record<DetailTab, number>> = {
      headers: countInTexts([...general, ...pairs(entry.responseHeaders), ...pairs(entry.headers)], q),
      timing: countInTexts(timingTexts(entry), q)
    };
    let payload = countInTexts(query.flatMap(([k, v]) => [k, v]), q);
    if (requestText !== undefined) {
      if (payloadSource || (!requestJson.ok && !formParams)) payload += countInTexts([requestText], q);
      else if (formParams) payload += countInTexts(formParams.flatMap(([k, v]) => [k, v]), q);
      else payload += countJsonMatches((requestJson as { ok: true; value: unknown }).value, q);
    }
    counts.payload = payload;
    if (details?.responseBody !== undefined && !/^image\//i.test(entry.mimeType || '')) {
      if (responseJson.ok) counts.preview = countJsonMatches((responseJson as { ok: true; value: unknown }).value, q);
      else if (!/html/i.test(entry.mimeType || '')) counts.preview = countInTexts([responseText], q);
    }
    counts.response = countInTexts([responseShown], q);
    counts.messages = countInTexts(
      (details?.frames || []).flatMap(f => [f.opcode === 2 ? '(binary frame)' : f.data, f.truncated ? ' …' : '']),
      q
    );
    return counts;
  }, [searchQuery, entry, details, query, requestText, requestJson, formParams, payloadSource, responseJson, responseText, responseShown, showStack]);

  const hl = useDetailHighlights(bodyRef, searchQuery, `${activeTab}|${entry.id}`);
  const countFor = (t: DetailTab) => (t === activeTab ? hl.count : tabCounts[t] || 0);
  const anyMatches = !!searchQuery && tabs.some(t => countFor(t.value) > 0);

  /** Next/previous match; past the last match of this tab, continue in the next tab that has matches. */
  const step = (dir: 1 | -1) => {
    if (!searchQuery) return;
    if (hl.count > 0 && (dir === 1 ? hl.active < hl.count - 1 : hl.active > 0)) {
      hl.go(hl.active + dir);
      return;
    }
    const order = tabs.map(t => t.value);
    const at = order.indexOf(activeTab);
    for (let s = 1; s < order.length; s++) {
      const next = order[(((at + dir * s) % order.length) + order.length) % order.length];
      if ((tabCounts[next] || 0) > 0) {
        hl.startAt(dir === 1 ? 'first' : 'last');
        onTab(next);
        return;
      }
    }
    if (hl.count > 0) hl.go(dir === 1 ? 0 : hl.count - 1);
  };
  const stepRef = useRef(step);
  stepRef.current = step;

  // Ctrl+F focuses the search; F3 / Shift+F3 step through matches.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === 'F3') {
        e.preventDefault();
        stepRef.current(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const displayTabs = searchQuery
    ? tabs.map(t => ({ ...t, count: countFor(t.value), tone: 'accent' as const }))
    : tabs;

  const bodyUnavailable = (
    <div className="subtle" style={{ fontSize: 'var(--text-sm)', padding: '8px 0' }} data-nosearch>
      {loading ? (
        <span className="row">
          <LoaderCircle size={14} className="spin" /> Loading from Chromium…
        </span>
      ) : (
        details?.responseBodyError || 'This request has no response data.'
      )}
    </div>
  );

  const notify = (text: string, type?: 'success' | 'error' | 'info') => toast(text, type);

  return (
    <div className="net__detail">
      <div className="net__detail-head">
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="net__detail-title">
            <span className={`method method--${entry.method}`}>{entry.method}</span>
            <span className="truncate" title={entry.url}>
              {entry.name || entry.url}
            </span>
            <CopyButton text={entry.name || entry.url} label="Copy name" size="xs" />
          </div>
          <div className="net__detail-url truncate" title={entry.url}>
            {entry.url}
          </div>
        </div>
        <Dropdown items={() => copyMenuItems(entry, notify, details || undefined)}>
          {props => (
            <Button size="sm" variant="secondary" icon={<ClipboardCopy size={13} />} {...props}>
              Copy as…
            </Button>
          )}
        </Dropdown>
        <IconButton label="Close details (Esc)" size="sm" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>

      <div className="net__detail-tabs">
        <Tabs value={activeTab} tabs={displayTabs} onChange={onTab} variant="sub" />
        <DetailSearchBar
          inputRef={searchRef}
          value={searchInput}
          onChange={setSearchInput}
          count={hl.count}
          active={hl.active}
          capped={hl.capped}
          anyMatches={anyMatches}
          onStep={step}
        />
      </div>

      <DetailSearchContext.Provider value={searchQuery}>
      <div ref={bodyRef} className="net__detail-body">
        {activeTab === 'headers' && (
          <>
            <Section title="General">
              <div className="hdr">
                <div className="hdr__name">Request URL</div>
                <div className="hdr__value">{entry.url}</div>
                <div className="hdr__name">Request method</div>
                <div className="hdr__value">{entry.method}</div>
                <div className="hdr__name">Status code</div>
                <div className="hdr__value" style={{ color: statusTone(entry) }}>
                  {entry.status ? `${entry.status} ${entry.statusText}` : entry.statusText}
                  {entry.fromCache ? `  (from ${entry.fromCache} cache)` : ''}
                </div>
                {entry.errorText && !entry.failed && entry.canceled && (
                  <>
                    <div className="hdr__name">Note</div>
                    <div className="hdr__value subtle">
                      The page canceled this request after the response arrived ({entry.errorText}). The server answered; Chrome shows it
                      the same way.
                    </div>
                  </>
                )}
                {entry.errorText && (entry.failed || !entry.canceled) && (
                  <>
                    <div className="hdr__name">Error</div>
                    <div className="hdr__value text-danger">
                      {entry.errorText}
                      {entry.blockedReason ? ` — ${entry.blockedReason}` : ''}
                    </div>
                  </>
                )}
                {entry.remoteAddress && (
                  <>
                    <div className="hdr__name">Remote address</div>
                    <div className="hdr__value">{entry.remoteAddress}</div>
                  </>
                )}
                {entry.protocol && (
                  <>
                    <div className="hdr__name">Protocol</div>
                    <div className="hdr__value">{entry.protocol}</div>
                  </>
                )}
                {entry.referrerPolicy && (
                  <>
                    <div className="hdr__name">Referrer policy</div>
                    <div className="hdr__value">{entry.referrerPolicy}</div>
                  </>
                )}
                <div className="hdr__name">Type</div>
                <div className="hdr__value">
                  {entry.resourceType || entry.type}
                  {entry.mimeType ? ` · ${entry.mimeType}` : ''}
                </div>
                <div className="hdr__name">Initiator</div>
                <div className="hdr__value">
                  {entry.initiator || 'Other'}
                  {entry.initiatorStack && entry.initiatorStack.length > 0 && (
                    <>
                      {' '}
                      <button type="button" className="link-btn" onClick={() => setShowStack(s => !s)}>
                        {showStack ? 'hide stack' : 'show stack'}
                      </button>
                      {showStack && <pre className="code-block" style={{ marginTop: 6 }}>{entry.initiatorStack.join('\n')}</pre>}
                    </>
                  )}
                </div>
              </div>
            </Section>
            <Section
              title="Response headers"
              count={toHeaderPairs(entry.responseHeaders).length}
              tools={<CopyButton size="xs" label="Copy response headers" text={() => toHeaderPairs(entry.responseHeaders).map(([k, v]) => `${k}: ${v}`).join('\n')} />}
            >
              {entry.responseHeaders ? <RawOrList headers={entry.responseHeaders} /> : <div className="subtle" style={{ fontSize: 'var(--text-xs)' }} data-nosearch>No response yet.</div>}
            </Section>
            <Section
              title="Request headers"
              count={toHeaderPairs(entry.headers).length}
              tools={<CopyButton size="xs" label="Copy request headers" text={() => toHeaderPairs(entry.headers).map(([k, v]) => `${k}: ${v}`).join('\n')} />}
            >
              <RawOrList headers={entry.headers} />
            </Section>
          </>
        )}

        {activeTab === 'payload' && (
          <>
            {query.length > 0 && (
              <Section title="Query string parameters" count={query.length}>
                <div className="hdr">
                  {query.map(([k, v], i) => (
                    <React.Fragment key={`${k}-${i}`}>
                      <div className="hdr__name">{k}</div>
                      <div className="hdr__value">{v}</div>
                    </React.Fragment>
                  ))}
                </div>
              </Section>
            )}
            {entry.hasRequestBody && (
              <Section
                title={formParams ? 'Form data' : 'Request payload'}
                tools={
                  <>
                    {(requestJson.ok || formParams) && (
                      <Segmented
                        size="sm"
                        value={payloadSource ? 'source' : 'parsed'}
                        onChange={v => setPayloadSource(v === 'source')}
                        options={[
                          { value: 'parsed', label: 'Parsed' },
                          { value: 'source', label: 'Source' }
                        ]}
                      />
                    )}
                    {requestText !== undefined && <CopyButton size="xs" label="Copy request body" text={requestText} />}
                  </>
                }
              >
                {requestText === undefined ? (
                  <div className="subtle" style={{ fontSize: 'var(--text-sm)' }} data-nosearch>
                    {loading ? 'Loading…' : 'The request body is not available.'}
                  </div>
                ) : payloadSource || (!requestJson.ok && !formParams) ? (
                  <TextBody text={requestText} wrap />
                ) : formParams ? (
                  <div className="hdr">
                    {formParams.map(([k, v], i) => (
                      <React.Fragment key={`${k}-${i}`}>
                        <div className="hdr__name">{k}</div>
                        <div className="hdr__value">{v}</div>
                      </React.Fragment>
                    ))}
                  </div>
                ) : (
                  <JsonTree data={(requestJson as { ok: true; value: unknown }).value} defaultOpenDepth={3} />
                )}
              </Section>
            )}
          </>
        )}

        {activeTab === 'preview' &&
          (details?.responseBody === undefined ? (
            bodyUnavailable
          ) : /^image\//i.test(entry.mimeType || '') ? (
            <div className="col" style={{ alignItems: 'flex-start' }}>
              <img
                className="preview-image"
                alt={entry.name}
                src={
                  details.responseBase64
                    ? `data:${entry.mimeType};base64,${details.responseBody}`
                    : `data:${entry.mimeType};charset=utf-8,${encodeURIComponent(details.responseBody)}`
                }
              />
              <span className="subtle" style={{ fontSize: 'var(--text-xs)' }} data-nosearch>
                {entry.mimeType} · {formatBytes(entry.sizeBytes)}
              </span>
            </div>
          ) : responseJson.ok ? (
            <JsonTree data={(responseJson as { ok: true; value: unknown }).value} />
          ) : /html/i.test(entry.mimeType || '') && responseText ? (
            <iframe className="preview-frame" sandbox="" srcDoc={responseText} title="HTML preview" />
          ) : responseText !== undefined ? (
            <TextBody text={responseText} wrap />
          ) : (
            <div className="subtle" style={{ fontSize: 'var(--text-sm)' }} data-nosearch>
              Binary response ({entry.mimeType || 'unknown type'}, {formatBytes(entry.sizeBytes)}) — no preview available.
            </div>
          ))}

        {activeTab === 'response' &&
          (responseText === undefined ? (
            details?.responseBody !== undefined && details.responseBase64 ? (
              <div className="subtle" style={{ fontSize: 'var(--text-sm)' }} data-nosearch>
                Binary response ({entry.mimeType || 'unknown type'}, {formatBytes(entry.sizeBytes)}).
              </div>
            ) : (
              bodyUnavailable
            )
          ) : (
            <>
              <div className="row" style={{ marginBottom: 8 }} data-nosearch>
                {responseJson.ok && (
                  <Segmented
                    size="sm"
                    value={prettyResponse ? 'pretty' : 'raw'}
                    onChange={v => setPrettyResponse(v === 'pretty')}
                    options={[
                      { value: 'pretty', label: 'Pretty' },
                      { value: 'raw', label: 'Raw' }
                    ]}
                  />
                )}
                <span className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
                  {formatBytes(responseText.length)}
                </span>
                <span className="spacer" />
                <IconButton label={wrap ? 'Disable line wrap' : 'Wrap lines'} size="sm" active={wrap} onClick={() => setWrap(w => !w)}>
                  <WrapText size={14} />
                </IconButton>
                <CopyButton label="Copy response" text={responseText} />
              </div>
              <TextBody text={responseShown ?? responseText} wrap={wrap} />
            </>
          ))}

        {activeTab === 'messages' && (
          <div className="frames">
            {!details?.frames?.length ? (
              <div className="subtle" style={{ fontFamily: 'var(--font-sans)', fontSize: 'var(--text-sm)' }} data-nosearch>
                {loading ? 'Loading…' : 'No messages yet.'}
              </div>
            ) : (
              details.frames
                .slice()
                .reverse()
                .map((f, i) => (
                  <div key={i} className={`frame frame--${f.direction}`} title={f.direction === 'sent' ? 'Sent' : 'Received'}>
                    {f.direction === 'sent' ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
                    <span
                      className="frame__data"
                      onDoubleClick={async () => {
                        if (await copyText(f.data)) toast('Message copied', 'success');
                      }}
                    >
                      {f.opcode === 2 ? '(binary frame)' : f.data}
                      {f.truncated ? ' …' : ''}
                    </span>
                    <span className="frame__time" data-nosearch>
                      {clockTime(f.timestamp, true)}
                    </span>
                  </div>
                ))
            )}
          </div>
        )}

        {activeTab === 'timing' && <TimingView entry={entry} />}
      </div>
      </DetailSearchContext.Provider>
    </div>
  );
});

/** Everything the Timing tab shows, as text (shared by the view and the search counts). */
function timingModel(entry: NetworkRequestEntry) {
  const t = entry.timing;
  const rows = TIMING_ROWS.filter(r => typeof t?.[r.key] === 'number');
  const total = rows.reduce((sum, r) => sum + (t?.[r.key] || 0), 0) || entry.timeMs || 1;
  let offset = 0;
  let lastGroup = '';
  return {
    started: `${new Date(entry.timestamp).toLocaleString([], { hour12: false })}.${String(entry.timestamp % 1000).padStart(3, '0')}`,
    duration: entry.finished ? formatMs(entry.timeMs) : 'In progress…',
    transferred: entry.fromCache ? `served from ${entry.fromCache} cache` : formatBytes(entry.transferredBytes),
    resource: entry.sizeBytes ? ` · ${formatBytes(entry.sizeBytes)} resource` : '',
    empty:
      !t || rows.length === 0
        ? entry.fromCache
          ? 'Served from cache — no network timing.'
          : entry.finished
            ? 'Chromium did not report a timing breakdown for this request.'
            : 'Timing becomes available when the request completes.'
        : null,
    rows: rows.map(r => {
      const value = t?.[r.key] || 0;
      const row = {
        ...r,
        valueText: formatMs(value),
        left: (offset / total) * 100,
        width: Math.max(0.4, (value / total) * 100),
        group: r.group !== lastGroup ? r.group : null
      };
      offset += value;
      lastGroup = r.group;
      return row;
    }),
    totalText: formatMs(entry.timeMs)
  };
}

function timingTexts(entry: NetworkRequestEntry): string[] {
  const m = timingModel(entry);
  const texts = ['Started', m.started, 'Total duration', m.duration, 'Transferred', m.transferred, m.resource];
  if (m.empty) return [...texts, m.empty];
  for (const r of m.rows) texts.push(r.group || '', r.label, r.valueText);
  return [...texts, 'Total', m.totalText];
}

const TimingView: React.FC<{ entry: NetworkRequestEntry }> = ({ entry }) => {
  const m = timingModel(entry);
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="kv">
        <dt>Started</dt>
        <dd>{m.started}</dd>
        <dt>Total duration</dt>
        <dd>{m.duration}</dd>
        <dt>Transferred</dt>
        <dd>
          {m.transferred}
          {m.resource}
        </dd>
      </div>
      {m.empty ? (
        <div className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
          {m.empty}
        </div>
      ) : (
        <div className="timing">
          {m.rows.map(r => (
            <React.Fragment key={r.key}>
              {r.group && <div className="timing__group">{r.group}</div>}
              <span>{r.label}</span>
              <div className="timing__track">
                <div className="timing__bar" style={{ left: `${r.left}%`, width: `${r.width}%`, background: r.color }} />
              </div>
              <span className="timing__value">{r.valueText}</span>
            </React.Fragment>
          ))}
          <div className="timing__total">
            <span>Total</span>
            <span className="tnum">{m.totalText}</span>
          </div>
        </div>
      )}
    </div>
  );
};
