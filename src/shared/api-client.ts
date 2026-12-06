/**
 * API client (the "API Client" view): request model, cURL import and export.
 * No Electron imports — unit-tested in test/api-client.test.ts.
 *
 * The importer exists because Postman / Bruno often drop the body of a pasted
 * cURL: Chrome's "Copy as cURL" sends multipart bodies as an ANSI-C string
 * ($'…\r\n…'), which those tools leave as an empty or raw body. Here a
 * multipart body is split back into its form-data fields (text and file).
 */

export type ApiBodyMode = 'none' | 'form-data' | 'urlencoded' | 'raw';
export type ApiRawLanguage = 'json' | 'text' | 'xml' | 'html' | 'javascript';

export interface ApiKeyValue {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
}

export interface ApiFormField extends ApiKeyValue {
  type: 'text' | 'file';
  /** File fields: the file chosen on disk (sent as its contents). */
  filePath?: string;
  /** File fields: the name sent to the server (defaults to the picked file's name). */
  fileName?: string;
  contentType?: string;
  /** File fields imported from a cURL body: the inline contents (sent when no file is picked). */
  fileContent?: string;
}

export interface ApiRequestSpec {
  id: string;
  name: string;
  method: string;
  url: string;
  headers: ApiKeyValue[];
  bodyMode: ApiBodyMode;
  rawLanguage: ApiRawLanguage;
  rawBody: string;
  formData: ApiFormField[];
  urlencoded: ApiKeyValue[];
  updatedAt: number;
}

export interface ApiResponse {
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
  /** Text, or base64 when `bodyEncoding` is 'base64' (binary responses). */
  body: string;
  bodyEncoding: 'text' | 'base64';
  /** Bytes of the (decoded) response body. */
  sizeBytes: number;
  /** Set when the body was too large and only its start is shown. */
  truncated?: boolean;
  /** Whole request, from Send to the last body byte. */
  timeMs: number;
  /** Where the time went (ms): building the body, waiting for the response headers (incl. DNS, connect, TLS and server time), reading the body. */
  timings?: { prepareMs: number; waitingMs: number; downloadMs: number };
  /** When it was sent (epoch ms). */
  startedAt?: number;
  url: string;
  redirected: boolean;
  error?: string;
}

export const API_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

let idCounter = 0;
export function newId(): string {
  idCounter = (idCounter + 1) % 1e6;
  return `${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function kv(key = '', value = '', enabled = true): ApiKeyValue {
  return { id: newId(), key, value, enabled };
}

export function emptyRequest(name = 'Untitled request'): ApiRequestSpec {
  return {
    id: newId(),
    name,
    method: 'GET',
    url: '',
    headers: [],
    bodyMode: 'none',
    rawLanguage: 'json',
    rawBody: '',
    formData: [],
    urlencoded: [],
    updatedAt: Date.now()
  };
}

// ---------------------------------------------------------------------------
// Shell tokenizer
// ---------------------------------------------------------------------------

function decodeAnsiC(s: string, i: number): { text: string; end: number } {
  // s[i] is the first character after $'
  let out = '';
  while (i < s.length) {
    const c = s[i];
    if (c === "'") return { text: out, end: i + 1 };
    if (c !== '\\') {
      out += c;
      i++;
      continue;
    }
    const n = s[i + 1];
    i += 2;
    switch (n) {
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case 'a': out += '\x07'; break;
      case 'b': out += '\b'; break;
      case 'e': case 'E': out += '\x1b'; break;
      case 'f': out += '\f'; break;
      case 'v': out += '\v'; break;
      case '\\': out += '\\'; break;
      case "'": out += "'"; break;
      case '"': out += '"'; break;
      case '?': out += '?'; break;
      case 'x': {
        const m = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i));
        if (m) { out += String.fromCharCode(parseInt(m[0], 16)); i += m[0].length; } else out += '\\x';
        break;
      }
      case 'u': case 'U': {
        const m = (n === 'u' ? /^[0-9a-fA-F]{1,4}/ : /^[0-9a-fA-F]{1,8}/).exec(s.slice(i));
        if (m) { out += String.fromCodePoint(parseInt(m[0], 16)); i += m[0].length; } else out += '\\' + n;
        break;
      }
      default: {
        const m = /^[0-7]{1,3}/.exec((n ?? '') + s.slice(i));
        if (m) { out += String.fromCharCode(parseInt(m[0], 8)); i += m[0].length - 1; } else out += '\\' + (n ?? '');
      }
    }
  }
  return { text: out, end: i };
}

/**
 * Split a shell command into words: '…', "…", $'…', backslash escapes and
 * backslash-newline continuations. Tolerates one copy-paste accident seen in
 * the wild: a closing quote at the end of a line turned into "%27" by a chat
 * app or browser (…Request%27 \).
 */
export function tokenizeShell(input: string): string[] {
  const s = input;
  const words: string[] = [];
  let cur = '';
  let has = false;
  let i = 0;
  const push = () => {
    if (has) words.push(cur);
    cur = '';
    has = false;
  };
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && (s[i + 1] === '\n' || (s[i + 1] === '\r' && s[i + 2] === '\n'))) {
      i += s[i + 1] === '\r' ? 3 : 2;
      continue;
    }
    if (/\s/.test(c)) {
      push();
      i++;
      continue;
    }
    if (c === '\\') {
      cur += s[i + 1] ?? '';
      has = true;
      i += 2;
      continue;
    }
    if (c === '$' && s[i + 1] === "'") {
      const r = decodeAnsiC(s, i + 2);
      cur += r.text;
      has = true;
      i = r.end;
      continue;
    }
    if (c === "'") {
      i++;
      has = true;
      while (i < s.length && s[i] !== "'") {
        if (s.startsWith('%27', i) && /^%27[ \t]*(\\?\r?\n|$)/.test(s.slice(i, i + 64))) {
          i += 2; // lands on the '7'; the i++ below skips it and the quote is treated as closed
          break;
        }
        cur += s[i++];
      }
      i++;
      continue;
    }
    if (c === '"') {
      i++;
      has = true;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && '"\\$`\n'.includes(s[i + 1] ?? '')) {
          if (s[i + 1] !== '\n') cur += s[i + 1];
          i += 2;
          continue;
        }
        cur += s[i++];
      }
      i++;
      continue;
    }
    cur += c;
    has = true;
    i++;
  }
  push();
  return words;
}

/** Windows "Copy as cURL (cmd)" uses ^ as escape and line continuation. */
function fromCmdSyntax(input: string): string {
  if (!/\^\s*\r?\n|\^"/.test(input)) return input;
  return input.replace(/\^\s*\r?\n/g, ' ').replace(/\^(.)/g, '$1');
}

/** PowerShell line continuation is a backtick at the end of a line. */
function fromPowerShellContinuation(input: string): string {
  return input.replace(/`\r?\n/g, ' ');
}

// ---------------------------------------------------------------------------
// cURL → request
// ---------------------------------------------------------------------------

const BOOL_FLAGS = new Set([
  '--compressed', '-k', '--insecure', '-L', '--location', '-s', '--silent', '-S', '--show-error', '-v', '--verbose',
  '-i', '--include', '-f', '--fail', '--http1.1', '--http2', '--http2-prior-knowledge', '--http3', '-g', '--globoff',
  '--no-buffer', '-N', '-#', '--progress-bar', '-j', '--junk-session-cookies', '--location-trusted', '-0', '--http1.0',
  '--tlsv1.2', '--tlsv1.3', '--ssl-no-revoke', '--fail-with-body', '--raw', '--tr-encoding', '-4', '-6', '-l', '--list-only'
]);

/** Options with an argument that don't change the request we build. */
const IGNORED_WITH_ARG = new Set([
  '-o', '--output', '-m', '--max-time', '--connect-timeout', '-x', '--proxy', '--cert', '-E', '--key', '--cacert',
  '-w', '--write-out', '--retry', '--retry-delay', '--retry-max-time', '-c', '--cookie-jar', '-D', '--dump-header',
  '--resolve', '--connect-to', '--interface', '-r', '--range', '--limit-rate', '-T', '--upload-file', '-K', '--config',
  '--proxy-user', '-U', '--max-redirs', '--keepalive-time', '--cert-type', '--key-type', '--ciphers', '-z', '--time-cond'
]);

const SHORT_WITH_ARG = new Set(['X', 'H', 'd', 'F', 'u', 'b', 'A', 'e', 'o', 'm', 'x', 'E', 'w', 'c', 'D', 'r', 'T', 'K', 'U', 'z']);

export interface CurlParseResult {
  request: ApiRequestSpec;
  /** Notes about things that were not imported (shown under the import box). */
  warnings: string[];
}

function headerName(h: string): string {
  return h.slice(0, Math.max(0, h.indexOf(':'))).trim();
}

/** Split a multipart body into its parts. Returns null when it isn't one. */
export function parseMultipart(body: string, boundaryHint?: string): ApiFormField[] | null {
  let boundary = boundaryHint;
  if (!boundary) {
    const m = /^--([^\r\n]+)\r?\n/.exec(body);
    if (!m) return null;
    boundary = m[1];
  }
  const delim = '--' + boundary;
  if (!body.includes(delim)) return null;
  const fields: ApiFormField[] = [];
  const chunks = body.split(delim);
  for (const chunk of chunks.slice(1)) {
    if (chunk.startsWith('--')) break; // closing delimiter
    const part = chunk.replace(/^\r?\n/, '');
    const sep = /\r?\n\r?\n/.exec(part);
    if (!sep) continue;
    const head = part.slice(0, sep.index);
    let content = part.slice(sep.index + sep[0].length);
    content = content.replace(/\r?\n$/, ''); // the line break before the next delimiter
    const disp = /content-disposition:[^\r\n]*/i.exec(head)?.[0] ?? '';
    const name = /\bname="((?:[^"\\]|\\.)*)"/i.exec(disp)?.[1] ?? /\bname=([^;\s]+)/i.exec(disp)?.[1] ?? '';
    const filename = /\bfilename="((?:[^"\\]|\\.)*)"/i.exec(disp)?.[1] ?? /\bfilename=([^;\s]+)/i.exec(disp)?.[1];
    const contentType = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1]?.trim();
    if (filename !== undefined) {
      fields.push({
        ...kv(name, ''),
        type: 'file',
        fileName: filename,
        contentType,
        fileContent: content || undefined
      });
    } else {
      fields.push({ ...kv(name, content), type: 'text', contentType });
    }
  }
  return fields;
}

function parseUrlencoded(body: string): ApiKeyValue[] | null {
  if (!body || /[\r\n]/.test(body.trim())) return null;
  const parts = body.split('&');
  if (!parts.every(p => /^[^=\s{}[\]"]+(=.*)?$/.test(p))) return null;
  const dec = (s: string) => {
    try {
      return decodeURIComponent(s.replace(/\+/g, ' '));
    } catch {
      return s;
    }
  };
  return parts.map(p => {
    const eq = p.indexOf('=');
    return eq < 0 ? kv(dec(p), '') : kv(dec(p.slice(0, eq)), dec(p.slice(eq + 1)));
  });
}

function languageFor(contentType: string | undefined, body: string): ApiRawLanguage {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('json')) return 'json';
  if (ct.includes('xml')) return 'xml';
  if (ct.includes('html')) return 'html';
  if (ct.includes('javascript')) return 'javascript';
  const t = body.trim();
  if ((t.startsWith('{') || t.startsWith('[')) && isJson(t)) return 'json';
  if (t.startsWith('<')) return 'xml';
  return 'text';
}

function isJson(s: string): boolean {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

/** Parse a cURL command (bash, cmd or PowerShell line breaks). Throws when it isn't one. */
export function parseCurl(input: string): CurlParseResult {
  const warnings: string[] = [];
  const words = tokenizeShell(fromPowerShellContinuation(fromCmdSyntax(input.trim())));
  const start = words.findIndex(w => /^curl(\.exe)?$/i.test(w));
  if (start < 0) throw new Error('This does not look like a cURL command (it should start with "curl").');

  let url = '';
  let method = '';
  const headers: string[] = [];
  const data: string[] = [];
  const forms: Array<{ spec: string; literal: boolean }> = [];
  let getMode = false;
  let head = false;

  const args = words.slice(start + 1);
  for (let i = 0; i < args.length; i++) {
    let a = args[i];
    let value: string | undefined;
    const take = () => (value !== undefined ? value : args[++i] ?? '');

    if (a.startsWith('--') && a.includes('=')) {
      value = a.slice(a.indexOf('=') + 1);
      a = a.slice(0, a.indexOf('='));
    } else if (/^-[A-Za-z]/.test(a) && a.length > 2 && SHORT_WITH_ARG.has(a[1])) {
      value = a.slice(2);
      a = a.slice(0, 2);
    } else if (/^-[A-Za-z#0-9]{2,}$/.test(a) && !a.startsWith('--')) {
      // bundled boolean short flags such as -sSL (an arg flag last takes the next word)
      const letters = a.slice(1).split('');
      const last = letters[letters.length - 1];
      if (letters.slice(0, -1).every(l => !SHORT_WITH_ARG.has(l)) && SHORT_WITH_ARG.has(last)) {
        a = '-' + last;
      } else if (letters.every(l => !SHORT_WITH_ARG.has(l))) {
        if (letters.includes('I')) head = true;
        if (letters.includes('G')) getMode = true;
        continue;
      }
    }

    switch (a) {
      case '--url':
        url = take();
        break;
      case '-X':
      case '--request':
        method = take().toUpperCase();
        break;
      case '-H':
      case '--header':
        headers.push(take());
        break;
      case '-d':
      case '--data':
      case '--data-ascii':
      case '--data-binary':
      case '--data-raw': {
        const v = take();
        if (a !== '--data-raw' && v.startsWith('@')) warnings.push(`Body read from file "${v.slice(1)}" by curl — not imported.`);
        else data.push(a === '--data-binary' || a === '--data-raw' ? v : v.replace(/[\r\n]/g, ''));
        break;
      }
      case '--data-urlencode': {
        const v = take();
        const eq = v.indexOf('=');
        data.push(eq < 0 ? encodeURIComponent(v) : `${v.slice(0, eq)}=${encodeURIComponent(v.slice(eq + 1))}`);
        break;
      }
      case '--json':
        data.push(take());
        headers.push('Content-Type: application/json', 'Accept: application/json');
        break;
      case '-F':
      case '--form':
        forms.push({ spec: take(), literal: false });
        break;
      case '--form-string':
        forms.push({ spec: take(), literal: true });
        break;
      case '-u':
      case '--user': {
        const v = take();
        headers.push(`Authorization: Basic ${base64(v.includes(':') ? v : v + ':')}`);
        break;
      }
      case '-b':
      case '--cookie': {
        const v = take();
        if (v.includes('=')) headers.push(`Cookie: ${v}`);
        else warnings.push(`Cookie file "${v}" — not imported.`);
        break;
      }
      case '-A':
      case '--user-agent':
        headers.push(`User-Agent: ${take()}`);
        break;
      case '-e':
      case '--referer':
        headers.push(`Referer: ${take()}`);
        break;
      case '-G':
      case '--get':
        getMode = true;
        break;
      case '-I':
      case '--head':
        head = true;
        break;
      default:
        if (IGNORED_WITH_ARG.has(a)) {
          take();
        } else if (BOOL_FLAGS.has(a) || a.startsWith('-')) {
          if (!BOOL_FLAGS.has(a) && a.startsWith('-') && a.length > 1) warnings.push(`Ignored option ${a}`);
        } else if (!url) {
          url = a;
        }
    }
  }

  if (!url) throw new Error('No URL found in the cURL command.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'http://' + url;

  const req = emptyRequest();
  const headerPairs = headers
    .map(h => {
      const name = headerName(h);
      if (!name) return null;
      return kv(name, h.slice(h.indexOf(':') + 1).trim());
    })
    .filter((h): h is ApiKeyValue => Boolean(h));
  const contentType = headerPairs.find(h => h.key.toLowerCase() === 'content-type')?.value;
  const dropContentType = () => {
    req.headers = req.headers.filter(h => h.key.toLowerCase() !== 'content-type');
  };
  req.headers = headerPairs;

  const body = data.join('&');
  if (getMode && body) {
    url += (url.includes('?') ? '&' : '?') + body;
  } else if (forms.length) {
    req.bodyMode = 'form-data';
    req.formData = forms.map(({ spec, literal }) => formField(spec, literal));
    dropContentType(); // the boundary is generated when sending
  } else if (body) {
    const boundary = /boundary=("?)([^";]+)\1/i.exec(contentType || '')?.[2];
    const multipart = (contentType || '').toLowerCase().includes('multipart/form-data') || /^--[^\r\n]+\r?\n[Cc]ontent-[Dd]isposition/.test(body)
      ? parseMultipart(body, boundary)
      : null;
    const urlencodedFields =
      !multipart && (!contentType || contentType.toLowerCase().includes('x-www-form-urlencoded')) && !isJson(body.trim())
        ? parseUrlencoded(body)
        : null;
    if (multipart) {
      req.bodyMode = 'form-data';
      req.formData = multipart;
      dropContentType();
    } else if (urlencodedFields) {
      req.bodyMode = 'urlencoded';
      req.urlencoded = urlencodedFields;
      dropContentType();
    } else {
      req.bodyMode = 'raw';
      req.rawLanguage = languageFor(contentType, body);
      req.rawBody = req.rawLanguage === 'json' && !/\n/.test(body) && isJson(body) ? JSON.stringify(JSON.parse(body), null, 2) : body;
    }
  }

  req.url = url;
  req.method = method || (head ? 'HEAD' : body && !getMode ? 'POST' : forms.length ? 'POST' : 'GET');
  req.name = nameFromUrl(url, req.method);
  return { request: req, warnings };
}

function formField(spec: string, literal: boolean): ApiFormField {
  const eq = spec.indexOf('=');
  const name = eq < 0 ? spec : spec.slice(0, eq);
  let value = eq < 0 ? '' : spec.slice(eq + 1);
  if (!literal && value.startsWith('@')) {
    const [path, ...opts] = value.slice(1).split(';');
    const type = opts.find(o => o.startsWith('type='))?.slice(5);
    const fname = opts.find(o => o.startsWith('filename='))?.slice(9);
    return { ...kv(name, ''), type: 'file', filePath: path, fileName: fname || path.split(/[\\/]/).pop(), contentType: type };
  }
  if (!literal && value.startsWith('<')) value = value.slice(1);
  return { ...kv(name, value), type: 'text' };
}

function base64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function nameFromUrl(url: string, method: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop();
    return `${method} ${last ? decodeURIComponent(last) : u.host}`;
  } catch {
    return `${method} request`;
  }
}

// ---------------------------------------------------------------------------
// Query params ↔ URL (the Params tab edits the URL's query string)
// ---------------------------------------------------------------------------

export function paramsFromUrl(url: string): ApiKeyValue[] {
  const q = url.indexOf('?');
  if (q < 0) return [];
  const query = url.slice(q + 1).split('#')[0];
  if (!query) return [];
  return query.split('&').map(p => {
    const eq = p.indexOf('=');
    const dec = (s: string) => {
      try {
        return decodeURIComponent(s.replace(/\+/g, ' '));
      } catch {
        return s;
      }
    };
    return eq < 0 ? kv(dec(p), '') : kv(dec(p.slice(0, eq)), dec(p.slice(eq + 1)));
  });
}

export function urlWithParams(url: string, params: ApiKeyValue[]): string {
  const hashAt = url.indexOf('#');
  const hash = hashAt >= 0 ? url.slice(hashAt) : '';
  const base = (hashAt >= 0 ? url.slice(0, hashAt) : url).split('?')[0];
  const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, '+');
  const query = params
    .filter(p => p.enabled && p.key)
    .map(p => (p.value ? `${enc(p.key)}=${enc(p.value)}` : enc(p.key)))
    .join('&');
  return base + (query ? '?' + query : '') + hash;
}

// ---------------------------------------------------------------------------
// Request → cURL (bash), for "Copy as cURL"
// ---------------------------------------------------------------------------

function q(s: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(s)) {
    return `$'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}'`;
  }
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function requestToCurl(req: ApiRequestSpec): string {
  const lines = [`curl ${q(req.url)}`];
  const hasBody = req.bodyMode !== 'none';
  const defaultMethod = hasBody ? 'POST' : 'GET';
  if (req.method !== defaultMethod) lines.push(`-X ${req.method}`);
  for (const h of req.headers) if (h.enabled && h.key) lines.push(`-H ${q(`${h.key}: ${h.value}`)}`);
  if (req.bodyMode === 'raw') {
    if (!req.headers.some(h => h.enabled && h.key.toLowerCase() === 'content-type')) lines.push(`-H ${q(`Content-Type: ${rawContentType(req.rawLanguage)}`)}`);
    lines.push(`--data-raw ${q(req.rawBody)}`);
  } else if (req.bodyMode === 'urlencoded') {
    for (const f of req.urlencoded) if (f.enabled && f.key) lines.push(`--data-urlencode ${q(`${f.key}=${f.value}`)}`);
  } else if (req.bodyMode === 'form-data') {
    for (const f of req.formData) {
      if (!f.enabled || !f.key) continue;
      if (f.type === 'file') {
        const opts = (f.contentType ? `;type=${f.contentType}` : '') + (f.fileName ? `;filename=${f.fileName}` : '');
        lines.push(`-F ${q(`${f.key}=@${f.filePath || f.fileName || 'file'}${opts}`)}`);
      } else {
        lines.push(`--form-string ${q(`${f.key}=${f.value}`)}`);
      }
    }
  }
  return lines.join(' \\\n  ');
}

export function rawContentType(lang: ApiRawLanguage): string {
  switch (lang) {
    case 'json': return 'application/json';
    case 'xml': return 'application/xml';
    case 'html': return 'text/html';
    case 'javascript': return 'application/javascript';
    default: return 'text/plain';
  }
}
