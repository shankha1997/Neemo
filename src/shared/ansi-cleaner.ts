/**
 * Strips all ANSI escape sequences, SGR color codes, cursor control codes,
 * and orphan bracket style codes from terminal process outputs.
 */
export function cleanAnsi(text: string): string {
  if (!text) return '';
  return text
    // 1. Full standard ANSI escape codes with \u001b or \u009b (ECMA-48)
    .replace(/[\u001b\u009b][[()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%_~_]+)*))?\u0007|(?:(?:\d{1,4}(?:;\d{0,4})*)?[a-zA-Z~]))/g, '')
    // 2. OSC and other multi-character escapes
    .replace(/\u001b\].*?(\u0007|\u001b\\)/g, '')
    .replace(/\u001b[@-Z\\-_]/g, '')
    // 3. Clean chained rogue control prefixes like [0[ before bracket codes
    .replace(/\[0+(?=\[)/g, '')
    // 4. Orphaned bracket color / SGR codes (ends with 'm') where ESC byte was lost or dropped
    // e.g. [33m, [0m, [1m, [43;33m, [43;30m, [22m, [36m, [39m
    .replace(/\[\d{1,3}(?:;\d{1,3})*m/g, '')
    // 5. Orphaned specific ANSI cursor/screen command letters (A-H, J, K, s, u, f, h, l, r)
    .replace(/\[\??\d{1,4}[A-HJ-Ksuhlrf]/g, '')
    .replace(/(?:WARNING)\]/g, 'WARNING')
    // 6. Strip non-printable ASCII control characters except \t (tab), \n (newline), \r (carriage return)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    // Normalize lone carriage returns
    .replace(/\r(?!\n)/g, '\n');
}
