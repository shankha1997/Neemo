import type {
  LogcatEntry,
  LogcatFilter,
  LogcatPriority,
  MirrorBatteryInfo,
  MirrorDeviceOrientation,
  MirrorDisplayResolution,
  UiBounds,
  UiNode,
  UiSelector,
  UiTreeSnapshot
} from '../../../shared/mirror-types';

export function parseDisplayMetrics(
  wmSizeOut: string,
  wmDensityOut: string,
  dumpsysDisplayOut: string
): { readonly display: MirrorDisplayResolution; readonly orientation: MirrorDeviceOrientation } {
  let widthPx = 1080;
  let heightPx = 2400;

  const overrideSize = /Override size:\s*(\d+)x(\d+)/i.exec(wmSizeOut);
  const physicalSize = /Physical size:\s*(\d+)x(\d+)/i.exec(wmSizeOut);
  const sizeMatch = overrideSize ?? physicalSize;
  if (sizeMatch?.[1] && sizeMatch[2]) {
    widthPx = Number.parseInt(sizeMatch[1], 10);
    heightPx = Number.parseInt(sizeMatch[2], 10);
  }

  let densityDpi = 420;
  const overrideDensity = /Override density:\s*(\d+)/i.exec(wmDensityOut);
  const physicalDensity = /Physical density:\s*(\d+)/i.exec(wmDensityOut);
  const densityMatch = overrideDensity ?? physicalDensity;
  if (densityMatch?.[1]) {
    densityDpi = Number.parseInt(densityMatch[1], 10);
  }

  let refreshRateHz = 60;
  const activeFpsMatch = /renderFrameRate\s+([\d.]+)|fps=([\d.]+)|refreshRate=([\d.]+)/i.exec(dumpsysDisplayOut);
  const fpsStr = activeFpsMatch?.[1] ?? activeFpsMatch?.[2] ?? activeFpsMatch?.[3];
  if (fpsStr) {
    const parsed = Math.round(Number.parseFloat(fpsStr));
    if (parsed >= 30 && parsed <= 240) refreshRateHz = parsed;
  }

  const ratesSet = new Set<number>([refreshRateHz]);
  const modeFpsRegex = /fps=([\d.]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = modeFpsRegex.exec(dumpsysDisplayOut)) !== null) {
    const val = Math.round(Number.parseFloat(m[1] ?? '60'));
    if (val >= 30 && val <= 240) ratesSet.add(val);
  }
  const supportedRefreshRatesHz = [...ratesSet].sort((a, b) => a - b);

  let orientation: MirrorDeviceOrientation = 0;
  const rotMatch = /mCurrentOrientation=(\d)|SurfaceOrientation:\s*(\d)|mRotation=(\d)/i.exec(dumpsysDisplayOut);
  const rotDigit = Number.parseInt(rotMatch?.[1] ?? rotMatch?.[2] ?? rotMatch?.[3] ?? '0', 10);
  if (rotDigit === 1) orientation = 90;
  else if (rotDigit === 2) orientation = 180;
  else if (rotDigit === 3) orientation = 270;

  return {
    display: {
      widthPx,
      heightPx,
      densityDpi,
      refreshRateHz,
      supportedRefreshRatesHz
    },
    orientation
  };
}

export function parseBatteryInfo(dumpsysBatteryOut: string): MirrorBatteryInfo {
  const levelMatch = /level:\s*(\d+)/i.exec(dumpsysBatteryOut);
  const tempMatch = /temperature:\s*(-?\d+)/i.exec(dumpsysBatteryOut);
  const statusMatch = /status:\s*(\d+)/i.exec(dumpsysBatteryOut);
  const usbMatch = /USB powered:\s*(true|false)/i.exec(dumpsysBatteryOut);
  const acMatch = /AC powered:\s*(true|false)/i.exec(dumpsysBatteryOut);
  const wirelessMatch = /Wireless powered:\s*(true|false)/i.exec(dumpsysBatteryOut);

  const levelPercent = levelMatch?.[1] ? Number.parseInt(levelMatch[1], 10) : 100;
  const temperatureCelsius = tempMatch?.[1] ? Number.parseInt(tempMatch[1], 10) / 10 : 30.0;
  const charging =
    statusMatch?.[1] === '2' ||
    usbMatch?.[1] === 'true' ||
    acMatch?.[1] === 'true' ||
    wirelessMatch?.[1] === 'true';

  return { levelPercent, temperatureCelsius, charging };
}

export function parseForegroundApp(dumpsysWindowOut: string): {
  readonly foregroundPackage: string;
  readonly foregroundActivity: string;
} {
  const focusRegex = /(?:mCurrentFocus|mFocusedApp).*?([a-zA-Z0-9_.$]+)\/([a-zA-Z0-9_.$]+)/;
  const match = focusRegex.exec(dumpsysWindowOut);
  if (match?.[1] && match[2]) {
    return {
      foregroundPackage: match[1],
      foregroundActivity: match[2]
    };
  }
  const resumedRegex = /ResumedActivity:.*?([a-zA-Z0-9_.$]+)\/([a-zA-Z0-9_.$]+)/;
  const resumed = resumedRegex.exec(dumpsysWindowOut);
  if (resumed?.[1] && resumed[2]) {
    return {
      foregroundPackage: resumed[1],
      foregroundActivity: resumed[2]
    };
  }
  return { foregroundPackage: 'unknown', foregroundActivity: 'unknown' };
}

// ------------------------------------------------------------------ UI Automator XML parser

interface RawXmlNode {
  readonly attrs: Record<string, string>;
  readonly children: RawXmlNode[];
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrText)) !== null) {
    const key = match[1];
    const value = match[2];
    if (key !== undefined && value !== undefined) {
      attrs[key] = decodeXmlEntities(value);
    }
  }
  return attrs;
}

export function parseBoundsString(raw: string | undefined): UiBounds {
  if (!raw) return [0, 0, 0, 0];
  const m = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(raw);
  if (!m) return [0, 0, 0, 0];
  return [
    Number.parseInt(m[1] ?? '0', 10),
    Number.parseInt(m[2] ?? '0', 10),
    Number.parseInt(m[3] ?? '0', 10),
    Number.parseInt(m[4] ?? '0', 10)
  ];
}

function parseXmlHierarchy(xml: string): RawXmlNode | null {
  const startIdx = xml.indexOf('<hierarchy');
  if (startIdx < 0) return null;
  const content = xml.slice(startIdx);

  const stack: RawXmlNode[] = [];
  let root: RawXmlNode | null = null;
  const tagRegex = /<(\/?)([a-zA-Z0-9_:-]+)([^>]*?)(\/?)>/g;
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(content)) !== null) {
    const isClosing = match[1] === '/';
    const tagName = match[2];
    const attrText = match[3] ?? '';
    const isSelfClosing = match[4] === '/';
    if (!tagName) continue;

    if (isClosing) {
      stack.pop();
      continue;
    }

    if (tagName === 'hierarchy' || tagName === 'node') {
      const node: RawXmlNode = { attrs: parseAttributes(attrText), children: [] };
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(node);
      else root = node;
      if (!isSelfClosing) stack.push(node);
    }
  }
  return root;
}

export function parseUiAutomatorXml(
  deviceId: string,
  xml: string,
  options: { readonly includeNonInteractive?: boolean; readonly maxDepth?: number } = {}
): UiTreeSnapshot {
  const includeNonInteractive = options.includeNonInteractive ?? false;
  const maxDepth = options.maxDepth ?? 32;
  const rawRoot = parseXmlHierarchy(xml);

  let totalRawNodes = 0;
  let elementCounter = 0;
  const flatNodes: UiNode[] = [];

  const transform = (raw: RawXmlNode, depth: number): UiNode | null => {
    totalRawNodes += 1;
    if (depth > maxDepth) return null;

    const prunedChildren: UiNode[] = [];
    for (const child of raw.children) {
      const mapped = transform(child, depth + 1);
      if (mapped) prunedChildren.push(mapped);
    }

    const attrs = raw.attrs;
    const text = (attrs['text'] ?? '').trim();
    const contentDesc = (attrs['content-desc'] ?? '').trim();
    const resourceId = (attrs['resource-id'] ?? '').trim();
    const className = attrs['class'] ?? (depth === 0 ? 'hierarchy' : '');
    const packageName = attrs['package'] ?? '';
    const clickable = attrs['clickable'] === 'true';
    const scrollable = attrs['scrollable'] === 'true';
    const focused = attrs['focused'] === 'true';
    const enabled = attrs['enabled'] !== 'false';
    const checked = attrs['checked'] === 'true';
    const bounds = parseBoundsString(attrs['bounds']);
    const hasArea = bounds[2] > bounds[0] && bounds[3] > bounds[1];

    const isMeaningful =
      depth === 0 ||
      includeNonInteractive ||
      clickable ||
      scrollable ||
      focused ||
      text.length > 0 ||
      contentDesc.length > 0 ||
      resourceId.length > 0;

    if (!isMeaningful || (depth > 0 && !hasArea && prunedChildren.length === 0)) {
      if (prunedChildren.length === 1) return prunedChildren[0] ?? null;
      if (prunedChildren.length > 1) {
        elementCounter += 1;
        const containerNode: UiNode = {
          elementId: `e${elementCounter}`,
          resourceId,
          text,
          contentDesc,
          className,
          packageName,
          clickable,
          scrollable,
          focused,
          enabled,
          checked,
          bounds,
          center: [Math.round((bounds[0] + bounds[2]) / 2), Math.round((bounds[1] + bounds[3]) / 2)],
          children: prunedChildren
        };
        flatNodes.push(containerNode);
        return containerNode;
      }
      return null;
    }

    elementCounter += 1;
    const node: UiNode = {
      elementId: `e${elementCounter}`,
      resourceId,
      text,
      contentDesc,
      className,
      packageName,
      clickable,
      scrollable,
      focused,
      enabled,
      checked,
      bounds,
      center: [Math.round((bounds[0] + bounds[2]) / 2), Math.round((bounds[1] + bounds[3]) / 2)],
      children: prunedChildren
    };

    if (depth > 0) flatNodes.push(node);
    return node;
  };

  const root = rawRoot ? transform(rawRoot, 0) : null;
  const keptCount = flatNodes.length + (root ? 1 : 0);

  return {
    deviceId,
    capturedAtMs: Date.now(),
    root,
    flatNodes,
    totalRawNodes,
    prunedNodes: Math.max(0, totalRawNodes - keptCount)
  };
}

export function findUiNodeBySelector(snapshot: UiTreeSnapshot, selector: UiSelector): UiNode | null {
  const exact = selector.exactMatch ?? false;

  const matchesField = (actual: string, expected: string): boolean => {
    if (!actual) return false;
    if (exact) return actual === expected;
    return actual.toLowerCase().includes(expected.toLowerCase());
  };

  for (const node of snapshot.flatNodes) {
    if (selector.elementId && node.elementId !== selector.elementId) continue;
    if (selector.resourceId && !matchesField(node.resourceId, selector.resourceId)) continue;
    if (selector.text && !matchesField(node.text, selector.text)) continue;
    if (selector.contentDesc && !matchesField(node.contentDesc, selector.contentDesc)) continue;
    return node;
  }
  return null;
}

// ------------------------------------------------------------------ Logcat parser

const THREADTIME_REGEX =
  /^(\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEF])\s+([^:]+?)\s*:\s?(.*)$/;

const PRIORITY_RANK: Record<LogcatPriority, number> = {
  V: 0,
  D: 1,
  I: 2,
  W: 3,
  E: 4,
  F: 5
};

let logCounter = 0;

export function parseLogcatLine(line: string): LogcatEntry | null {
  const trimmed = line.replace(/\r$/, '');
  if (!trimmed || trimmed.startsWith('--------- beginning of')) return null;

  const match = THREADTIME_REGEX.exec(trimmed);
  if (!match) return null;

  const timestamp = match[1] ?? '';
  const pid = Number.parseInt(match[2] ?? '0', 10);
  const tid = Number.parseInt(match[3] ?? '0', 10);
  const priority = (match[4] ?? 'I') as LogcatPriority;
  const tag = (match[5] ?? 'unknown').trim();
  const message = match[6] ?? '';

  logCounter += 1;
  return {
    id: `log-${logCounter}`,
    timestamp,
    pid,
    tid,
    priority,
    tag,
    message
  };
}

export function filterLogEntries(entries: readonly LogcatEntry[], filter: LogcatFilter): readonly LogcatEntry[] {
  const minRank = filter.priority ? PRIORITY_RANK[filter.priority] : 0;
  const tagLower = filter.tag?.trim().toLowerCase();
  const pkgLower = filter.packageName?.trim().toLowerCase();
  let regex: RegExp | null = null;
  if (filter.searchRegex) {
    try {
      regex = new RegExp(filter.searchRegex, 'i');
    } catch {
      regex = null;
    }
  }
  const limit = filter.limit ?? 200;

  const matched = entries.filter(entry => {
    if (PRIORITY_RANK[entry.priority] < minRank) return false;
    if (tagLower && !entry.tag.toLowerCase().includes(tagLower)) return false;
    if (pkgLower) {
      const inPkg = entry.packageName?.toLowerCase().includes(pkgLower);
      const inMsg = entry.message.toLowerCase().includes(pkgLower);
      if (!inPkg && !inMsg) return false;
    }
    if (regex && !regex.test(entry.message) && !regex.test(entry.tag)) return false;
    return true;
  });

  if (matched.length > limit) return matched.slice(matched.length - limit);
  return matched;
}

// ------------------------------------------------------------------ WebView & IME parsers

export interface ParsedWebViewSocket {
  readonly socketName: string;
  readonly pid?: number;
  readonly isListening: boolean;
}

export function parseWebViewUnixSockets(procNetUnixOut: string): readonly ParsedWebViewSocket[] {
  const byName = new Map<string, ParsedWebViewSocket>();

  for (const rawLine of procNetUnixOut.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('Num')) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 8) continue;
    const rawPath = cols[cols.length - 1] ?? '';
    const cleaned = rawPath.replace(/\0+$/, '');
    if (!cleaned.startsWith('@')) continue;
    const socketName = cleaned.slice(1);
    if (!socketName.includes('webview_devtools_remote') && !socketName.includes('_devtools_remote')) continue;

    const flags = cols[3] ?? '';
    const state = cols[5] ?? '';
    const isListening = flags === '00010000' || state === '01';
    const pidMatch = /_(\d+)$/.exec(socketName);
    const pid = pidMatch?.[1] ? Number.parseInt(pidMatch[1], 10) : undefined;

    const existing = byName.get(socketName);
    if (!existing || (!existing.isListening && isListening)) {
      byName.set(socketName, {
        socketName,
        ...(pid !== undefined && Number.isFinite(pid) && pid > 0 ? { pid } : {}),
        isListening
      });
    }
  }

  return [...byName.values()];
}

export function parseProcessList(psOut: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const rawLine of psOut.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^PID\b/i.test(line) || /^USER\b/i.test(line)) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;

    let pid: number | null = null;
    let name = '';
    if (/^\d+$/.test(parts[0]!)) {
      pid = Number.parseInt(parts[0]!, 10);
      name = parts.slice(1).join(' ');
    } else if (/^\d+$/.test(parts[1]!)) {
      pid = Number.parseInt(parts[1]!, 10);
      name = parts[parts.length - 1]!;
    }
    if (!pid || !Number.isFinite(pid)) continue;
    // Strip trailing NULs or brackets/process suffixes handled later
    const cleaned = name.replace(/\0.*$/, '').trim();
    if (cleaned) map.set(pid, cleaned);
  }
  return map;
}

export function extractAndroidPackageFromProcessName(processName: string | undefined): string | null {
  if (!processName) return null;
  const cleaned = processName.replace(/\0.*$/, '').trim();
  if (!cleaned) return null;
  const firstTok = cleaned.split(/\s+/)[0] ?? '';
  const basePkg = firstTok.split(':')[0]?.trim() ?? '';
  if (/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/.test(basePkg)) {
    return basePkg;
  }
  return null;
}

export function isPackageDebuggable(dumpsysPackageOut: string): boolean {
  return /(?:pkg)?flags=\[[^\]]*\bDEBUGGABLE\b/i.test(dumpsysPackageOut);
}

export interface InputMethodState {
  readonly shown: boolean | null;
  readonly inputMethodId?: string;
}

export function parseInputMethodState(dumpsysInputMethodOut: string): InputMethodState {
  const shownMatch = /mInputShown=(true|false)/i.exec(dumpsysInputMethodOut);
  const altMatch = /mIsInputViewShown=(true|false)/i.exec(dumpsysInputMethodOut);
  const raw = shownMatch?.[1] ?? altMatch?.[1];
  const shown = raw ? raw.toLowerCase() === 'true' : null;
  const curIdMatch = /mCurId=([^\s]+)/i.exec(dumpsysInputMethodOut);
  return {
    shown,
    ...(curIdMatch?.[1] ? { inputMethodId: curIdMatch[1] } : {})
  };
}


