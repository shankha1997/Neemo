import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardPaste, Copy, FileUp, Plus, Send, Square, Trash2, Wand2, X } from 'lucide-react';
import {
  API_METHODS,
  ApiBodyMode,
  ApiFormField,
  ApiKeyValue,
  ApiRawLanguage,
  ApiRequestSpec,
  ApiResponse,
  emptyRequest,
  kv,
  newId,
  paramsFromUrl,
  parseCurl,
  requestToCurl,
  urlWithParams
} from '../../../shared/api-client';
import { useHubActions } from '../../context/ProjectHubContext';
import { formatBytes, formatMs } from '../../lib/format';
import { useNow } from '../../lib/hooks';
import { Button, CopyButton, Dialog, EmptyState, IconButton, Segmented, Tabs } from '../ui';
import { JsonTree, tryParseJson } from '../workspace/network/JsonTree';

const STORE_KEY = 'neemo.api.requests';
const ACTIVE_KEY = 'neemo.api.active';

type ReqTab = 'params' | 'headers' | 'body';
type ResTab = 'body' | 'headers';

function loadRequests(): ApiRequestSpec[] {
  try {
    const list = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    if (Array.isArray(list) && list.length) return list;
  } catch {
    /* corrupted: start fresh */
  }
  return [emptyRequest()];
}

function looksLikeCurl(text: string): boolean {
  return /^\s*curl(\.exe)?\s/i.test(text);
}

export const ApiClientView: React.FC = () => {
  const { toast } = useHubActions();
  const [requests, setRequests] = useState<ApiRequestSpec[]>(loadRequests);
  const [activeId, setActiveId] = useState<string>(() => localStorage.getItem(ACTIVE_KEY) || '');
  const [responses, setResponses] = useState<Record<string, ApiResponse>>({});
  const [sending, setSending] = useState<Record<string, string>>({}); // request id → send id
  const [importOpen, setImportOpen] = useState(false);
  const [sendStart, setSendStart] = useState<Record<string, number>>({}); // request id → when Send was pressed

  const active = requests.find(r => r.id === activeId) ?? requests[0];

  // Persist (debounced: typing in a body shouldn't write localStorage per key).
  useEffect(() => {
    const t = setTimeout(() => localStorage.setItem(STORE_KEY, JSON.stringify(requests)), 300);
    return () => clearTimeout(t);
  }, [requests]);
  useEffect(() => {
    if (active) localStorage.setItem(ACTIVE_KEY, active.id);
  }, [active]);

  const update = useCallback(
    (patch: Partial<ApiRequestSpec>) =>
      setRequests(list => list.map(r => (r.id === active.id ? { ...r, ...patch, updatedAt: Date.now() } : r))),
    [active?.id]
  );

  const addRequest = (req: ApiRequestSpec = emptyRequest()) => {
    setRequests(list => [req, ...list]);
    setActiveId(req.id);
  };

  const removeRequest = (id: string) => {
    setRequests(list => {
      const next = list.filter(r => r.id !== id);
      return next.length ? next : [emptyRequest()];
    });
  };

  const importCurl = (text: string, asNew: boolean): boolean => {
    try {
      const { request, warnings } = parseCurl(text);
      if (asNew) addRequest(request);
      else setRequests(list => list.map(r => (r.id === active.id ? { ...request, id: r.id } : r)));
      const fields = request.bodyMode === 'form-data' ? `${request.formData.length} form fields` : request.bodyMode === 'none' ? 'no body' : `${request.bodyMode} body`;
      toast(`Imported cURL: ${request.headers.length} headers, ${fields}${warnings.length ? ` (${warnings.length} notes)` : ''}`, 'success');
      return true;
    } catch (err) {
      toast((err as Error).message, 'error');
      return false;
    }
  };

  const send = async () => {
    if (!active.url.trim() || sending[active.id]) return;
    const sendId = newId();
    const reqId = active.id;
    setSending(s => ({ ...s, [reqId]: sendId }));
    setSendStart(t => ({ ...t, [reqId]: Date.now() }));
    try {
      const res = await window.projectHubAPI.apiSend(sendId, active);
      setResponses(r => ({ ...r, [reqId]: res }));
    } catch (err) {
      const error = (err as Error)?.message || String(err);
      setResponses(r => ({ ...r, [reqId]: { status: 0, statusText: '', headers: [], body: '', bodyEncoding: 'text', sizeBytes: 0, timeMs: 0, url: active.url, redirected: false, error } }));
    } finally {
      setSending(s => {
        const next = { ...s };
        delete next[reqId];
        return next;
      });
    }
  };

  const cancel = () => {
    const id = sending[active.id];
    if (id) void window.projectHubAPI.apiCancel(id);
  };

  // Ctrl+Enter sends from anywhere in the view.
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void sendRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!active) return null;
  const isSending = Boolean(sending[active.id]);

  return (
    <div className="api">
      <aside className="api__list">
        <div className="api__list-actions">
          <Button size="sm" variant="tonal" icon={<Plus size={14} />} onClick={() => addRequest()}>
            New
          </Button>
          <Button size="sm" variant="secondary" icon={<ClipboardPaste size={14} />} onClick={() => setImportOpen(true)}>
            Import cURL
          </Button>
        </div>
        <div className="api__list-items">
          {requests.map(r => (
            <div
              key={r.id}
              role="button"
              tabIndex={0}
              className={`api__item${r.id === active.id ? ' is-active' : ''}`}
              onClick={() => setActiveId(r.id)}
              onKeyDown={e => e.key === 'Enter' && setActiveId(r.id)}
            >
              <span className={`api__item-method method--${r.method}`}>{r.method}</span>
              <span className="truncate grow">{r.name || r.url || 'Untitled request'}</span>
              <IconButton
                label="Delete request"
                size="xs"
                className="api__item-delete"
                onClick={e => {
                  e.stopPropagation();
                  removeRequest(r.id);
                }}
              >
                <X size={12} />
              </IconButton>
            </div>
          ))}
        </div>
      </aside>

      <section className="api__main">
        <input
          className="api__name"
          value={active.name}
          onChange={e => update({ name: e.target.value })}
          placeholder="Request name"
          aria-label="Request name"
        />
        <div className="api__bar">
          <select className={`select api__method method--${active.method}`} value={active.method} onChange={e => update({ method: e.target.value })} aria-label="Method">
            {API_METHODS.map(m => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <input
            className="input input--mono api__url"
            value={active.url}
            placeholder="Enter a URL, or paste a cURL command"
            spellCheck={false}
            aria-label="URL"
            onChange={e => update({ url: e.target.value })}
            onPaste={e => {
              const text = e.clipboardData.getData('text');
              if (looksLikeCurl(text)) {
                e.preventDefault();
                importCurl(text, false);
              }
            }}
          />
          {isSending ? (
            <Button variant="secondary" icon={<Square size={14} />} onClick={cancel} title="Cancel the request">
              Cancel · <Elapsed since={sendStart[active.id]} />
            </Button>
          ) : (
            <Button variant="primary" icon={<Send size={14} />} onClick={send} disabled={!active.url.trim()} title="Send (Ctrl+Enter)">
              Send
            </Button>
          )}
          <CopyButton text={() => requestToCurl(active)} label="Copy as cURL" size="sm" />
        </div>

        <RequestEditor key={active.id} request={active} update={update} />
        <ResponsePane response={responses[active.id]} sending={isSending} sendingSince={sendStart[active.id]} />
      </section>

      <ImportCurlDialog open={importOpen} onClose={() => setImportOpen(false)} onImport={text => importCurl(text, true) && setImportOpen(false)} />
    </div>
  );
};

// ---------------------------------------------------------------- request

const RequestEditor: React.FC<{ request: ApiRequestSpec; update: (patch: Partial<ApiRequestSpec>) => void }> = ({ request, update }) => {
  const [tab, setTab] = useState<ReqTab>(request.bodyMode !== 'none' ? 'body' : 'params');
  // Param rows live here (stable ids; unticked and key-less rows are kept) and are written to the URL.
  // They are re-read only when the URL changes from elsewhere (typed in the URL bar, cURL import).
  // shortcut: unticked params aren't saved with the request, so they're gone after switching requests; store them if users ask.
  const [params, setParams] = useState(() => paramsFromUrl(request.url));
  const writtenUrl = useRef(request.url);
  useEffect(() => {
    if (request.url === writtenUrl.current) return;
    writtenUrl.current = request.url;
    setParams(prev => paramsFromUrl(request.url).map((p, i) => (prev[i] ? { ...p, id: prev[i].id } : p)));
  }, [request.url]);
  const setParamRows = (rows: ApiKeyValue[]) => {
    setParams(rows);
    writtenUrl.current = urlWithParams(request.url, rows);
    update({ url: writtenUrl.current });
  };
  const enabledHeaders = request.headers.filter(h => h.enabled && h.key).length;
  const bodyCount =
    request.bodyMode === 'form-data' ? request.formData.length : request.bodyMode === 'urlencoded' ? request.urlencoded.length : request.bodyMode === 'raw' && request.rawBody ? 1 : 0;

  return (
    <div className="api__editor">
      <Tabs<ReqTab>
        variant="sub"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'params', label: 'Params', count: params.length },
          { value: 'headers', label: 'Headers', count: enabledHeaders },
          { value: 'body', label: 'Body', count: bodyCount, tone: 'accent' }
        ]}
      />
      <div className="api__editor-body">
        {tab === 'params' && <KvTable rows={params} onChange={setParamRows} keyLabel="Query parameter" />}
        {tab === 'headers' && <KvTable rows={request.headers} onChange={headers => update({ headers })} keyLabel="Header" />}
        {tab === 'body' && <BodyEditor request={request} update={update} />}
      </div>
    </div>
  );
};

const BodyEditor: React.FC<{ request: ApiRequestSpec; update: (patch: Partial<ApiRequestSpec>) => void }> = ({ request, update }) => {
  const rawInvalid = request.bodyMode === 'raw' && request.rawLanguage === 'json' && request.rawBody.trim() !== '' && !tryParseJson(request.rawBody).ok;
  return (
    <div className="api__body-editor">
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <Segmented<ApiBodyMode>
          size="sm"
          value={request.bodyMode}
          onChange={bodyMode => update({ bodyMode })}
          options={[
            { value: 'none', label: 'none' },
            { value: 'form-data', label: 'form-data' },
            { value: 'urlencoded', label: 'x-www-form-urlencoded' },
            { value: 'raw', label: 'raw' }
          ]}
        />
        {request.bodyMode === 'raw' && (
          <>
            <select className="select select--sm" style={{ width: 130 }} value={request.rawLanguage} onChange={e => update({ rawLanguage: e.target.value as ApiRawLanguage })} aria-label="Raw body type">
              <option value="json">JSON</option>
              <option value="text">Text</option>
              <option value="xml">XML</option>
              <option value="html">HTML</option>
              <option value="javascript">JavaScript</option>
            </select>
            {request.rawLanguage === 'json' && (
              <Button
                size="xs"
                variant="ghost"
                icon={<Wand2 size={13} />}
                disabled={rawInvalid || !request.rawBody.trim()}
                onClick={() => update({ rawBody: JSON.stringify(JSON.parse(request.rawBody), null, 2) })}
              >
                Beautify
              </Button>
            )}
          </>
        )}
      </div>
      {request.bodyMode === 'none' && <div className="subtle">This request has no body.</div>}
      {request.bodyMode === 'form-data' && <FormDataTable rows={request.formData} onChange={formData => update({ formData })} />}
      {request.bodyMode === 'urlencoded' && <KvTable rows={request.urlencoded} onChange={urlencoded => update({ urlencoded })} keyLabel="Field" />}
      {request.bodyMode === 'raw' && (
        <>
          <textarea
            className="textarea input--mono api__raw"
            value={request.rawBody}
            spellCheck={false}
            aria-invalid={rawInvalid}
            onChange={e => update({ rawBody: e.target.value })}
            placeholder={request.rawLanguage === 'json' ? '{\n  "key": "value"\n}' : ''}
          />
          {rawInvalid && <div className="field__error">Not valid JSON — it will still be sent as written.</div>}
        </>
      )}
      {(request.bodyMode === 'form-data' || request.bodyMode === 'urlencoded') && (
        <div className="subtle" style={{ fontSize: 'var(--text-xs)' }}>
          Content-Type is set when sending{request.bodyMode === 'form-data' ? ', with a fresh multipart boundary' : ''}.
        </div>
      )}
    </div>
  );
};

/** Key/value rows with an always-present empty row at the end for adding. */
const KvTable: React.FC<{ rows: ApiKeyValue[]; onChange: (rows: ApiKeyValue[]) => void; keyLabel: string }> = ({ rows, onChange, keyLabel }) => {
  const [draftId, setDraftId] = useState(() => newId());
  const all = [...rows, { id: draftId, key: '', value: '', enabled: true }];
  const set = (i: number, patch: Partial<ApiKeyValue>) => {
    // The new row takes the draft's id, so the input being typed in stays mounted and focused.
    if (i === rows.length) {
      onChange([...rows, { ...kv(), ...patch, id: draftId }]);
      setDraftId(newId());
    }
    else onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };
  return (
    <table className="api-kv">
      <thead>
        <tr>
          <th style={{ width: 30 }} />
          <th>Key</th>
          <th>Value</th>
          <th style={{ width: 34 }} />
        </tr>
      </thead>
      <tbody>
        {all.map((r, i) => (
          <tr key={r.id} className={i === rows.length ? 'is-draft' : r.enabled ? '' : 'is-off'}>
            <td>{i < rows.length && <input type="checkbox" checked={r.enabled} onChange={e => set(i, { enabled: e.target.checked })} aria-label="Enabled" />}</td>
            <td>
              <input className="input input--sm input--mono" value={r.key} placeholder={keyLabel} spellCheck={false} onChange={e => set(i, { key: e.target.value })} />
            </td>
            <td>
              <input className="input input--sm input--mono" value={r.value} placeholder="Value" spellCheck={false} onChange={e => set(i, { value: e.target.value })} />
            </td>
            <td>
              {i < rows.length && (
                <IconButton label="Remove" size="xs" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
                  <Trash2 size={13} />
                </IconButton>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

const FormDataTable: React.FC<{ rows: ApiFormField[]; onChange: (rows: ApiFormField[]) => void }> = ({ rows, onChange }) => {
  const [draftId, setDraftId] = useState(() => newId());
  const all: ApiFormField[] = [...rows, { id: draftId, key: '', value: '', enabled: true, type: 'text' }];
  const set = (i: number, patch: Partial<ApiFormField>) => {
    if (i === rows.length) {
      onChange([...rows, { ...kv(), type: 'text', ...patch, id: draftId }]);
      setDraftId(newId());
    }
    else onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };
  const pick = async (i: number) => {
    const path = await window.projectHubAPI.apiPickFile();
    if (path) set(i, { type: 'file', filePath: path, fileName: path.split(/[\\/]/).pop(), fileContent: undefined });
  };
  return (
    <table className="api-kv">
      <thead>
        <tr>
          <th style={{ width: 30 }} />
          <th>Key</th>
          <th style={{ width: 84 }}>Type</th>
          <th>Value</th>
          <th style={{ width: 34 }} />
        </tr>
      </thead>
      <tbody>
        {all.map((r, i) => (
          <tr key={r.id} className={i === rows.length ? 'is-draft' : r.enabled ? '' : 'is-off'}>
            <td>{i < rows.length && <input type="checkbox" checked={r.enabled} onChange={e => set(i, { enabled: e.target.checked })} aria-label="Enabled" />}</td>
            <td>
              <input className="input input--sm input--mono" value={r.key} placeholder="Key" spellCheck={false} onChange={e => set(i, { key: e.target.value })} />
            </td>
            <td>
              <select className="select select--sm" value={r.type} onChange={e => set(i, { type: e.target.value as 'text' | 'file' })} aria-label="Field type">
                <option value="text">Text</option>
                <option value="file">File</option>
              </select>
            </td>
            <td>
              {r.type === 'text' ? (
                <input className="input input--sm input--mono" value={r.value} placeholder="Value" spellCheck={false} onChange={e => set(i, { value: e.target.value })} />
              ) : (
                <div className="api-file">
                  <Button size="xs" variant="secondary" icon={<FileUp size={13} />} onClick={() => pick(i)}>
                    {r.filePath ? 'Change' : 'Select file'}
                  </Button>
                  <span className="truncate mono" title={r.filePath || r.fileName}>
                    {r.filePath ? r.fileName : r.fileName ? `${r.fileName} (imported${r.fileContent ? `, ${formatBytes(r.fileContent.length)}` : ', empty'})` : 'No file'}
                  </span>
                  {r.contentType && <span className="subtle mono api-file__type">{r.contentType}</span>}
                </div>
              )}
            </td>
            <td>
              {i < rows.length && (
                <IconButton label="Remove" size="xs" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
                  <Trash2 size={13} />
                </IconButton>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

// --------------------------------------------------------------- timing

/** Live time since a request was sent (ticks every 100 ms while shown). */
const Elapsed: React.FC<{ since?: number }> = ({ since }) => {
  const now = useNow(100, since !== undefined);
  return <span className="tnum">{since ? formatMs(Math.max(0, now - since)) : '0 ms'}</span>;
};

/** "Time 1.24 s" with a hover / focus card showing where the time went. */
const TimeBreakdown: React.FC<{ response: ApiResponse }> = ({ response }) => {
  const t = response.timings;
  const total = Math.max(1, response.timeMs);
  const rows: Array<[string, number, string]> = t
    ? [
        ['Prepare', t.prepareMs, 'Building the request body (reading files, encoding the form)'],
        ['Waiting', t.waitingMs, 'Until the response headers arrived: DNS, connection, TLS, and the server working on it'],
        ['Download', t.downloadMs, 'Reading the response body']
      ]
    : [];
  return (
    <span className="api-time" tabIndex={0} aria-label={`Time ${formatMs(response.timeMs)}`}>
      <span className="api-time__label">Time</span> <span className="api-time__value tnum">{formatMs(response.timeMs)}</span>
      <span className="api-time__card" role="tooltip">
        <span className="api-time__title">
          Total <b className="tnum">{formatMs(response.timeMs)}</b>
        </span>
        {response.startedAt && <span className="api-time__sub">Sent at {new Date(response.startedAt).toLocaleTimeString()}</span>}
        {rows.length > 0 && (
          <span className="api-time__bar" aria-hidden="true">
            {rows.map(([name, ms], i) => (
              <i key={name} className={`api-time__seg api-time__seg--${i}`} style={{ width: `${(ms / total) * 100}%` }} />
            ))}
          </span>
        )}
        {rows.map(([name, ms, hint], i) => (
          <span key={name} className="api-time__row" title={hint}>
            <i className={`api-time__seg api-time__seg--${i}`} />
            <span className="grow">{name}</span>
            <span className="tnum">{formatMs(ms)}</span>
          </span>
        ))}
      </span>
    </span>
  );
};

// --------------------------------------------------------------- response

function statusTone(status: number): string {
  if (status >= 200 && status < 300) return 'success';
  if (status >= 300 && status < 400) return 'info';
  if (status >= 400) return 'danger';
  return 'neutral';
}

const ResponsePane: React.FC<{ response?: ApiResponse; sending: boolean; sendingSince?: number }> = ({ response, sending, sendingSince }) => {
  const [tab, setTab] = useState<ResTab>('body');
  const [pretty, setPretty] = useState<'pretty' | 'raw'>('pretty');
  const json = useMemo(() => (response?.bodyEncoding === 'text' ? tryParseJson(response.body) : { ok: false as const }), [response]);

  if (sending && !response) {
    return (
      <div className="api__response api__response--empty">
        <EmptyState title="Sending…" text={<>Waiting for the server to answer · <Elapsed since={sendingSince} /></>} />
      </div>
    );
  }
  if (!response) {
    return (
      <div className="api__response api__response--empty">
        <EmptyState title="No response yet" text="Press Send (Ctrl+Enter). Paste a cURL into the URL box to fill the whole request." />
      </div>
    );
  }

  return (
    <div className={`api__response${sending ? ' is-stale' : ''}`}>
      <div className="api__response-head">
        <Tabs<ResTab>
          variant="sub"
          value={tab}
          onChange={setTab}
          tabs={[
            { value: 'body', label: 'Body' },
            { value: 'headers', label: 'Headers', count: response.headers.length }
          ]}
        />
        <div className="api__meta">
          {response.error ? (
            <span className="badge badge--danger">Error</span>
          ) : (
            <span className={`badge badge--${statusTone(response.status)}`}>
              {response.status} {response.statusText}
            </span>
          )}
          {sending ? <span className="api__elapsed">Sending · <Elapsed since={sendingSince} /></span> : <TimeBreakdown response={response} />}
          <span>{formatBytes(response.sizeBytes)}</span>
          {response.redirected && <span title={response.url}>redirected</span>}
        </div>
      </div>
      <div className="api__response-body">
        {response.error ? (
          <pre className="api__pre api__pre--error">{response.error}</pre>
        ) : tab === 'headers' ? (
          <table className="api-kv api-kv--read">
            <tbody>
              {response.headers.map(([k, v], i) => (
                <tr key={i}>
                  <td className="mono">{k}</td>
                  <td className="mono">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : response.bodyEncoding === 'base64' ? (
          <div className="subtle">Binary response ({formatBytes(response.sizeBytes)}) — not shown.</div>
        ) : (
          <>
            <div className="row" style={{ gap: 8, marginBottom: 10 }}>
              {json.ok && (
                <Segmented
                  size="sm"
                  value={pretty}
                  onChange={setPretty}
                  options={[
                    { value: 'pretty', label: 'Pretty' },
                    { value: 'raw', label: 'Raw' }
                  ]}
                />
              )}
              <span className="grow" />
              {response.truncated && <span className="subtle">Showing the first 20 MB</span>}
              <CopyButton text={response.body} label="Copy body" size="xs" />
            </div>
            {json.ok && pretty === 'pretty' ? <JsonTree data={json.value} defaultOpenDepth={3} /> : <pre className="api__pre">{response.body || '(empty body)'}</pre>}
          </>
        )}
      </div>
    </div>
  );
};

// ----------------------------------------------------------------- import

const ImportCurlDialog: React.FC<{ open: boolean; onClose: () => void; onImport: (text: string) => void }> = ({ open, onClose, onImport }) => {
  const [text, setText] = useState('');
  useEffect(() => {
    if (open) setText('');
  }, [open]);
  const preview = useMemo(() => {
    if (!text.trim()) return null;
    try {
      return { ok: true as const, ...parseCurl(text) };
    } catch (err) {
      return { ok: false as const, error: (err as Error).message };
    }
  }, [text]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      icon={<ClipboardPaste size={18} />}
      title="Import cURL"
      description="Paste a cURL command (Chrome/Edge “Copy as cURL”, bash or cmd). Headers, query and body — including multipart form-data — are filled in."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon={<Copy size={14} />} disabled={!preview?.ok} onClick={() => onImport(text)}>
            Import
          </Button>
        </>
      }
    >
      <textarea
        className="textarea input--mono"
        style={{ minHeight: 220 }}
        autoFocus
        spellCheck={false}
        value={text}
        onChange={e => setText(e.target.value)}
        placeholder="curl 'https://api.example.com/items' -H 'Accept: application/json' --data-raw '{…}'"
      />
      {preview && (
        <div className="api-import__preview">
          {preview.ok ? (
            <>
              <span className={`api__item-method method--${preview.request.method}`}>{preview.request.method}</span>{' '}
              <span className="mono">{preview.request.url}</span>
              <div className="subtle">
                {preview.request.headers.length} headers ·{' '}
                {preview.request.bodyMode === 'form-data'
                  ? `form-data: ${preview.request.formData.map(f => f.key + (f.type === 'file' ? ' (file)' : '')).join(', ')}`
                  : preview.request.bodyMode === 'none'
                    ? 'no body'
                    : `${preview.request.bodyMode} body`}
              </div>
              {preview.warnings.map((w, i) => (
                <div key={i} className="field__hint">
                  {w}
                </div>
              ))}
            </>
          ) : (
            <div className="field__error">{preview.error}</div>
          )}
        </div>
      )}
    </Dialog>
  );
};
