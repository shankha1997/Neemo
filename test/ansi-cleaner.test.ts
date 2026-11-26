import { describe, it, expect } from 'vitest';
import { cleanAnsi } from '../src/shared/ansi-cleaner';

describe('ANSI Cleaner Utility', () => {
  it('should strip standard ANSI SGR color sequences', () => {
    const raw = '\u001b[31mRed text\u001b[0m and \u001b[32mGreen text\u001b[0m';
    expect(cleanAnsi(raw)).toBe('Red text and Green text');
  });

  it('should strip bold, dim, and reset codes', () => {
    const raw = '\u001b[1mBold\u001b[22m \u001b[2mDim\u001b[22m';
    expect(cleanAnsi(raw)).toBe('Bold Dim');
  });

  it('should clean orphaned bracket codes from the user screenshot', () => {
    const raw = '[33m[0[43;33m[0[43;30mWARNING[43;33m][0m [1mNG8107: The left side of this optional chain\n' +
      '[37m 216 | ... role="cell">{{ contact.ac_email?.([32mtrim([37m) || \'-\' }}</span>\n' +
      '11:35:47 AM [1mLocal:[22m [36mhttp://localhost:[1m4200[22m/[39m';

    const cleaned = cleanAnsi(raw);
    expect(cleaned).not.toContain('[33m');
    expect(cleaned).not.toContain('[0m');
    expect(cleaned).not.toContain('[32m');
    expect(cleaned).not.toContain('[37m');
    expect(cleaned).not.toContain('[1m');
    expect(cleaned).not.toContain('[22m');
    expect(cleaned).not.toContain('[36m');
    expect(cleaned).not.toContain('[39m');
    expect(cleaned).toContain('WARNING NG8107: The left side of this optional chain');
    expect(cleaned).toContain('contact.ac_email?.(trim() || \'-\' }}</span>');
    expect(cleaned).toContain('Local: http://localhost:4200/');
  });

  it('should preserve valid square brackets in code like arrays and generics', () => {
    const code = 'const arr = [1, 2, 3]; const item = list[0];';
    expect(cleanAnsi(code)).toBe(code);
  });
});
