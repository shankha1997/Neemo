import { describe, it, expect, beforeEach } from 'vitest';
import { NetworkTracker, classifyResourceType } from '../src/main/services/network-tracker';
import { NetworkRequestEntry } from '../src/shared/types';

function entry(partial: Partial<NetworkRequestEntry>): NetworkRequestEntry {
  return {
    id: 'req-1',
    projectId: 'test-project-1',
    name: 'main.js',
    url: 'http://localhost:4200/main.js',
    method: 'GET',
    status: 200,
    statusText: 'OK',
    type: 'js',
    sizeBytes: 15400,
    transferredBytes: 1200,
    timeMs: 15,
    startTimeOffsetMs: 100,
    timestamp: Date.now(),
    finished: true,
    ...partial
  };
}

describe('NetworkTracker store', () => {
  const projectId = 'test-project-1';

  beforeEach(() => {
    NetworkTracker.clearRequests();
    NetworkTracker.setBodyFetcher(projectId, null);
  });

  it('stores, upserts and clears requests per project', () => {
    NetworkTracker.upsert(entry({ id: 'a', status: 0, statusText: 'Pending', finished: false }));
    NetworkTracker.upsert(entry({ id: 'a', status: 201, statusText: 'Created' }));
    NetworkTracker.upsert(entry({ id: 'b', projectId: 'other' }));

    const requests = NetworkTracker.getRequests(projectId);
    expect(requests).toHaveLength(1);
    expect(requests[0].status).toBe(201);
    expect(NetworkTracker.getRequests('other')).toHaveLength(1);

    NetworkTracker.clearRequests(projectId);
    expect(NetworkTracker.getRequests(projectId)).toHaveLength(0);
    expect(NetworkTracker.getRequests('other')).toHaveLength(1);
  });

  it('pushes updates to listeners in coalesced batches', () => {
    const batches: NetworkRequestEntry[][] = [];
    const off = NetworkTracker.onBatch(b => batches.push(b));
    NetworkTracker.upsert(entry({ id: 'x', status: 0 }));
    NetworkTracker.upsert(entry({ id: 'x', status: 200 }));
    NetworkTracker.upsert(entry({ id: 'y' }));
    NetworkTracker.flush();
    off();
    expect(batches).toHaveLength(1);
    expect(batches[0].map(e => e.id)).toEqual(['x', 'y']);
    expect(batches[0][0].status).toBe(200);
  });

  it('returns exactly the bodies that were captured, never invented ones', async () => {
    const body = JSON.stringify({ data: [{ rm_code: 10779, rm_name: '10779 Recruiter' }] });
    NetworkTracker.upsert(entry({ id: 'api', type: 'fetch', method: 'POST', requestId: 'r1' }));
    NetworkTracker.setDetails(projectId, 'api', { requestBody: '{"page":1}', responseBody: body });

    const details = await NetworkTracker.getDetails(projectId, 'api');
    expect(details.requestBody).toBe('{"page":1}');
    expect(details.responseBody).toBe(body);
  });

  it('loads response bodies lazily from the live browser session', async () => {
    NetworkTracker.upsert(entry({ id: 'js', requestId: 'r-js' }));
    let asked = '';
    NetworkTracker.setBodyFetcher(projectId, async requestId => {
      asked = requestId;
      return { body: 'console.log(1)', base64Encoded: false };
    });
    const details = await NetworkTracker.getDetails(projectId, 'js');
    expect(asked).toBe('r-js');
    expect(details.responseBody).toBe('console.log(1)');
  });

  it('explains why a body is unavailable instead of faking one', async () => {
    NetworkTracker.upsert(entry({ id: 'redir', status: 302, requestId: 'r2' }));
    NetworkTracker.upsert(entry({ id: 'fail', status: 0, failed: true, errorText: 'net::ERR_CONNECTION_REFUSED', requestId: 'r3' }));
    NetworkTracker.upsert(entry({ id: 'nosession', requestId: 'r4' }));

    expect((await NetworkTracker.getDetails(projectId, 'redir')).responseBody).toBeUndefined();
    expect((await NetworkTracker.getDetails(projectId, 'fail')).responseBodyError).toContain('ERR_CONNECTION_REFUSED');
    expect((await NetworkTracker.getDetails(projectId, 'nosession')).responseBodyError).toContain('Neemo browser');
  });

  it('keeps response bodies within a memory budget, newest first, and re-reads dropped ones', async () => {
    const tracker = NetworkTracker as unknown as { BODY_BUDGET_CHARS: number };
    const budget = tracker.BODY_BUDGET_CHARS;
    tracker.BODY_BUDGET_CHARS = 25;
    try {
      for (const id of ['b1', 'b2', 'b3']) {
        NetworkTracker.upsert(entry({ id, type: 'fetch', requestId: `r-${id}` }));
        NetworkTracker.setDetails(projectId, id, { responseBody: '0123456789' });
      }
      // 30 chars > 25: the oldest body was released, the two newest stay.
      expect((await NetworkTracker.getDetails(projectId, 'b3')).responseBody).toBe('0123456789');
      expect((await NetworkTracker.getDetails(projectId, 'b2')).responseBody).toBe('0123456789');
      const dropped = await NetworkTracker.getDetails(projectId, 'b1');
      expect(dropped.responseBody).toBeUndefined();
      expect(dropped.responseBodyError).toContain('save memory');

      // With the browser session alive it is read from Chromium again.
      NetworkTracker.setBodyFetcher(projectId, async () => ({ body: 'again', base64Encoded: false }));
      expect((await NetworkTracker.getDetails(projectId, 'b1')).responseBody).toBe('again');
    } finally {
      tracker.BODY_BUDGET_CHARS = budget;
    }
  });

  it('classifies resource types as a fallback', () => {
    expect(classifyResourceType('http://localhost:4200/main.js')).toBe('js');
    expect(classifyResourceType('http://localhost:4200/styles.css?v=1')).toBe('css');
    expect(classifyResourceType('http://localhost:4200/api/users', 'application/json')).toBe('fetch');
    expect(classifyResourceType('http://localhost:4200/', 'text/html; charset=utf-8')).toBe('doc');
    expect(classifyResourceType('ws://localhost:4200/ng-cli-ws')).toBe('socket');
  });
});
