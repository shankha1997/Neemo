/**
 * Accent colours (Settings › Appearance). Each has one shade per theme, chosen so that
 * - as text it reads on the theme's panels (≥ 4.5:1 on dark, ≥ 4.3:1 on white, like Sushi red), and
 * - white button text reads on it (≥ 3:1 on dark, ≥ 4.3:1 on light).
 * Each is a gradient from that shade (also used alone, for text and borders) to a second,
 * neighbouring hue; white text must read on the second stop too.
 * test/accents.test.ts checks every shade against these rules.
 */
export interface AccentPalette {
  id: string;
  label: string;
  /** [main, second]: main is the solid accent (text, borders); the gradient runs main → second. */
  dark: [string, string];
  light: [string, string];
}

export const DEFAULT_ACCENT = 'sushi';

export const ACCENTS: AccentPalette[] = [
  { id: 'sushi', label: 'Sushi red', dark: ['#ef4f5f', '#e23744'], light: ['#e23744', '#bf2938'] },
  { id: 'sunset', label: 'Sunset', dark: ['#ea6633', '#e0457a'], light: ['#c2410c', '#d61f69'] },
  { id: 'golden', label: 'Golden hour', dark: ['#cc7a0a', '#e2553a'], light: ['#a16207', '#c2410c'] },
  { id: 'meadow', label: 'Meadow', dark: ['#58a52f', '#0f9a8a'], light: ['#3d7a1c', '#0f766e'] },
  { id: 'mint', label: 'Mint', dark: ['#14a874', '#1d8fd6'], light: ['#047857', '#0369a1'] },
  { id: 'lagoon', label: 'Lagoon', dark: ['#13a3ad', '#3b7cf0'], light: ['#0f7c85', '#1d4ed8'] },
  { id: 'arctic', label: 'Arctic', dark: ['#1d98d6', '#6a6ff5'], light: ['#0369a1', '#4338ca'] },
  { id: 'deepsea', label: 'Deep sea', dark: ['#3b8ff0', '#8b5cf6'], light: ['#1d6fd6', '#6d28d9'] },
  { id: 'twilight', label: 'Twilight', dark: ['#7577f7', '#c24fd6'], light: ['#4f46e5', '#a21caf'] },
  { id: 'aurora', label: 'Aurora', dark: ['#9a6bfa', '#e555a0'], light: ['#7c3aed', '#be185d'] },
  { id: 'berry', label: 'Berry', dark: ['#d74fd0', '#ef5a6a'], light: ['#b5179e', '#d02a3c'] },
  { id: 'northern', label: 'Northern lights', dark: ['#14a874', '#8b5cf6'], light: ['#047857', '#6d28d9'] }
];

/** Every CSS variable `accentVars` sets, so switching back can remove them all. */
export const ACCENT_VAR_NAMES = [
  '--accent',
  '--accent-hover',
  '--accent-strong',
  '--accent-soft',
  '--accent-softer',
  '--accent-glow',
  '--accent-gradient',
  '--accent-aurora',
  '--hero-a',
  '--hero-b',
  '--accent-aurora-2'
] as const;

const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
const toHex = (c: number[]) => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
/** Mix `hex` toward white (amount > 0) or black (amount < 0). */
export const shade = (hex: string, amount: number) =>
  toHex(rgb(hex).map(v => (amount > 0 ? v + (255 - v) * amount : v * (1 + amount))));

export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) =>
    rgb(hex)
      .map(v => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      })
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export const accentGradient = (p: AccentPalette, theme: 'dark' | 'light') => `linear-gradient(135deg, ${p[theme][0]} 0%, ${p[theme][1]} 100%)`;

/** The accent tokens for one palette and theme; null for the default (tokens.css / glass.css already hold it). */
export function accentVars(id: string | undefined, theme: 'dark' | 'light'): Record<(typeof ACCENT_VAR_NAMES)[number], string> | null {
  const palette = ACCENTS.find(a => a.id === id);
  if (!palette || palette.id === DEFAULT_ACCENT) return null;
  const [base, second] = palette[theme];
  const strong = shade(base, -0.12);
  const rgba = (hex: string, alpha: number) => `rgba(${rgb(hex).join(', ')}, ${alpha})`;
  const a = (alpha: number) => rgba(base, alpha);
  const dark = theme === 'dark';
  return {
    '--accent': base,
    '--accent-hover': shade(base, dark ? 0.12 : 0.1),
    '--accent-strong': strong,
    '--accent-soft': a(dark ? 0.16 : 0.09),
    '--accent-softer': a(dark ? 0.09 : 0.05),
    '--accent-glow': a(dark ? 0.38 : 0.3),
    '--accent-gradient': accentGradient(palette, theme),
    '--accent-aurora': a(dark ? 0.4 : 0.3),
    '--accent-aurora-2': rgba(second, dark ? 0.34 : 0.26),
    // The Home hero's glows: both stops of the gradient (the third, violet one stays).
    '--hero-a': dark ? a(0.34) : rgba(shade(base, 0.3), 0.42),
    '--hero-b': dark ? rgba(second, 0.24) : rgba(shade(second, 0.4), 0.34)
  };
}
