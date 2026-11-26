import { describe, it, expect } from 'vitest';
import {
  escapeBash,
  generateCurlBash,
  generateCurlCmd,
  generateFetchSnippet,
  generatePowerShell,
  toHeaderPairs
} from '../src/shared/curl-generator';
import { NetworkRequestEntry } from '../src/shared/types';

const base: NetworkRequestEntry = {
  id: 'req-1',
  projectId: 'p1',
  name: 'GetUserApplicableMenu',
  url: 'https://api.example.com/api/Navigation/GetUserApplicableMenu?x=1&y=$2',
  method: 'POST',
  status: 200,
  statusText: 'OK',
  type: 'fetch',
  sizeBytes: 1500,
  transferredBytes: 600,
  timeMs: 45,
  startTimeOffsetMs: 100,
  timestamp: Date.now(),
  headers: {
    ':authority': 'api.example.com',
    ':method': 'POST',
    accept: 'application/json, text/plain, */*',
    'accept-encoding': 'gzip, deflate, br',
    'content-type': 'application/json',
    'content-length': '42',
    authorization: 'Bearer token123',
    cookie: 'session=abc; locale=en',
    'user-agent': 'Mozilla/5.0 Chrome/130'
  },
  requestBody: '{"role_id":"1","note":"it\'s $HOME"}'
};

describe('cURL (bash) — paste into Bruno / Postman / a terminal', () => {
  it('replays method, wire headers, cookie and the exact body', () => {
    const curl = generateCurlBash(base);
    expect(curl.startsWith("curl 'https://api.example.com/api/Navigation/GetUserApplicableMenu?x=1&y=$2'")).toBe(true);
    expect(curl).toContain("-H 'authorization: Bearer token123'");
    expect(curl).toContain("-H 'cookie: session=abc; locale=en'");
    expect(curl).toContain(`--data-raw '{"role_id":"1","note":"it'\\''s $HOME"}'`);
    // POST is implied by --data-raw, so no -X; pseudo/encoding/length headers are dropped.
    expect(curl).not.toContain('-X');
    expect(curl).not.toContain(':authority');
    expect(curl).not.toContain('accept-encoding');
    expect(curl).not.toContain('content-length');
  });

  it('adds -X only when curl would infer the wrong method', () => {
    expect(generateCurlBash({ ...base, method: 'PUT' })).toContain("-X 'PUT'");
    expect(generateCurlBash({ ...base, method: 'GET', requestBody: undefined })).not.toContain('-X');
    expect(generateCurlBash({ ...base, method: 'DELETE', requestBody: undefined })).toContain("-X 'DELETE'");
    expect(generateCurlBash({ ...base, method: 'GET', requestBody: undefined })).toContain("-H 'content-length: 42'");
  });

  it('uses ANSI-C quoting only for control characters such as CRLF in multipart bodies', () => {
    expect(escapeBash('plain')).toBe("'plain'");
    expect(escapeBash('line1\nline2')).toBe("'line1\nline2'");
    expect(escapeBash('a\r\nb')).toBe("$'a\\r\\nb'");
  });

  it('merges cookie crumbs and splits repeated headers', () => {
    expect(toHeaderPairs({ cookie: 'a=1\nb=2', 'x-multi': 'one\ntwo' })).toEqual([
      ['cookie', 'a=1; b=2'],
      ['x-multi', 'one'],
      ['x-multi', 'two']
    ]);
  });
});

describe('cURL (cmd)', () => {
  it('escapes for cmd.exe', () => {
    const cmd = generateCurlCmd({ ...base, requestBody: '{"a":"100%"}' });
    expect(cmd.startsWith('curl ^"https://api.example.com')).toBe(true);
    // Same escaping rules as Chrome DevTools' "Copy as cURL (cmd)".
    expect(cmd).toContain('?x=1^&y=^$2^"');
    expect(cmd).toContain('--data-raw ^"^{^\\^"a^\\^":^\\^"100^%^\\^"^}^"');
    expect(cmd).toContain(' ^\n  ');
  });
});

describe('PowerShell (Invoke-WebRequest)', () => {
  it('escapes $, quotes and backticks and moves cookies/UA into the session', () => {
    const ps = generatePowerShell(base);
    expect(ps).toContain('$session.UserAgent = "Mozilla/5.0 Chrome/130"');
    expect(ps).toContain('$session.Cookies.Add((New-Object System.Net.Cookie("session", "abc", "/", "api.example.com")))');
    expect(ps).toContain('-Uri "https://api.example.com/api/Navigation/GetUserApplicableMenu?x=1&y=`$2"');
    expect(ps).toContain('-Method "POST"');
    expect(ps).toContain('"authorization"="Bearer token123"');
    expect(ps).toContain('-ContentType "application/json"');
    expect(ps).toContain('-Body "{`"role_id`":`"1`",`"note`":`"it\'s `$HOME`"}"');
    expect(ps).not.toContain('"content-length"');
  });
});

describe('fetch()', () => {
  it('passes the body as the original string, not a parsed object', () => {
    const js = generateFetchSnippet(base);
    expect(js).toContain('fetch("https://api.example.com/api/Navigation/GetUserApplicableMenu?x=1&y=$2"');
    expect(js).toContain('"body": "{\\"role_id\\":\\"1\\",\\"note\\":\\"it\'s $HOME\\"}"');
    expect(js).toContain('"method": "POST"');
    expect(js).toContain('"credentials": "include"');
    expect(js).not.toContain('cookie');
  });

  it('keeps cookies for Node.js', () => {
    const js = generateFetchSnippet(base, 'node');
    expect(js).toContain('"cookie": "session=abc; locale=en"');
    expect(js).not.toContain('"mode"');
  });
});
