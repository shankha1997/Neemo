import { NetworkRequestEntry } from './types';

/**
 * Request snippet generators.
 *
 * These follow the rules Chrome DevTools uses for "Copy as cURL / PowerShell /
 * fetch", so a copied command reproduces the original request exactly:
 *   - headers are taken verbatim from what Chromium put on the wire (incl. Cookie)
 *   - HTTP/2 pseudo headers (:authority, :path …) are dropped
 *   - accept-encoding is dropped so the server answers uncompressed text
 *   - content-length is dropped when a body is sent (curl computes it)
 *   - the body is sent byte-for-byte with --data-raw (never re-encoded)
 *   - -X is only emitted when curl would otherwise infer the wrong method
 */

type HeaderPair = [string, string];

/** CDP joins repeated headers with "\n"; split them back into pairs. */
export function toHeaderPairs(headers?: Record<string, string>): HeaderPair[] {
  const pairs: HeaderPair[] = [];
  for (const [rawName, rawValue] of Object.entries(headers || {})) {
    const name = rawName.trim();
    if (!name) continue;
    const values = String(rawValue ?? '').split('\n');
    if (name.toLowerCase() === 'cookie' || name.toLowerCase() === ':cookie') {
      // Cookie crumbs must be sent as a single header.
      pairs.push([name, values.map(v => v.trim()).filter(Boolean).join('; ')]);
      continue;
    }
    for (const value of values) pairs.push([name, value]);
  }
  return pairs;
}

function stripPseudo(name: string): string {
  return name.replace(/^:/, '');
}

function findHeader(pairs: HeaderPair[], name: string): string | undefined {
  const lower = name.toLowerCase();
  const hit = pairs.find(([k]) => stripPseudo(k).toLowerCase() === lower);
  return hit ? hit[1] : undefined;
}

function hasBody(entry: NetworkRequestEntry): entry is NetworkRequestEntry & { requestBody: string } {
  return typeof entry.requestBody === 'string' && entry.requestBody.length > 0;
}

// ---------------------------------------------------------------------------
// POSIX shells (bash / zsh / Git Bash) — also what Bruno, Postman & Insomnia import
// ---------------------------------------------------------------------------

/**
 * Quote a string for a POSIX shell. Plain single quotes are used whenever
 * possible (best compatibility with importers like Bruno); ANSI-C $'…' quoting
 * is only used for strings containing control characters such as \r.
 */
export function escapeBash(str: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(str)) {
    const body = str
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    return `$'${body}'`;
  }
  return `'${str.replace(/'/g, `'\\''`)}'`;
}

// ---------------------------------------------------------------------------
// Windows cmd.exe
// ---------------------------------------------------------------------------

export function escapeCmd(str: string): string {
  const encaps = '^"';
  return (
    encaps +
    str
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/[^a-zA-Z0-9\s_\-:=+~'\/.',?;()*`]/g, '^$&')
      .replace(/%(?=[a-zA-Z0-9_])/g, '%^')
      .replace(/\r?\n/g, '^\n\n') +
    encaps
  );
}

function buildCurl(entry: NetworkRequestEntry, platform: 'posix' | 'win'): string {
  const escape = platform === 'win' ? escapeCmd : escapeBash;
  const method = (entry.method || 'GET').toUpperCase();
  const pairs = toHeaderPairs(entry.headers);
  const ignored = new Set(['accept-encoding', 'host', 'method', 'path', 'scheme', 'version', 'authority', 'protocol']);

  const parts: string[] = [escape(entry.url)];
  const data: string[] = [];
  let inferredMethod = 'GET';

  if (hasBody(entry)) {
    data.push('--data-raw ' + escape(entry.requestBody));
    ignored.add('content-length');
    inferredMethod = 'POST';
  }

  if (method !== inferredMethod) {
    parts.push('-X ' + escape(method));
  }

  for (const [rawName, value] of pairs) {
    const name = stripPseudo(rawName);
    if (ignored.has(name.toLowerCase())) continue;
    if (value.trim()) {
      parts.push('-H ' + escape(`${name}: ${value}`));
    } else {
      // curl drops headers with empty values unless written as "Name;"
      parts.push('-H ' + escape(`${name};`));
    }
  }

  parts.push(...data);
  const joiner = parts.length >= 3 ? (platform === 'win' ? ' ^\n  ' : ' \\\n  ') : ' ';
  return 'curl ' + parts.join(joiner);
}

/** bash / zsh / Git Bash cURL — paste this into Bruno, Postman or a terminal. */
export function generateCurlBash(entry: NetworkRequestEntry): string {
  return buildCurl(entry, 'posix');
}

/** Windows cmd.exe cURL (curl.exe ships with Windows 10+). */
export function generateCurlCmd(entry: NetworkRequestEntry): string {
  return buildCurl(entry, 'win');
}

// ---------------------------------------------------------------------------
// PowerShell (Invoke-WebRequest) — curl.exe from PowerShell 5.1 mangles quotes,
// so PowerShell gets a native command instead.
// ---------------------------------------------------------------------------

export function escapePowerShell(str: string): string {
  return (
    '"' +
    str
      .replace(/[`$"]/g, '`$&')
      .replace(/[^\x20-\x7E]/g, c => '$([char]' + c.charCodeAt(0) + ')') +
    '"'
  );
}

export function generatePowerShell(entry: NetworkRequestEntry): string {
  const method = (entry.method || 'GET').toUpperCase();
  const pairs = toHeaderPairs(entry.headers);
  const ignored = new Set([
    'host', 'connection', 'proxy-connection', 'content-length', 'expect', 'range',
    'content-type', 'user-agent', 'cookie', 'accept-encoding',
    'method', 'path', 'scheme', 'version', 'authority', 'protocol'
  ]);

  const lines: string[] = ['$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession'];
  const userAgent = findHeader(pairs, 'user-agent');
  if (userAgent) lines.push(`$session.UserAgent = ${escapePowerShell(userAgent)}`);

  const headerMap = new Map<string, { name: string; value: string }>();
  const cookieHeader = findHeader(pairs, 'cookie');
  if (cookieHeader) {
    let host = '';
    try { host = new URL(entry.url).hostname; } catch { /* ignore */ }
    const cookies = cookieHeader.split(/;\s*/).filter(Boolean).map(c => {
      const eq = c.indexOf('=');
      return eq === -1 ? { name: c, value: '' } : { name: c.slice(0, eq), value: c.slice(eq + 1) };
    });
    // System.Net.Cookie rejects values containing , or ; — fall back to a raw header.
    const safe = host && cookies.every(c => !/[,;]/.test(c.value) && /^[^\s=,;]+$/.test(c.name));
    if (safe) {
      for (const c of cookies) {
        lines.push(
          `$session.Cookies.Add((New-Object System.Net.Cookie(${escapePowerShell(c.name)}, ${escapePowerShell(c.value)}, "/", ${escapePowerShell(host)})))`
        );
      }
    } else {
      headerMap.set('cookie', { name: 'Cookie', value: cookieHeader });
    }
  }

  for (const [rawName, value] of pairs) {
    const name = stripPseudo(rawName);
    const key = name.toLowerCase();
    if (ignored.has(key)) continue;
    const existing = headerMap.get(key);
    if (existing) existing.value += `, ${value}`;
    else headerMap.set(key, { name, value });
  }

  const args: string[] = [`Invoke-WebRequest -UseBasicParsing -Uri ${escapePowerShell(entry.url)}`];
  if (method !== 'GET') args.push(`-Method ${escapePowerShell(method)}`);
  args.push('-WebSession $session');
  if (headerMap.size > 0) {
    const body = Array.from(headerMap.values())
      .map(({ name, value }) => `  ${escapePowerShell(name)}=${escapePowerShell(value)}`)
      .join('\n');
    args.push(`-Headers @{\n${body}\n}`);
  }
  const contentType = findHeader(pairs, 'content-type');
  if (contentType) args.push(`-ContentType ${escapePowerShell(contentType)}`);
  if (hasBody(entry)) args.push(`-Body ${escapePowerShell(entry.requestBody)}`);

  lines.push(args.join(' `\n'));
  return lines.join('\n');
}

/** @deprecated kept for older callers — PowerShell now uses Invoke-WebRequest. */
export const generateCurlPowershell = generatePowerShell;

// ---------------------------------------------------------------------------
// fetch()
// ---------------------------------------------------------------------------

const FETCH_FORBIDDEN = new Set([
  'method', 'path', 'scheme', 'version', 'authority', 'protocol',
  'accept-charset', 'accept-encoding', 'access-control-request-headers',
  'access-control-request-method', 'connection', 'content-length', 'cookie', 'cookie2',
  'date', 'dnt', 'expect', 'host', 'keep-alive', 'origin', 'referer', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'via', 'user-agent'
]);

export function generateFetchSnippet(entry: NetworkRequestEntry, style: 'browser' | 'node' = 'browser'): string {
  const method = (entry.method || 'GET').toUpperCase();
  const pairs = toHeaderPairs(entry.headers);
  const headers: Record<string, string> = {};
  const nodeAllowed = new Set(['cookie', 'referer', 'origin', 'user-agent']);

  for (const [rawName, value] of pairs) {
    const name = stripPseudo(rawName).toLowerCase();
    if (style === 'browser' || !nodeAllowed.has(name)) {
      if (FETCH_FORBIDDEN.has(name) || name.startsWith('proxy-') || name.startsWith('sec-')) continue;
    }
    headers[name] = headers[name] ? `${headers[name]}, ${value}` : value;
  }

  const init: Record<string, unknown> = { headers };
  if (style === 'browser') {
    const referrer = findHeader(pairs, 'referer');
    if (referrer) init.referrer = referrer;
    if (entry.referrerPolicy) init.referrerPolicy = entry.referrerPolicy;
  }
  init.body = hasBody(entry) ? entry.requestBody : null;
  init.method = method;
  if (style === 'browser') {
    init.mode = 'cors';
    init.credentials = findHeader(pairs, 'cookie') ? 'include' : 'omit';
  }

  return `fetch(${JSON.stringify(entry.url)}, ${JSON.stringify(init, null, 2)});`;
}

// ---------------------------------------------------------------------------
// Misc helpers used by the network inspector
// ---------------------------------------------------------------------------

export function formatHeaderBlock(headers?: Record<string, string>): string {
  return toHeaderPairs(headers).map(([k, v]) => `${k}: ${v}`).join('\n');
}
