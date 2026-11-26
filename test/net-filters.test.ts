import { describe, it, expect } from 'vitest';
import { facetMatch, methodKey, methodOptions, statusGroup, statusKey, statusOptions } from '../src/renderer/components/workspace/network/netFilters';

const req = (method: string, status: number, failed = false) => ({ method, status, failed });

describe('network method/status filters', () => {
  const entries = [req('OPTIONS', 404), req('POST', 0, true), req('OPTIONS', 204), req('POST', 200), req('get', 200), req('GET', 0)];

  it('keys entries by method and exact status', () => {
    expect(entries.map(methodKey)).toEqual(['OPTIONS', 'POST', 'OPTIONS', 'POST', 'GET', 'GET']);
    expect(entries.map(statusKey)).toEqual(['404', 'failed', '204', '200', '200', 'pending']);
    expect(['200', '304', '404', '503', 'failed', 'pending'].map(statusGroup)).toEqual(['2xx', '3xx', '4xx', '5xx', 'failed', 'pending']);
  });

  it('empty selection matches everything; otherwise any selected value', () => {
    expect(facetMatch([], 'POST')).toBe(true);
    expect(facetMatch(['GET', 'POST'], 'POST')).toBe(true);
    expect(facetMatch(['GET'], 'POST')).toBe(false);
  });

  it('lists methods in the usual order with counts, keeping selected ones that vanished', () => {
    expect(methodOptions(entries, ['DELETE'])).toEqual([
      { value: 'GET', label: 'GET', count: 2 },
      { value: 'POST', label: 'POST', count: 2 },
      { value: 'DELETE', label: 'DELETE', count: 0 },
      { value: 'OPTIONS', label: 'OPTIONS', count: 2 }
    ]);
  });

  it('keeps every value listed while counting only requests that pass the other facet', () => {
    const postsOnly = entries.filter(e => methodKey(e) === 'POST');
    expect(statusOptions(entries, [], postsOnly).map(o => `${o.value}=${o.count}`)).toEqual(['200=1', '204=0', '404=0', 'failed=1', 'pending=0']);
  });

  it('lists statuses grouped by class', () => {
    expect(statusOptions(entries, []).map(o => [o.value, o.count, o.group])).toEqual([
      ['200', 2, '2xx'],
      ['204', 1, '2xx'],
      ['404', 1, '4xx'],
      ['failed', 1, 'failed'],
      ['pending', 1, 'pending']
    ]);
  });
});
