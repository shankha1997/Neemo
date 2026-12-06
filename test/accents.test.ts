import { describe, expect, it } from 'vitest';
import { ACCENTS, accentVars, contrastRatio } from '../src/shared/accents';

// Darkest / lightest panels the accent sits on (glass panels over the aurora, measured).
const DARK_PANEL = '#17161f';
const LIGHT_PANEL = '#ffffff';

describe('accent palettes', () => {
  it('offers at least 10, with unique ids', () => {
    expect(ACCENTS.length).toBeGreaterThanOrEqual(10);
    expect(new Set(ACCENTS.map(a => a.id)).size).toBe(ACCENTS.length);
  });

  for (const a of ACCENTS) {
    it(`${a.label} reads in both themes`, () => {
      const [dark, dark2] = a.dark;
      const [light, light2] = a.light;
      expect(contrastRatio(dark, DARK_PANEL)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light, LIGHT_PANEL)).toBeGreaterThanOrEqual(4.3);
      // White button text on both stops of the gradient.
      for (const c of [dark, dark2]) expect(contrastRatio(c, '#ffffff')).toBeGreaterThanOrEqual(3);
      for (const c of [light, light2]) expect(contrastRatio(c, '#ffffff')).toBeGreaterThanOrEqual(4.3);
    });
  }

  it('leaves the default to the stylesheets', () => {
    expect(accentVars('sushi', 'dark')).toBeNull();
    expect(accentVars('unknown', 'dark')).toBeNull();
    expect(accentVars('deepsea', 'light')?.['--accent']).toBe('#1d6fd6');
    expect(accentVars('deepsea', 'dark')?.['--accent-gradient']).toContain('#8b5cf6');
  });

  it('knows contrast', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
  });
});
