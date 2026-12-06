import { readFile } from 'fs/promises';
import { basename } from 'path';
import { ApiRequestSpec, ApiResponse, rawContentType } from '../../shared/api-client';

/** Headers fetch computes itself; sending the pasted ones would break the request. */
const MANAGED_HEADERS = new Set(['content-length', 'host', 'connection', 'transfer-encoding', 'keep-alive']);
const MAX_BODY_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Sends API Client requests from the main process (no CORS, any header —
 * Cookie, Referer, Origin, User-Agent — goes out as written).
 */
export class ApiClientService {
  private static inFlight = new Map<string, AbortController>();

  public static cancel(sendId: string): void {
    this.inFlight.get(sendId)?.abort();
  }

  public static async send(sendId: string, req: ApiRequestSpec): Promise<ApiResponse> {
    const started = performance.now();
    const startedAt = Date.now();
    let prepared = started;
    let headersAt = started;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Timed out after 5 minutes')), TIMEOUT_MS);
    this.inFlight.set(sendId, controller);
    const fail = (error: string): ApiResponse => ({
      status: 0,
      statusText: '',
      headers: [],
      body: '',
      bodyEncoding: 'text',
      sizeBytes: 0,
      timeMs: Math.round(performance.now() - started),
      startedAt,
      url: req.url,
      redirected: false,
      error
    });

    try {
      const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(req.url.trim()) ? req.url.trim() : `http://${req.url.trim()}`;
      const headers = new Headers();
      for (const h of req.headers) {
        if (!h.enabled || !h.key.trim() || MANAGED_HEADERS.has(h.key.trim().toLowerCase())) continue;
        headers.append(h.key.trim(), h.value);
      }

      const method = req.method.toUpperCase();
      let body: BodyInit | undefined;
      if (method !== 'GET' && method !== 'HEAD') {
        if (req.bodyMode === 'raw' && req.rawBody) {
          body = req.rawBody;
          if (!headers.has('content-type')) headers.set('content-type', rawContentType(req.rawLanguage));
        } else if (req.bodyMode === 'urlencoded') {
          const params = new URLSearchParams();
          for (const f of req.urlencoded) if (f.enabled && f.key) params.append(f.key, f.value);
          body = params;
          if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
        } else if (req.bodyMode === 'form-data') {
          const form = new FormData();
          for (const f of req.formData) {
            if (!f.enabled || !f.key) continue;
            if (f.type === 'file') {
              const bytes = f.filePath ? await readFile(f.filePath) : new TextEncoder().encode(f.fileContent ?? '');
              const name = f.fileName || (f.filePath ? basename(f.filePath) : 'file');
              form.append(f.key, new Blob([bytes], { type: f.contentType || 'application/octet-stream' }), name);
            } else {
              form.append(f.key, f.value);
            }
          }
          body = form;
          headers.delete('content-type'); // fetch writes multipart/form-data with its own boundary
        }
      }

      prepared = performance.now();
      const res = await fetch(url, { method, headers, body, redirect: 'follow', signal: controller.signal });
      headersAt = performance.now();
      const buf = new Uint8Array(await res.arrayBuffer());
      const done = performance.now();
      const truncated = buf.byteLength > MAX_BODY_BYTES;
      const shown = truncated ? buf.subarray(0, MAX_BODY_BYTES) : buf;
      const contentType = res.headers.get('content-type') || '';
      let text: string | null = null;
      if (/^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|problem\+json|.*\+json|.*\+xml))/i.test(contentType) || !contentType) {
        text = new TextDecoder().decode(shown);
      } else {
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(shown);
        } catch {
          text = null;
        }
      }
      const headerList: Array<[string, string]> = [];
      res.headers.forEach((value, key) => headerList.push([key, value]));
      return {
        status: res.status,
        statusText: res.statusText,
        headers: headerList,
        body: text ?? Buffer.from(shown).toString('base64'),
        bodyEncoding: text === null ? 'base64' : 'text',
        sizeBytes: buf.byteLength,
        truncated,
        timeMs: Math.round(done - started),
        timings: { prepareMs: Math.round(prepared - started), waitingMs: Math.round(headersAt - prepared), downloadMs: Math.round(done - headersAt) },
        startedAt,
        url: res.url || url,
        redirected: res.redirected
      };
    } catch (err) {
      if (controller.signal.aborted) {
        const reason = controller.signal.reason;
        return fail(reason instanceof Error && reason.message.startsWith('Timed out') ? reason.message : 'Request cancelled');
      }
      const e = err as Error & { cause?: { code?: string; message?: string } };
      return fail(e.cause?.message ? `${e.message}: ${e.cause.message}` : e.message || String(err));
    } finally {
      clearTimeout(timer);
      this.inFlight.delete(sendId);
    }
  }
}
