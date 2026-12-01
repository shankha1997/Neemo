/**
 * Pure CSS specificity calculator and CDP CSS.getMatchedStylesForNode cascade analyzer.
 * No Electron dependencies so it is unit-tested directly.
 */

export type SpecificityTuple = readonly [number, number, number];

export interface MatchedSelectorInfo {
  readonly selector: string;
  readonly specificity: SpecificityTuple;
  readonly specificityLabel: string;
}

export interface MatchedDeclarationInfo {
  readonly name: string;
  readonly value: string;
  readonly important: boolean;
  readonly implicit?: boolean;
  readonly disabled?: boolean;
  readonly wins: boolean;
}

export interface MatchedRuleCascadeEntry {
  readonly cascadeIndex: number;
  readonly origin: string;
  readonly stylesheetUrl: string;
  readonly media: readonly string[];
  readonly layers: readonly string[];
  readonly matchingSelectors: readonly MatchedSelectorInfo[];
  readonly highestSpecificity: SpecificityTuple;
  readonly declarations: readonly MatchedDeclarationInfo[];
}

export interface WinningDeclarationInfo {
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
  readonly origin: string;
  readonly selector: string;
  readonly specificity: SpecificityTuple;
  readonly stylesheetUrl: string;
  readonly cascadeIndex: number;
}

export interface MatchedStylesAnalysis {
  readonly rules: readonly MatchedRuleCascadeEntry[];
  readonly winners: Readonly<Record<string, WinningDeclarationInfo>>;
  readonly winner?: WinningDeclarationInfo;
  readonly computedValue?: string;
}

const LEGACY_PSEUDO_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter']);

function splitTopLevelSelectors(input: string): string[] {
  const out: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote: string | null = null;
  let start = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depthParen++;
    } else if (ch === ')') {
      depthParen = Math.max(0, depthParen - 1);
    } else if (ch === '[') {
      depthBracket++;
    } else if (ch === ']') {
      depthBracket = Math.max(0, depthBracket - 1);
    } else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
      const part = input.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const last = input.slice(start).trim();
  if (last) out.push(last);
  return out;
}

export function compareSpecificity(a: SpecificityTuple, b: SpecificityTuple): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

function maxSpecificity(list: readonly SpecificityTuple[]): SpecificityTuple {
  let best: SpecificityTuple = [0, 0, 0];
  for (const item of list) {
    if (compareSpecificity(item, best) > 0) best = item;
  }
  return best;
}

function addSpecificity(a: SpecificityTuple, b: SpecificityTuple): SpecificityTuple {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function readBalancedParen(str: string, openIdx: number): { content: string; endIdx: number } {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return { content: str.slice(openIdx + 1, i), endIdx: i };
      }
    }
  }
  return { content: str.slice(openIdx + 1), endIdx: str.length - 1 };
}

/**
 * Computes CSS Selector Level 4 specificity `[a, b, c]` (`#id`, `.class/[attr]/:pseudo`, `tag/::pseudo-el`).
 */
export function computeSelectorSpecificity(selector: string): SpecificityTuple {
  const selectors = splitTopLevelSelectors(selector);
  if (selectors.length > 1) {
    return maxSpecificity(selectors.map(computeSelectorSpecificity));
  }
  const s = selectors[0] ?? '';
  let a = 0;
  let b = 0;
  let c = 0;
  let i = 0;

  const isIdentStart = (ch: string) => /[a-zA-Z_-]|[^\x00-\x7f]/.test(ch);
  const isIdentChar = (ch: string) => /[a-zA-Z0-9_-]|[^\x00-\x7f]/.test(ch);
  const readIdent = () => {
    const start = i;
    while (i < s.length) {
      if (s[i] === '\\' && i + 1 < s.length) {
        i += 2;
      } else if (isIdentChar(s[i]!)) {
        i++;
      } else {
        break;
      }
    }
    return s.slice(start, i);
  };

  while (i < s.length) {
    const ch = s[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '>' || ch === '+' || ch === '~' || ch === '&') {
      i++;
      continue;
    }
    if (ch === '*') {
      i++;
      continue;
    }
    if (ch === '|') {
      // Namespace separator `ns|tag` or `*|tag`
      i++;
      continue;
    }
    if (ch === '#') {
      i++;
      if (readIdent()) a++;
      continue;
    }
    if (ch === '.') {
      i++;
      if (readIdent()) b++;
      continue;
    }
    if (ch === '[') {
      b++;
      i++;
      let quote: string | null = null;
      while (i < s.length) {
        const c2 = s[i]!;
        if (quote) {
          if (c2 === '\\') i += 2;
          else if (c2 === quote) {
            quote = null;
            i++;
          } else i++;
        } else if (c2 === '"' || c2 === "'") {
          quote = c2;
          i++;
        } else if (c2 === ']') {
          i++;
          break;
        } else {
          i++;
        }
      }
      continue;
    }
    if (ch === ':') {
      const isDouble = s[i + 1] === ':';
      i += isDouble ? 2 : 1;
      const name = readIdent().toLowerCase();
      if (!name) continue;

      if (s[i] === '(') {
        const { content, endIdx } = readBalancedParen(s, i);
        i = endIdx + 1;

        if (isDouble) {
          c++;
        } else if (name === 'where') {
          // :where() always contributes 0 specificity
        } else if (name === 'is' || name === 'not' || name === 'has' || name === 'matches' || name === '-webkit-any') {
          const argMax = maxSpecificity(splitTopLevelSelectors(content).map(computeSelectorSpecificity));
          a += argMax[0];
          b += argMax[1];
          c += argMax[2];
        } else if (name === 'nth-child' || name === 'nth-last-child') {
          b++;
          const ofMatch = /\bof\s+([\s\S]+)$/i.exec(content);
          if (ofMatch?.[1]) {
            const innerMax = maxSpecificity(splitTopLevelSelectors(ofMatch[1]).map(computeSelectorSpecificity));
            a += innerMax[0];
            b += innerMax[1];
            c += innerMax[2];
          }
        } else {
          b++;
        }
      } else if (isDouble || LEGACY_PSEUDO_ELEMENTS.has(name)) {
        c++;
      } else {
        b++;
      }
      continue;
    }
    if (isIdentStart(ch)) {
      readIdent();
      // Skip namespace prefix `svg|rect`
      if (s[i] === '|') {
        i++;
        continue;
      }
      c++;
      continue;
    }
    i++;
  }

  return [a, b, c];
}

export function formatSpecificity(spec: SpecificityTuple): string {
  return `(${spec[0]}, ${spec[1]}, ${spec[2]})`;
}

interface CandidateDecl {
  readonly ruleIndex: number;
  readonly declIndex: number;
  readonly originRank: number;
  readonly important: boolean;
  readonly isInline: boolean;
  readonly layerKey: string;
  readonly specificity: SpecificityTuple;
  readonly property: string;
  readonly value: string;
  readonly origin: string;
  readonly selector: string;
  readonly stylesheetUrl: string;
}

function originImportanceRank(origin: string, important: boolean): number {
  if (!important) {
    if (origin === 'user-agent') return 1;
    if (origin === 'user' || origin === 'injected') return 2;
    if (origin === 'attribute') return 3;
    if (origin === 'regular') return 4;
    if (origin === 'inline') return 5;
    return 4;
  }
  // !important reverses origin priority
  if (origin === 'inline') return 6;
  if (origin === 'regular') return 6;
  if (origin === 'user' || origin === 'injected') return 7;
  if (origin === 'user-agent') return 8;
  return 6;
}

function compareCascadeCandidates(
  a: CandidateDecl,
  b: CandidateDecl,
  layerOrder: ReadonlyMap<string, number>
): number {
  if (a.originRank !== b.originRank) return a.originRank - b.originRank;

  // Author @layer ordering
  if (a.origin === 'regular' && b.origin === 'regular' && a.layerKey !== b.layerKey) {
    const aLayered = a.layerKey.length > 0;
    const bLayered = b.layerKey.length > 0;
    if (!a.important) {
      // Normal: unlayered beats layered; later layer beats earlier layer
      if (!aLayered && bLayered) return 1;
      if (aLayered && !bLayered) return -1;
      return (layerOrder.get(a.layerKey) ?? 0) - (layerOrder.get(b.layerKey) ?? 0);
    } else {
      // !important: earlier layer beats later layer, and layered beats unlayered
      if (aLayered && !bLayered) return 1;
      if (!aLayered && bLayered) return -1;
      return (layerOrder.get(b.layerKey) ?? 0) - (layerOrder.get(a.layerKey) ?? 0);
    }
  }

  if (a.isInline !== b.isInline) return a.isInline ? 1 : -1;

  const specCmp = compareSpecificity(a.specificity, b.specificity);
  if (specCmp !== 0) return specCmp;

  if (a.ruleIndex !== b.ruleIndex) return a.ruleIndex - b.ruleIndex;
  return a.declIndex - b.declIndex;
}

export interface CdpMatchedStylesInput {
  readonly matchedCSSRules?: readonly any[];
  readonly inlineStyle?: any;
  readonly attributesStyle?: any;
}

/**
 * Converts raw CDP `CSS.getMatchedStylesForNode` output into cascade-ordered rules
 * with origin, stylesheet URL, @media/@layer, selector specificity, declarations,
 * and winning declaration per property.
 */
export function analyzeMatchedStyles(
  matched: CdpMatchedStylesInput,
  options: {
    readonly property?: string;
    readonly styleSheetUrls?: ReadonlyMap<string, string>;
    readonly computedStyles?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
  } = {}
): MatchedStylesAnalysis {
  const filterProp = options.property?.trim().toLowerCase() || undefined;
  const sheetUrls = options.styleSheetUrls ?? new Map<string, string>();
  const layerOrder = new Map<string, number>();
  let nextLayerOrd = 0;

  const rawRules: Array<{
    cascadeIndex: number;
    origin: string;
    stylesheetUrl: string;
    media: string[];
    layers: string[];
    layerKey: string;
    isInline: boolean;
    matchingSelectors: MatchedSelectorInfo[];
    highestSpecificity: SpecificityTuple;
    rawDeclarations: Array<{ name: string; value: string; important: boolean; implicit?: boolean; disabled?: boolean; parsedOk?: boolean }>;
  }> = [];

  const registerLayerKey = (layers: string[]): string => {
    if (!layers.length) return '';
    const key = layers.join('.');
    if (!layerOrder.has(key)) {
      layerOrder.set(key, nextLayerOrd++);
    }
    return key;
  };

  if (matched.attributesStyle?.cssProperties?.length) {
    rawRules.push({
      cascadeIndex: rawRules.length,
      origin: 'attribute',
      stylesheetUrl: '<html-attributes>',
      media: [],
      layers: [],
      layerKey: '',
      isInline: false,
      matchingSelectors: [{ selector: '<attributes>', specificity: [0, 0, 0], specificityLabel: '(0, 0, 0)' }],
      highestSpecificity: [0, 0, 0],
      rawDeclarations: (matched.attributesStyle.cssProperties as any[]).map(p => ({
        name: String(p.name || ''),
        value: String(p.value || ''),
        important: Boolean(p.important),
        ...(p.implicit ? { implicit: true } : {}),
        ...(p.disabled ? { disabled: true } : {}),
        ...(p.parsedOk === false ? { parsedOk: false } : {})
      }))
    });
  }

  for (const item of matched.matchedCSSRules ?? []) {
    const rule = item?.rule;
    if (!rule) continue;
    const origin: string = rule.origin || 'regular';
    const sheetId: string | undefined = rule.styleSheetId;
    const stylesheetUrl =
      (sheetId && sheetUrls.get(sheetId)) ||
      (origin === 'user-agent' ? '<user-agent>' : origin === 'injected' ? '<injected>' : '<inline>');
    const media: string[] = Array.isArray(rule.media)
      ? rule.media.map((m: any) => String(m?.text || '')).filter(Boolean)
      : [];
    const layers: string[] = Array.isArray(rule.layers)
      ? rule.layers.map((l: any) => String(l?.text || '<anonymous>')).filter(Boolean)
      : [];
    const layerKey = registerLayerKey(layers);

    const allSelectors: any[] = Array.isArray(rule.selectorList?.selectors) ? rule.selectorList.selectors : [];
    const matchingIndices: number[] = Array.isArray(item.matchingSelectors) ? item.matchingSelectors : [];
    const matchedSels: MatchedSelectorInfo[] = [];

    for (const idx of matchingIndices) {
      const selObj = allSelectors[idx];
      const text = String(selObj?.text || '').trim();
      if (!text) continue;
      const cdpSpec = selObj?.specificity;
      const spec: SpecificityTuple =
        cdpSpec && typeof cdpSpec.a === 'number'
          ? [cdpSpec.a, cdpSpec.b ?? 0, cdpSpec.c ?? 0]
          : computeSelectorSpecificity(text);
      matchedSels.push({
        selector: text,
        specificity: spec,
        specificityLabel: formatSpecificity(spec)
      });
    }
    if (matchedSels.length === 0 && rule.selectorList?.text) {
      const text = String(rule.selectorList.text);
      const spec = computeSelectorSpecificity(text);
      matchedSels.push({ selector: text, specificity: spec, specificityLabel: formatSpecificity(spec) });
    }

    const highestSpec = maxSpecificity(matchedSels.map(m => m.specificity));
    const props: any[] = Array.isArray(rule.style?.cssProperties) ? rule.style.cssProperties : [];
    rawRules.push({
      cascadeIndex: rawRules.length,
      origin,
      stylesheetUrl,
      media,
      layers,
      layerKey,
      isInline: false,
      matchingSelectors: matchedSels,
      highestSpecificity: highestSpec,
      rawDeclarations: props.map(p => ({
        name: String(p.name || ''),
        value: String(p.value || ''),
        important: Boolean(p.important),
        ...(p.implicit ? { implicit: true } : {}),
        ...(p.disabled ? { disabled: true } : {}),
        ...(p.parsedOk === false ? { parsedOk: false } : {})
      }))
    });
  }

  if (matched.inlineStyle?.cssProperties?.length) {
    rawRules.push({
      cascadeIndex: rawRules.length,
      origin: 'inline',
      stylesheetUrl: '<element.style>',
      media: [],
      layers: [],
      layerKey: '',
      isInline: true,
      matchingSelectors: [{ selector: 'style=""', specificity: [0, 0, 0], specificityLabel: 'inline' }],
      highestSpecificity: [0, 0, 0],
      rawDeclarations: (matched.inlineStyle.cssProperties as any[]).map(p => ({
        name: String(p.name || ''),
        value: String(p.value || ''),
        important: Boolean(p.important),
        ...(p.implicit ? { implicit: true } : {}),
        ...(p.disabled ? { disabled: true } : {}),
        ...(p.parsedOk === false ? { parsedOk: false } : {})
      }))
    });
  }

  // Evaluate winning declaration for every active property across all rules
  const bestByProp = new Map<string, CandidateDecl>();
  for (const r of rawRules) {
    const selectorText = r.matchingSelectors.map(s => s.selector).join(', ') || '';
    for (let di = 0; di < r.rawDeclarations.length; di++) {
      const d = r.rawDeclarations[di]!;
      const propKey = d.name.trim().toLowerCase();
      if (!propKey || d.disabled || d.parsedOk === false) continue;
      if (filterProp && propKey !== filterProp) continue;

      const cand: CandidateDecl = {
        ruleIndex: r.cascadeIndex,
        declIndex: di,
        originRank: originImportanceRank(r.origin, d.important),
        important: d.important,
        isInline: r.isInline,
        layerKey: r.layerKey,
        specificity: r.highestSpecificity,
        property: d.name.trim(),
        value: d.value,
        origin: r.origin,
        selector: selectorText,
        stylesheetUrl: r.stylesheetUrl
      };

      const prev = bestByProp.get(propKey);
      if (!prev || compareCascadeCandidates(cand, prev, layerOrder) > 0) {
        bestByProp.set(propKey, cand);
      }
    }
  }

  const rules: MatchedRuleCascadeEntry[] = [];
  for (const r of rawRules) {
    const declarations: MatchedDeclarationInfo[] = [];
    for (let di = 0; di < r.rawDeclarations.length; di++) {
      const d = r.rawDeclarations[di]!;
      const propKey = d.name.trim().toLowerCase();
      if (!propKey) continue;
      if (filterProp && propKey !== filterProp) continue;
      const win = bestByProp.get(propKey);
      const wins = Boolean(win && win.ruleIndex === r.cascadeIndex && win.declIndex === di);
      declarations.push({
        name: d.name.trim(),
        value: d.value,
        important: d.important,
        ...(d.implicit ? { implicit: true } : {}),
        ...(d.disabled ? { disabled: true } : {}),
        wins
      });
    }
    if (filterProp && declarations.length === 0) continue;
    rules.push({
      cascadeIndex: r.cascadeIndex,
      origin: r.origin,
      stylesheetUrl: r.stylesheetUrl,
      media: r.media,
      layers: r.layers,
      matchingSelectors: r.matchingSelectors,
      highestSpecificity: r.highestSpecificity,
      declarations
    });
  }

  const winners: Record<string, WinningDeclarationInfo> = {};
  for (const [propKey, cand] of bestByProp) {
    winners[propKey] = {
      property: cand.property,
      value: cand.value,
      important: cand.important,
      origin: cand.origin,
      selector: cand.selector,
      specificity: cand.specificity,
      stylesheetUrl: cand.stylesheetUrl,
      cascadeIndex: cand.ruleIndex
    };
  }

  const computedValue =
    filterProp && options.computedStyles
      ? options.computedStyles.find(s => s.name.toLowerCase() === filterProp)?.value
      : undefined;

  return {
    rules,
    winners,
    ...(filterProp && winners[filterProp] ? { winner: winners[filterProp] } : {}),
    ...(computedValue !== undefined ? { computedValue } : {})
  };
}

export { addSpecificity };

