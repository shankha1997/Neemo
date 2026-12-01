import type { NetworkEntryDetails, NetworkRequestEntry } from '../../../shared/types';

export const SENSITIVE_HEADER_NAMES: ReadonlySet<string> = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'cookie2',
  'set-cookie',
  'set-cookie2',
  'x-auth-token'
]);

export const REDACTED_VALUE = '[REDACTED]';

export interface OutputLimiterOptions {
  readonly maxStringChars?: number;
  readonly maxArrayItems?: number;
  readonly maxObjectKeys?: number;
  readonly maxDepth?: number;
  readonly maxTotalChars?: number;
}

const DEFAULT_MAX_STRING_CHARS = 8_000;
const DEFAULT_MAX_ARRAY_ITEMS = 100;
const DEFAULT_MAX_OBJECT_KEYS = 200;
const DEFAULT_MAX_DEPTH = 12;
const DEFAULT_MAX_TOTAL_CHARS = 100_000;

/**
 * Redacts sensitive auth & cookie headers unless explicitly allowed for the project.
 */
export function redactHeaders(
  headers: Record<string, string> | undefined,
  allowSensitive = false
): Record<string, string> | undefined {
  if (!headers) return undefined;
  if (allowSensitive) return { ...headers };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = SENSITIVE_HEADER_NAMES.has(k.trim().toLowerCase()) ? REDACTED_VALUE : v;
  }
  return out;
}

/**
 * Returns a copy of a NetworkRequestEntry with Authorization / Cookie / Set-Cookie headers redacted.
 */
export function redactNetworkEntry(entry: NetworkRequestEntry, allowSensitive = false): NetworkRequestEntry {
  if (allowSensitive) return entry;
  return {
    ...entry,
    ...(entry.headers ? { headers: redactHeaders(entry.headers, false) } : {}),
    ...(entry.responseHeaders ? { responseHeaders: redactHeaders(entry.responseHeaders, false) } : {})
  };
}

/**
 * Returns a copy of NetworkEntryDetails safe for MCP output.
 */
export function redactNetworkDetails(details: NetworkEntryDetails, allowSensitive = false): NetworkEntryDetails {
  if (allowSensitive) return details;
  return { ...details };
}

/**
 * Detects JS expressions attempting to read browser cookies or localStorage
 * without false-positiving on CSS selectors like `.cookie-banner` or `[data-cookie]`.
 */
export function containsRestrictedBrowserStorageAccess(expression: string): string | null {
  const withoutComments = expression.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');

  if (/\bdocument\s*(?:\.\s*cookie\b|\[\s*['"`]cookie['"`]\s*\])/.test(withoutComments)) {
    return 'document.cookie';
  }
  if (/\bcookieStore\b/.test(withoutComments)) {
    return 'cookieStore';
  }
  if (
    /(?<![.\w-])(?:(?:window|globalThis|self)\s*\.\s*)?localStorage\b|\[\s*['"`]localStorage['"`]\s*\]/.test(
      withoutComments
    )
  ) {
    // Avoid blocking CSS selectors inside quotes like querySelector('.localStorage')
    const strippedStrings = withoutComments.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, match =>
      /\blocalStorage\b/.test(match) && !/^['"`][.#\[]/.test(match) ? match : '""'
    );
    if (
      /(?<![.\w-])(?:(?:window|globalThis|self)\s*\.\s*)?localStorage\b|\[\s*['"`]localStorage['"`]\s*\]/.test(
        strippedStrings
      )
    ) {
      return 'localStorage';
    }
  }
  return null;
}

export function truncateClasses(
  classes: readonly string[],
  maxCount = 12,
  maxClassChars = 64
): { readonly classes: readonly string[]; readonly classesTruncated: boolean; readonly totalClasses: number } {
  const cleaned = classes.filter(Boolean);
  const sliced = cleaned.slice(0, maxCount).map(c => (c.length > maxClassChars ? `${c.slice(0, maxClassChars)}…` : c));
  const anyClassTruncated = cleaned.slice(0, maxCount).some(c => c.length > maxClassChars);
  return {
    classes: sliced,
    classesTruncated: cleaned.length > maxCount || anyClassTruncated,
    totalClasses: cleaned.length
  };
}

export interface CappedOutputResult<T = unknown> {
  readonly value: T;
  readonly truncated: boolean;
  readonly truncationReasons: readonly string[];
}

/**
 * Recursively caps string lengths, array lengths, object keys, recursion depth,
 * and total serialized JSON size so large DOM/network/eval payloads never blow up context.
 */
export function capToolOutput<T>(input: T, options: OutputLimiterOptions = {}): CappedOutputResult<T> {
  const maxStringChars = options.maxStringChars ?? DEFAULT_MAX_STRING_CHARS;
  const maxArrayItems = options.maxArrayItems ?? DEFAULT_MAX_ARRAY_ITEMS;
  const maxObjectKeys = options.maxObjectKeys ?? DEFAULT_MAX_OBJECT_KEYS;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxTotalChars = options.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS;

  const reasons: string[] = [];
  const seen = new WeakSet<object>();

  const recordReason = (msg: string) => {
    if (reasons.length < 8 && !reasons.includes(msg)) reasons.push(msg);
  };

  const transform = (val: unknown, depth: number, strLimit: number, arrLimit: number): unknown => {
    if (val === null || val === undefined) return val;
    if (typeof val === 'string') {
      if (val.length > strLimit) {
        recordReason(`String truncated from ${val.length} to ${strLimit} chars.`);
        return `${val.slice(0, strLimit)}... [truncated, ${val.length} chars total]`;
      }
      return val;
    }
    if (typeof val === 'number' || typeof val === 'boolean') return val;
    if (typeof val === 'bigint') return `${val.toString()}n`;
    if (typeof val !== 'object') return String(val);

    if (seen.has(val)) {
      recordReason('Circular reference replaced.');
      return '[Circular]';
    }
    if (depth >= maxDepth) {
      recordReason(`Object depth truncated at ${maxDepth}.`);
      return '[Max depth exceeded]';
    }

    seen.add(val);
    try {
      if (Array.isArray(val)) {
        const sliced = val.length > arrLimit ? val.slice(0, arrLimit) : val;
        if (val.length > arrLimit) {
          recordReason(`Array truncated from ${val.length} to ${arrLimit} items.`);
        }
        return sliced.map(item => transform(item, depth + 1, strLimit, arrLimit));
      }

      const entries = Object.entries(val as Record<string, unknown>);
      const limited = entries.length > maxObjectKeys ? entries.slice(0, maxObjectKeys) : entries;
      if (entries.length > maxObjectKeys) {
        recordReason(`Object keys truncated from ${entries.length} to ${maxObjectKeys}.`);
      }
      const out: Record<string, unknown> = {};
      for (const [k, v] of limited) {
        if (v !== undefined) {
          out[k] = transform(v, depth + 1, strLimit, arrLimit);
        }
      }
      return out;
    } finally {
      seen.delete(val);
    }
  };

  let capped = transform(input, 0, maxStringChars, maxArrayItems);
  let serialized = JSON.stringify(capped) ?? '';

  // Second tightening pass if many medium items still exceed total budget.
  if (serialized.length > maxTotalChars) {
    recordReason(`Total output exceeded ${maxTotalChars} chars (${serialized.length} chars); tightened limits.`);
    const tighterStr = Math.max(256, Math.floor(maxStringChars / 4));
    const tighterArr = Math.max(10, Math.floor(maxArrayItems / 4));
    capped = transform(input, 0, tighterStr, tighterArr);
    serialized = JSON.stringify(capped) ?? '';

    // Final hard budget trim on top-level arrays or object properties if still over budget.
    if (serialized.length > maxTotalChars) {
      if (Array.isArray(capped)) {
        const arr = [...capped];
        while (arr.length > 1 && (JSON.stringify(arr)?.length ?? 0) > maxTotalChars) {
          arr.pop();
        }
        capped = arr;
      } else if (capped && typeof capped === 'object') {
        const obj = { ...(capped as Record<string, unknown>) };
        const arrayKey = Object.keys(obj).find(k => Array.isArray(obj[k]));
        if (arrayKey) {
          const arr = [...(obj[arrayKey] as unknown[])];
          while (arr.length > 1 && (JSON.stringify({ ...obj, [arrayKey]: arr })?.length ?? 0) > maxTotalChars) {
            arr.length = Math.max(1, Math.floor(arr.length * 0.7));
          }
          obj[arrayKey] = arr;
          if ('count' in obj) obj['count'] = arr.length;
        }
        capped = obj;
      } else if (typeof capped === 'string') {
        capped = `${capped.slice(0, Math.max(200, maxTotalChars - 64))}... [truncated]`;
      }
    }
  }

  return {
    value: capped as T,
    truncated: reasons.length > 0,
    truncationReasons: reasons
  };
}

/**
 * Wraps an MCP object response with output capping and explicit `truncated` / `truncationNote` fields.
 */
export function capObjectResponse<T extends Record<string, unknown>>(
  data: T,
  options?: OutputLimiterOptions
): Record<string, unknown> {
  const { value, truncated, truncationReasons } = capToolOutput(data, options);
  const out: Record<string, unknown> =
    value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : { result: value };
  if (truncated) {
    out['truncated'] = true;
    out['truncationNote'] = truncationReasons.join(' ');
  }
  return out;
}
