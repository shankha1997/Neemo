import { describe, expect, it } from 'vitest';
import { parseCurl, paramsFromUrl, requestToCurl, tokenizeShell, urlWithParams, kv } from '../src/shared/api-client';

// Shape of a Chrome "Copy as cURL (bash)" multipart request, with the closing
// quotes on two lines turned into %27 by a copy-paste (seen in the wild).
const MULTIPART = `curl --url 'https://api.example.test/v1/Transfer/SaveRequest%27 \\
  -H 'AuthToken: abc.def|@|xyz%3d%3d' \\
  -H 'Referer: https://app.example.test/admin/transfer%27 \\
  -H 'Accept: application/json, text/plain, */*' \\
  -H 'Content-Type: multipart/form-data; boundary=----WebKitFormBoundaryAbC123' \\
  --data-raw $'------WebKitFormBoundaryAbC123\\r\\nContent-Disposition: form-data; name="EmpId"\\r\\n\\r\\n10132\\r\\n------WebKitFormBoundaryAbC123\\r\\nContent-Disposition: form-data; name="TerrCode[0]"\\r\\n\\r\\n5\\r\\n------WebKitFormBoundaryAbC123\\r\\nContent-Disposition: form-data; name="Remarks"\\r\\n\\r\\nline1\\nline2\\r\\n------WebKitFormBoundaryAbC123\\r\\nContent-Disposition: form-data; name="formFile"; filename="sample.pdf"\\r\\nContent-Type: application/pdf\\r\\n\\r\\n\\r\\n------WebKitFormBoundaryAbC123--\\r\\n'`;

describe('parseCurl', () => {
  it('splits a multipart $\'…\' body into form-data fields and survives %27 quote damage', () => {
    const { request } = parseCurl(MULTIPART);
    expect(request.method).toBe('POST');
    expect(request.url).toBe('https://api.example.test/v1/Transfer/SaveRequest');
    expect(request.headers.map(h => h.key)).toEqual(['AuthToken', 'Referer', 'Accept']); // Content-Type dropped: new boundary on send
    expect(request.headers[0].value).toBe('abc.def|@|xyz%3d%3d');
    expect(request.headers[1].value).toBe('https://app.example.test/admin/transfer');
    expect(request.bodyMode).toBe('form-data');
    expect(request.formData.map(f => [f.key, f.type, f.value])).toEqual([
      ['EmpId', 'text', '10132'],
      ['TerrCode[0]', 'text', '5'],
      ['Remarks', 'text', 'line1\nline2'],
      ['formFile', 'file', '']
    ]);
    expect(request.formData[3].fileName).toBe('sample.pdf');
    expect(request.formData[3].contentType).toBe('application/pdf');
  });

  it('reads JSON bodies as raw JSON and infers POST', () => {
    const { request } = parseCurl(`curl 'http://localhost:3000/api/x?a=1&b=two%20words' -H 'content-type: application/json' --data-raw '{"a":1}'`);
    expect(request.method).toBe('POST');
    expect(request.bodyMode).toBe('raw');
    expect(request.rawLanguage).toBe('json');
    expect(JSON.parse(request.rawBody)).toEqual({ a: 1 });
    expect(paramsFromUrl(request.url).map(p => [p.key, p.value])).toEqual([['a', '1'], ['b', 'two words']]);
  });

  it('reads urlencoded bodies, -X, -u, -F and bundled flags', () => {
    const a = parseCurl(`curl -sSL -X PUT https://x.test/p -d 'a=1&b=hello+world' -u user:pw`).request;
    expect(a.method).toBe('PUT');
    expect(a.bodyMode).toBe('urlencoded');
    expect(a.urlencoded.map(f => [f.key, f.value])).toEqual([['a', '1'], ['b', 'hello world']]);
    expect(a.headers.find(h => h.key === 'Authorization')?.value).toBe('Basic dXNlcjpwdw==');

    const b = parseCurl(`curl https://x.test/up -F 'name=Neemo' -F 'doc=@C:/tmp/a.pdf;type=application/pdf'`).request;
    expect(b.method).toBe('POST');
    expect(b.formData.map(f => [f.key, f.type])).toEqual([['name', 'text'], ['doc', 'file']]);
    expect(b.formData[1].filePath).toBe('C:/tmp/a.pdf');
    expect(b.formData[1].contentType).toBe('application/pdf');
  });

  it('reads Windows cmd "Copy as cURL"', () => {
    const cmd = 'curl ^"https://x.test/a^" ^\n  -H ^"accept: */*^" ^\n  --data-raw ^"^{^\\^"k^\\^":1^}^"';
    const { request } = parseCurl(cmd);
    expect(request.url).toBe('https://x.test/a');
    expect(request.rawBody).toContain('"k": 1');
  });

  it('rejects text that is not a cURL command', () => {
    expect(() => parseCurl('hello')).toThrow();
  });
});

describe('helpers', () => {
  it('tokenizes ANSI-C escapes', () => {
    expect(tokenizeShell(`a $'x\\r\\ny\\'z' "q\\"r"`)).toEqual(['a', "x\r\ny'z", 'q"r']);
  });

  it('round-trips params and cURL', () => {
    expect(urlWithParams('https://x.test/a?old=1#h', [kv('q', 'a b'), kv('off', '1', false)])).toBe('https://x.test/a?q=a+b#h');
    const { request } = parseCurl(MULTIPART);
    const again = parseCurl(requestToCurl(request)).request;
    expect(again.formData.map(f => [f.key, f.value])).toEqual(request.formData.map(f => [f.key, f.value]));
  });
});
