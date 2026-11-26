/**
 * Pure helpers for the Network panel's multi-select Method / Status filters (unit-tested).
 */

export interface FacetEntry {
  method: string;
  status: number;
  failed?: boolean;
  canceled?: boolean;
  statusText?: string;
}

export interface FacetValue {
  value: string;
  label: string;
  count: number;
  group?: string;
}

const METHOD_ORDER = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'CONNECT', 'TRACE'];

export const STATUS_GROUP_LABELS: Record<string, string> = {
  '1xx': '1xx Informational',
  '2xx': '2xx Success',
  '3xx': '3xx Redirect',
  '4xx': '4xx Client error',
  '5xx': '5xx Server error',
  failed: 'Failed',
  pending: 'Pending'
};
const GROUP_ORDER = ['1xx', '2xx', '3xx', '4xx', '5xx', 'failed', 'pending'];

export function methodKey(e: FacetEntry): string {
  return (e.method || 'GET').toUpperCase();
}

/** Exact status code, or "failed" (network error, CORS, blocked, canceled) / "pending". */
export function statusKey(e: FacetEntry): string {
  if (e.failed) return 'failed';
  if (!e.status) return 'pending';
  return String(e.status);
}

export function statusGroup(key: string): string {
  if (key === 'failed' || key === 'pending') return key;
  const n = Number(key);
  if (n >= 100 && n < 600) return `${Math.floor(n / 100)}xx`;
  return 'pending';
}

function statusLabel(key: string): string {
  if (key === 'failed') return 'Failed / CORS / canceled';
  if (key === 'pending') return 'Pending';
  return key;
}

/** True when `selected` is empty (no filter) or holds the value. */
export function facetMatch(selected: readonly string[], value: string): boolean {
  return selected.length === 0 || selected.includes(value);
}

/**
 * Every value present in `entries`, counted over `countFrom` (the requests that pass the
 * other facet, so a value can show 0 and still be picked), plus any selected value that
 * has no requests right now so it can still be unchecked.
 */
export function methodOptions(entries: readonly FacetEntry[], selected: readonly string[], countFrom: readonly FacetEntry[] = entries): FacetValue[] {
  const counts = new Map<string, number>();
  for (const e of entries) counts.set(methodKey(e), 0);
  for (const e of countFrom) counts.set(methodKey(e), (counts.get(methodKey(e)) || 0) + 1);
  for (const s of selected) if (!counts.has(s)) counts.set(s, 0);
  const rank = (m: string) => {
    const i = METHOD_ORDER.indexOf(m);
    return i < 0 ? METHOD_ORDER.length : i;
  };
  return Array.from(counts, ([value, count]) => ({ value, label: value, count })).sort(
    (a, b) => rank(a.value) - rank(b.value) || a.value.localeCompare(b.value)
  );
}

export function statusOptions(entries: readonly FacetEntry[], selected: readonly string[], countFrom: readonly FacetEntry[] = entries): FacetValue[] {
  const counts = new Map<string, number>();
  for (const e of entries) counts.set(statusKey(e), 0);
  for (const e of countFrom) counts.set(statusKey(e), (counts.get(statusKey(e)) || 0) + 1);
  for (const s of selected) if (!counts.has(s)) counts.set(s, 0);
  const groupRank = (k: string) => GROUP_ORDER.indexOf(statusGroup(k));
  return Array.from(counts, ([value, count]) => ({ value, label: statusLabel(value), count, group: statusGroup(value) })).sort(
    (a, b) => groupRank(a.value) - groupRank(b.value) || Number(a.value) - Number(b.value)
  );
}
