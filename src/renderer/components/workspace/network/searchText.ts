/**
 * Plain-text search used by the request detail pane. Matching is
 * case-insensitive and literal (no regex syntax), like Chrome's find.
 * No React or DOM here so it can be unit-tested.
 */

/** Counting stops here — tab badges show "999+" anyway. */
export const COUNT_CAP = 1000;

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A global, case-insensitive matcher for the query, or null for an empty/blank query. */
export function searchRegExp(query: string): RegExp | null {
  if (!query || !query.trim()) return null;
  return new RegExp(escapeRegExp(query), 'gi');
}

export function countMatches(text: string | null | undefined, query: string, cap = COUNT_CAP): number {
  const re = searchRegExp(query);
  if (!re || !text) return 0;
  let n = 0;
  while (re.exec(text) && n < cap) n++;
  return n;
}

/** Sum of matches over separate strings (a match never spans two of them, like separate lines of UI). */
export function countInTexts(texts: Array<string | null | undefined | false>, query: string, cap = COUNT_CAP): number {
  let n = 0;
  for (const t of texts) {
    if (!t) continue;
    n += countMatches(t, query, cap - n);
    if (n >= cap) break;
  }
  return n;
}

function primitiveText(value: unknown): string {
  return value === null ? 'null' : String(value);
}

/** Matches in a JSON value as the JSON tree shows it: object keys and primitive values (strings without quotes). */
export function countJsonMatches(value: unknown, query: string, cap = COUNT_CAP): number {
  if (!searchRegExp(query)) return 0;
  let n = 0;
  const walk = (v: unknown): void => {
    if (n >= cap) return;
    if (v !== null && typeof v === 'object') {
      if (Array.isArray(v)) {
        for (const item of v) walk(item);
      } else {
        for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
          n += countMatches(k, query, cap - n);
          walk(child);
          if (n >= cap) return;
        }
      }
      return;
    }
    n += countMatches(primitiveText(v), query, cap - n);
  };
  walk(value);
  return n;
}

/** Whether a JSON value (keys or primitives, at any depth) contains the query. */
export function jsonContains(value: unknown, query: string): boolean {
  return countJsonMatches(value, query, 1) > 0;
}

/**
 * Index of the last child of a JSON object/array whose key or subtree
 * matches (-1 if none) — the tree opens that node and pages far enough to show it.
 */
export function lastMatchingChild(value: unknown, query: string): number {
  if (value === null || typeof value !== 'object' || !searchRegExp(query)) return -1;
  const isArray = Array.isArray(value);
  const entries = isArray ? (value as unknown[]).map((v, i) => [String(i), v] as const) : Object.entries(value as Record<string, unknown>);
  for (let i = entries.length - 1; i >= 0; i--) {
    const [k, v] = entries[i];
    if ((!isArray && countMatches(k, query, 1) > 0) || jsonContains(v, query)) return i;
  }
  return -1;
}

/** Whether the text has a match that starts at or after `from` (used to expand clipped text). */
export function hasMatchFrom(text: string, query: string, from: number): boolean {
  const re = searchRegExp(query);
  if (!re) return false;
  re.lastIndex = Math.max(0, from - query.length + 1);
  return re.exec(text) !== null;
}
