// node tools/gen-accents-svg.mjs — writes docs/accents.svg (README graphic) from the palettes in src/shared/accents.ts.
import fs from 'fs';
const repo = process.argv[2] || '.';
const src = fs.readFileSync(`${repo}/src/shared/accents.ts`, 'utf8');
const P = [...src.matchAll(/id: '(\w+)', label: '([^']+)', dark: \['(#\w+)', '(#\w+)'\], light: \['(#\w+)', '(#\w+)'\]/g)].map(m => ({ id: m[1], label: m[2], dark: [m[3], m[4]], light: [m[5], m[6]] }));
if (P.length !== 12) throw new Error('expected 12 palettes, got ' + P.length);

const N = P.length, STEP = 2.2, DUR = N * STEP, X0 = 100, DX = 90;
const cx = i => X0 + i * DX;
// Keyframes: hold each palette, then glide to the next in the last ~18% of its slot.
const kf = (val) => {
  let out = '';
  for (let i = 0; i <= N; i++) {
    const v = val(i % N), start = (i / N) * 100, hold = ((i + 0.82) / N) * 100;
    out += `${start.toFixed(2)}% { ${v} } `;
    if (i < N) out += `${hold.toFixed(2)}% { ${v} } `;
  }
  return out;
};
const sw = (p, row, y) => `    <circle cx="${cx(P.indexOf(p))}" cy="${y}" r="24" fill="url(#g-${row}-${p.id})"/>`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 420" width="1280" height="420" role="img" aria-labelledby="t d">
  <title id="t">Neemo accent colours</title>
  <desc id="d">Twelve two-colour gradient accents, each with its own shades for the dark and the light theme: ${P.map(p => p.label).join(', ')}. A highlight steps through them while a sample Start button and link take each one on.</desc>
  <defs>
${P.map(p => ['dark', 'light'].map(t => `    <linearGradient id="g-${t}-${p.id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p[t][0]}"/><stop offset="1" stop-color="${p[t][1]}"/></linearGradient>`).join('\n')).join('\n')}
    <linearGradient id="btn-d" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${P[0].dark[0]}" class="bd0"/><stop offset="1" stop-color="${P[0].dark[1]}" class="bd1"/></linearGradient>
    <linearGradient id="btn-l" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${P[0].light[0]}" class="bl0"/><stop offset="1" stop-color="${P[0].light[1]}" class="bl1"/></linearGradient>
  </defs>
  <style>
    text { font-family: 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif; }
    .h { font-size: 22px; font-weight: 800; fill: #f2f2f2; }
    .sub { font-size: 14px; fill: #a8a8a8; }
    .lab { font-size: 11px; fill: #b5b5b5; text-anchor: middle; }
    .tag { font-size: 11px; font-weight: 700; letter-spacing: 1.5px; }
    .mono { font-family: 'Cascadia Mono', Consolas, monospace; }
    .ring { animation: ring ${DUR}s infinite; }
    .bd0 { animation: bd0 ${DUR}s infinite; } .bd1 { animation: bd1 ${DUR}s infinite; }
    .bl0 { animation: bl0 ${DUR}s infinite; } .bl1 { animation: bl1 ${DUR}s infinite; }
    .td { animation: td ${DUR}s infinite; } .tl { animation: tl ${DUR}s infinite; }
    @keyframes ring { ${kf(i => `transform: translateX(${i * DX}px);`)}}
    @keyframes bd0 { ${kf(i => `stop-color: ${P[i].dark[0]};`)}}
    @keyframes bd1 { ${kf(i => `stop-color: ${P[i].dark[1]};`)}}
    @keyframes bl0 { ${kf(i => `stop-color: ${P[i].light[0]};`)}}
    @keyframes bl1 { ${kf(i => `stop-color: ${P[i].light[1]};`)}}
    @keyframes td { ${kf(i => `fill: ${P[i].dark[0]};`)}}
    @keyframes tl { ${kf(i => `fill: ${P[i].light[0]};`)}}
    @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
  </style>

  <rect width="1280" height="420" rx="24" fill="#0f0f12"/>
  <text x="48" y="56" class="h">12 gradient accents</text>
  <text x="48" y="80" class="sub">Settings › Appearance · two neighbouring hues each, tuned separately for dark and light, contrast-tested</text>

  <!-- swatch rows -->
  <rect x="48" y="104" width="1100" height="76" rx="16" fill="#17161f" stroke="#ffffff" stroke-opacity="0.08"/>
  <rect x="48" y="192" width="1100" height="76" rx="16" fill="#ffffff"/>
  <text x="1166" y="147" class="tag" fill="#8a8a8a">DARK</text>
  <text x="1166" y="235" class="tag" fill="#8a8a8a">LIGHT</text>
${P.map(p => sw(p, 'dark', 142)).join('\n')}
${P.map(p => sw(p, 'light', 230)).join('\n')}
${P.map((p, i) => `  <text x="${cx(i)}" y="292" class="lab">${p.label}</text>`).join('\n')}
  <rect x="${cx(0) - 38}" y="110" width="76" height="190" rx="18" fill="none" stroke="#ffffff" stroke-opacity="0.55" stroke-width="2" class="ring"/>

  <!-- the selected accent, applied -->
  <g transform="translate(48 320)">
    <rect width="560" height="72" rx="16" fill="#17161f" stroke="#ffffff" stroke-opacity="0.08"/>
    <rect x="20" y="18" width="112" height="36" rx="12" fill="url(#btn-d)"/>
    <path d="M44 28 l12 8 l-12 8 z" fill="#ffffff"/>
    <text x="64" y="41" font-size="14" font-weight="700" fill="#ffffff">Start</text>
    <text x="156" y="41" font-size="14" font-weight="600" class="mono td" fill="${P[0].dark[0]}">http://localhost:5173</text>
    <text x="370" y="41" font-size="13" fill="#9a9a9a">web-dashboard · running</text>
  </g>
  <g transform="translate(624 320)">
    <rect width="524" height="72" rx="16" fill="#ffffff"/>
    <rect x="20" y="18" width="112" height="36" rx="12" fill="url(#btn-l)"/>
    <path d="M44 28 l12 8 l-12 8 z" fill="#ffffff"/>
    <text x="64" y="41" font-size="14" font-weight="700" fill="#ffffff">Start</text>
    <text x="156" y="41" font-size="14" font-weight="600" class="mono tl" fill="${P[0].light[0]}">http://localhost:5173</text>
    <text x="370" y="41" font-size="13" fill="#5c5c5c">web-dashboard · running</text>
  </g>
</svg>
`;
fs.writeFileSync(`${repo}/docs/accents.svg`, svg);
console.log('wrote', svg.length, 'bytes');
