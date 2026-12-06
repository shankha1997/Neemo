import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  CursorGlobalInstallResult,
  GlobalAllClientsInstallResult,
  GlobalClientDetectionStatus,
  GlobalClientInstallResult,
  GlobalClientInstallStatus,
  GlobalClientMcpStatus,
  IdeClientConfigSpec,
  SupportedIdeClient
} from '../../../shared/mirror-types';
import {
  getClientInstructionsDisplayPath,
  inspectClientGlobalInstructions,
  installClientGlobalInstructions,
  resolveClaudeConfigDir,
  resolveClientBaseHome,
  resolveClientInstructionsPath,
  type GlobalInstructionsPathOptions
} from './global-instructions';
import { inspectClientToolPermission, installClientToolPermission } from './global-permissions';
import { resolveStableBridgeScriptPath } from './runtime-state';

export const SUPPORTED_IDE_CLIENTS: readonly SupportedIdeClient[] = [
  'antigravity',
  'claude-code',
  'cursor',
  'grok-build',
  'vscode'
];

export type GlobalInstallMode = 'install_if_missing' | 'sync' | 'overwrite';

export interface IdeConfigGeneratorInput {
  readonly serverName?: string;
  readonly httpUrl: string;
  readonly bearerToken?: string;
  readonly bridgeScriptPath: string;
  readonly nodeExecutable?: string;
  readonly platform?: NodeJS.Platform;
  /** When true, omit `--url` and `NEEMO_MCP_TOKEN` so the bridge auto-discovers `mcp-runtime.json`. */
  readonly autoDiscoverStdio?: boolean;
}

export interface GlobalClientConfigOptions extends GlobalInstructionsPathOptions {
  readonly serverName?: string;
  readonly httpUrl?: string;
  readonly bearerToken?: string;
  readonly bridgeScriptPath?: string;
  readonly nodeExecutable?: string;
  readonly transport?: 'http' | 'stdio';
  readonly mode?: GlobalInstallMode;
  /** Override exact MCP config file path (intended for tests). */
  readonly configPath?: string;
  /** Pin `--url` and `NEEMO_MCP_TOKEN` in stdio configs instead of relying on runtime auto-discovery. */
  readonly pinEndpoint?: boolean;
}

export interface GlobalAllClientsInstallOptions extends Omit<GlobalClientConfigOptions, 'configPath' | 'instructionsPath' | 'secondaryInstructionsPath'> {
  readonly onlyDetected?: boolean;
}

export interface GlobalClientInspectOptions extends GlobalInstructionsPathOptions {
  readonly serverName?: string;
  readonly httpUrl?: string;
  readonly bearerToken?: string;
  readonly bridgeScriptPath?: string;
  readonly nodeExecutable?: string;
  readonly configPath?: string;
  readonly expectedTransport?: 'http' | 'stdio';
}

const CLIENT_DISPLAY_NAMES: Record<SupportedIdeClient, string> = {
  antigravity: 'Google Antigravity',
  'claude-code': 'Claude Code',
  cursor: 'Cursor',
  'grok-build': 'Grok Build',
  vscode: 'VS Code (Copilot Agent Mode)'
};

const CLIENT_SHORT_NAMES: Record<SupportedIdeClient, string> = {
  antigravity: 'Google Antigravity',
  'claude-code': 'Claude Code',
  cursor: 'Cursor',
  'grok-build': 'Grok Build',
  vscode: 'VS Code'
};

export function getIdeClientDisplayName(clientId: SupportedIdeClient): string {
  return CLIENT_DISPLAY_NAMES[clientId];
}

function getPathApi(platform: NodeJS.Platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizePathForCompare(target: string, platform: NodeJS.Platform): string {
  const normalized = target.replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function buildClientStdioEntry(
  clientId: SupportedIdeClient,
  options: {
    readonly bridgeScriptPath: string;
    readonly nodeExecutable?: string;
    readonly httpUrl?: string;
    readonly bearerToken?: string;
    readonly autoDiscoverStdio: boolean;
  }
): Record<string, unknown> {
  const nodeBin = options.nodeExecutable ?? 'node';
  const clientLabel = CLIENT_SHORT_NAMES[clientId];
  const args = [options.bridgeScriptPath, '--client', clientLabel];

  if (!options.autoDiscoverStdio && options.httpUrl) {
    args.push('--url', options.httpUrl);
  }

  return {
    command: nodeBin,
    args,
    ...(!options.autoDiscoverStdio && options.bearerToken
      ? { env: { NEEMO_MCP_TOKEN: options.bearerToken } }
      : {})
  };
}

function buildClientHttpEntry(
  clientId: SupportedIdeClient,
  options: {
    readonly httpUrl: string;
    readonly bearerToken?: string;
  }
): Record<string, unknown> {
  const headers = options.bearerToken ? { Authorization: `Bearer ${options.bearerToken}` } : undefined;
  return {
    ...(clientId === 'claude-code' ? { type: 'http' } : {}),
    url: options.httpUrl,
    ...(headers ? { headers } : {})
  };
}

// ------------------------------------------------------------------ TOML helpers (Grok Build)

function tomlBasicString(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
  return `"${escaped}"`;
}

function formatTomlStringMap(map: Record<string, string>): string {
  const entries = Object.entries(map).map(([k, v]) => {
    const safeKey = /^[A-Za-z0-9_-]+$/.test(k) ? k : tomlBasicString(k);
    return `${safeKey} = ${tomlBasicString(v)}`;
  });
  return `{ ${entries.join(', ')} }`;
}

/** Formats `[mcp_servers.<name>]` TOML snippet for Grok Build (`~/.grok/config.toml`). */
export function formatGrokTomlServerSection(
  serverName: string,
  entry: {
    readonly command?: string;
    readonly args?: readonly string[];
    readonly env?: Record<string, string>;
    readonly url?: string;
    readonly headers?: Record<string, string>;
  }
): string {
  const safeName = /^[A-Za-z0-9_-]+$/.test(serverName) ? serverName : tomlBasicString(serverName);
  const lines: string[] = [`[mcp_servers.${safeName}]`];

  if (typeof entry.command === 'string') {
    lines.push(`command = ${tomlBasicString(entry.command)}`);
    const args = Array.isArray(entry.args) ? entry.args : [];
    lines.push(`args = [${args.map(a => tomlBasicString(a)).join(', ')}]`);
    if (entry.env && Object.keys(entry.env).length > 0) {
      lines.push(`env = ${formatTomlStringMap(entry.env)}`);
    }
  } else if (typeof entry.url === 'string') {
    lines.push(`url = ${tomlBasicString(entry.url)}`);
    if (entry.headers && Object.keys(entry.headers).length > 0) {
      lines.push(`headers = ${formatTomlStringMap(entry.headers)}`);
    }
  }

  return lines.join('\n');
}

function stripTomlLineComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function parseTomlHeaderName(line: string): { readonly kind: 'table' | 'array'; readonly name: string } | null {
  const noComment = stripTomlLineComment(line).trim();
  if (!noComment.startsWith('[')) return null;

  const isArray = noComment.startsWith('[[') && noComment.endsWith(']]');
  const isTable = !isArray && noComment.endsWith(']');
  if (!isArray && !isTable) return null;

  const inner = (isArray ? noComment.slice(2, -2) : noComment.slice(1, -1)).trim();
  if (!inner) return null;

  const parts: string[] = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /\s/.test(inner[i]!)) i++;
    if (i >= inner.length) break;

    let seg = '';
    const ch = inner[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < inner.length && inner[i] !== quote) {
        if (quote === '"' && inner[i] === '\\' && i + 1 < inner.length) {
          i++;
        }
        seg += inner[i];
        i++;
      }
      if (i >= inner.length) return null;
      i++;
    } else {
      while (i < inner.length && inner[i] !== '.' && !/\s/.test(inner[i]!)) {
        seg += inner[i];
        i++;
      }
    }
    if (!seg) return null;
    parts.push(seg);

    while (i < inner.length && /\s/.test(inner[i]!)) i++;
    if (i < inner.length) {
      if (inner[i] !== '.') return null;
      i++;
    }
  }

  return parts.length > 0 ? { kind: isArray ? 'array' : 'table', name: parts.join('.') } : null;
}

interface TomlSectionSpan {
  readonly startLine: number;
  readonly endLine: number;
  readonly tableName: string;
}

interface TomlScanResult {
  readonly ok: boolean;
  readonly lines: string[];
  readonly sections: TomlSectionSpan[];
  readonly error?: string;
}

function scanTomlSections(raw: string): TomlScanResult {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
  const rawHeaders: Array<{ readonly lineIndex: number; readonly name: string }> = [];

  let multilineDelimiter: '"""' | "'''" | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let pos = 0;

    if (multilineDelimiter) {
      const closeIdx = line.indexOf(multilineDelimiter, pos);
      if (closeIdx < 0) continue;
      pos = closeIdx + 3;
      multilineDelimiter = null;
    }

    const trimmed = line.slice(pos).trim();
    if (pos === 0 && trimmed.startsWith('[')) {
      const parsed = parseTomlHeaderName(trimmed);
      if (!parsed) {
        return { ok: false, lines, sections: [], error: `Invalid TOML table header at line ${i + 1}: ${trimmed}` };
      }
      rawHeaders.push({ lineIndex: i, name: parsed.name });
      continue;
    }

    // Track multiline string openings/closings on key-value lines.
    let inDouble = false;
    let inSingle = false;
    let escaped = false;
    for (let j = pos; j < line.length; j++) {
      if (multilineDelimiter) {
        if (line.startsWith(multilineDelimiter, j)) {
          multilineDelimiter = null;
          j += 2;
        }
        continue;
      }
      const ch = line[j]!;
      if (inDouble) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inDouble = false;
        continue;
      }
      if (inSingle) {
        if (ch === "'") inSingle = false;
        continue;
      }
      if (line.startsWith('"""', j)) {
        multilineDelimiter = '"""';
        j += 2;
      } else if (line.startsWith("'''", j)) {
        multilineDelimiter = "'''";
        j += 2;
      } else if (ch === '"') {
        inDouble = true;
      } else if (ch === "'") {
        inSingle = true;
      } else if (ch === '#') {
        break;
      }
    }
  }

  if (multilineDelimiter) {
    return { ok: false, lines, sections: [], error: `Unterminated multiline TOML string (${multilineDelimiter}).` };
  }

  const sections: TomlSectionSpan[] = [];
  for (let idx = 0; idx < rawHeaders.length; idx++) {
    const current = rawHeaders[idx]!;
    const nextHeaderLine = idx + 1 < rawHeaders.length ? rawHeaders[idx + 1]!.lineIndex : lines.length;
    let endLine = nextHeaderLine;

    // Preserve comments/blank lines that immediately precede the following section header.
    if (idx + 1 < rawHeaders.length) {
      while (endLine > current.lineIndex + 1) {
        const prev = lines[endLine - 1]!.trim();
        if (prev === '' || prev.startsWith('#')) {
          endLine--;
        } else {
          break;
        }
      }
    } else {
      while (endLine > current.lineIndex + 1 && lines[endLine - 1]!.trim() === '') {
        endLine--;
      }
    }

    sections.push({
      startLine: current.lineIndex,
      endLine,
      tableName: current.name
    });
  }

  return { ok: true, lines, sections };
}

function unescapeTomlBasicString(inner: string): string {
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = inner[i + 1];
    if (next === undefined) break;
    i++;
    switch (next) {
      case '\\':
        out += '\\';
        break;
      case '"':
        out += '"';
        break;
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case 'b':
        out += '\b';
        break;
      case 'f':
        out += '\f';
        break;
      default:
        out += next;
        break;
    }
  }
  return out;
}

function parseTomlValue(rawValue: string): unknown {
  const val = rawValue.trim();
  if (!val) return undefined;

  if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
    return unescapeTomlBasicString(val.slice(1, -1));
  }
  if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
    return val.slice(1, -1);
  }
  if (val === 'true') return true;
  if (val === 'false') return false;

  if (val.startsWith('[') && val.endsWith(']')) {
    const items: unknown[] = [];
    const inner = val.slice(1, -1);
    let i = 0;
    while (i < inner.length) {
      while (i < inner.length && /[\s,]/.test(inner[i]!)) i++;
      if (i >= inner.length) break;
      const ch = inner[i]!;
      if (ch === '"' || ch === "'") {
        const quote = ch;
        const start = i;
        i++;
        while (i < inner.length && inner[i] !== quote) {
          if (quote === '"' && inner[i] === '\\') i++;
          i++;
        }
        if (i >= inner.length) return undefined;
        i++;
        items.push(parseTomlValue(inner.slice(start, i)));
      } else {
        const start = i;
        while (i < inner.length && inner[i] !== ',') i++;
        items.push(parseTomlValue(inner.slice(start, i)));
      }
    }
    return items;
  }

  if (val.startsWith('{') && val.endsWith('}')) {
    const obj: Record<string, unknown> = {};
    const inner = val.slice(1, -1);
    let i = 0;
    while (i < inner.length) {
      while (i < inner.length && /[\s,]/.test(inner[i]!)) i++;
      if (i >= inner.length) break;
      let key = '';
      if (inner[i] === '"' || inner[i] === "'") {
        const q = inner[i]!;
        i++;
        const start = i;
        while (i < inner.length && inner[i] !== q) {
          if (q === '"' && inner[i] === '\\') i++;
          i++;
        }
        key = q === '"' ? unescapeTomlBasicString(inner.slice(start, i)) : inner.slice(start, i);
        i++;
      } else {
        const start = i;
        while (i < inner.length && inner[i] !== '=' && !/\s/.test(inner[i]!)) i++;
        key = inner.slice(start, i);
      }
      while (i < inner.length && /\s/.test(inner[i]!)) i++;
      if (inner[i] !== '=') return undefined;
      i++;
      while (i < inner.length && /\s/.test(inner[i]!)) i++;
      const valStart = i;
      if (inner[i] === '"' || inner[i] === "'") {
        const q = inner[i]!;
        i++;
        while (i < inner.length && inner[i] !== q) {
          if (q === '"' && inner[i] === '\\') i++;
          i++;
        }
        if (i >= inner.length) return undefined;
        i++;
      } else {
        while (i < inner.length && inner[i] !== ',') i++;
      }
      obj[key] = parseTomlValue(inner.slice(valStart, i));
    }
    return obj;
  }

  return val;
}

function parseTomlServerSection(raw: string, serverName: string): {
  readonly ok: boolean;
  readonly found: boolean;
  readonly entry?: Record<string, unknown>;
  readonly hasSubTables?: boolean;
  readonly error?: string;
} {
  const scanned = scanTomlSections(raw);
  if (!scanned.ok) {
    return { ok: false, found: false, error: scanned.error };
  }

  const rootTable = `mcp_servers.${serverName}`;
  const matching = scanned.sections.filter(
    s => s.tableName === rootTable || s.tableName.startsWith(`${rootTable}.`)
  );
  if (matching.length === 0) {
    return { ok: true, found: false };
  }

  const entry: Record<string, unknown> = {};
  let hasSubTables = false;

  for (const sec of matching) {
    const subKey = sec.tableName === rootTable ? null : sec.tableName.slice(rootTable.length + 1);
    if (subKey) hasSubTables = true;

    const targetObj: Record<string, unknown> = subKey
      ? (isPlainObject(entry[subKey]) ? (entry[subKey] as Record<string, unknown>) : (entry[subKey] = {}))
      : entry;

    let i = sec.startLine + 1;
    while (i < sec.endLine) {
      const clean = stripTomlLineComment(scanned.lines[i]!).trim();
      i++;
      if (!clean) continue;

      const eqIdx = clean.indexOf('=');
      if (eqIdx <= 0) continue;

      let keyPart = clean.slice(0, eqIdx).trim();
      if ((keyPart.startsWith('"') && keyPart.endsWith('"')) || (keyPart.startsWith("'") && keyPart.endsWith("'"))) {
        keyPart = keyPart.slice(1, -1);
      }

      let rhs = clean.slice(eqIdx + 1).trim();
      if (rhs.startsWith('[') && !rhs.endsWith(']')) {
        while (i < sec.endLine && !rhs.endsWith(']')) {
          const nextClean = stripTomlLineComment(scanned.lines[i]!).trim();
          i++;
          if (nextClean) rhs += ` ${nextClean}`;
        }
      }

      const parsedVal = parseTomlValue(rhs);
      if (parsedVal !== undefined) {
        targetObj[keyPart] = parsedVal;
      }
    }
  }

  return { ok: true, found: true, entry, hasSubTables };
}

/**
 * Inserts or updates `[mcp_servers.<serverName>]` in a TOML config string while
 * preserving comments, key ordering, `[permission]`, and all other `[mcp_servers.*]` tables.
 */
export function upsertGrokTomlServerSection(
  existingRaw: string,
  serverName: string,
  sectionText: string
): { readonly ok: boolean; readonly content: string; readonly error?: string } {
  const eol = existingRaw.includes('\r\n') ? '\r\n' : '\n';
  const normalizedSectionLines = sectionText.split(/\r?\n/);

  if (!existingRaw.trim()) {
    return {
      ok: true,
      content: `${normalizedSectionLines.join(eol)}${eol}`
    };
  }

  const scanned = scanTomlSections(existingRaw);
  if (!scanned.ok) {
    return { ok: false, content: existingRaw, error: scanned.error };
  }

  const rootTable = `mcp_servers.${serverName}`;
  const matching = scanned.sections.filter(
    s => s.tableName === rootTable || s.tableName.startsWith(`${rootTable}.`)
  );

  if (matching.length === 0) {
    const trimmedLines = [...scanned.lines];
    while (trimmedLines.length > 0 && trimmedLines[trimmedLines.length - 1]!.trim() === '') {
      trimmedLines.pop();
    }
    const nextLines =
      trimmedLines.length > 0
        ? [...trimmedLines, '', ...normalizedSectionLines]
        : [...normalizedSectionLines];
    return {
      ok: true,
      content: `${nextLines.join(eol)}${eol}`
    };
  }

  // Replace the primary span with the new section and remove any extra sub-table spans.
  const outLines: string[] = [];
  let inserted = false;
  let cursor = 0;

  for (const span of matching) {
    while (cursor < span.startLine) {
      outLines.push(scanned.lines[cursor]!);
      cursor++;
    }
    if (!inserted) {
      outLines.push(...normalizedSectionLines);
      inserted = true;
    } else {
      // Drop duplicate/sub-table blank gap if we just skipped a sub-table.
      while (outLines.length > 0 && outLines[outLines.length - 1]!.trim() === '') {
        outLines.pop();
      }
    }
    cursor = span.endLine;
  }

  while (cursor < scanned.lines.length) {
    outLines.push(scanned.lines[cursor]!);
    cursor++;
  }

  while (outLines.length > 0 && outLines[outLines.length - 1]!.trim() === '') {
    outLines.pop();
  }

  return {
    ok: true,
    content: `${outLines.join(eol)}${eol}`
  };
}

// ------------------------------------------------------------------ Path resolution & detection

/** Resolves Cursor's user-global `mcp.json` path (never a project/workspace file). */
export function resolveCursorGlobalMcpPath(options?: {
  readonly platform?: NodeJS.Platform;
  readonly userProfile?: string;
  readonly homeDir?: string;
  readonly env?: Record<string, string | undefined>;
}): string {
  const platform = options?.platform ?? process.platform;
  const p = getPathApi(platform);
  const base = resolveClientBaseHome(options);
  return p.join(base, '.cursor', 'mcp.json');
}

/** Resolves the user-global MCP config file path for any supported AI client. */
export function resolveClientGlobalMcpPath(
  clientId: SupportedIdeClient,
  options?: GlobalClientConfigOptions
): string {
  if (options?.configPath) {
    return options.configPath;
  }

  const platform = options?.platform ?? process.platform;
  const p = getPathApi(platform);
  const home = resolveClientBaseHome(options);

  switch (clientId) {
    case 'antigravity':
      return p.join(home, '.gemini', 'config', 'mcp_config.json');
    case 'claude-code': {
      const explicitEnvDir = options?.env?.['CLAUDE_CONFIG_DIR']?.trim();
      const procEnvDir =
        !options?.homeDir && !options?.userProfile && options?.env === undefined
          ? process.env['CLAUDE_CONFIG_DIR']?.trim()
          : undefined;
      const claudeEnvDir = explicitEnvDir || procEnvDir;
      if (claudeEnvDir) {
        return p.join(claudeEnvDir, '.claude.json');
      }
      return p.join(home, '.claude.json');
    }
    case 'cursor':
      return resolveCursorGlobalMcpPath(options);
    case 'grok-build':
      return p.join(home, '.grok', 'config.toml');
    case 'vscode':
      return p.join(home, '.copilot', 'mcp-config.json');
  }
}

function findBinaryOnPath(
  names: readonly string[],
  pathEnv: string | undefined,
  platform: NodeJS.Platform
): boolean {
  if (!pathEnv) return false;
  const p = getPathApi(platform);
  const dirs = pathEnv.split(platform === 'win32' ? ';' : ':').filter(Boolean);
  const exts = platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];

  for (const dir of dirs) {
    for (const name of names) {
      for (const ext of exts) {
        const full = p.join(dir, `${name}${ext}`);
        try {
          if (fs.existsSync(full)) return true;
        } catch {
          // ignore inaccessible PATH entry
        }
      }
    }
  }
  return false;
}

function detectIdeClient(
  clientId: SupportedIdeClient,
  options?: GlobalClientInspectOptions
): boolean {
  const platform = options?.platform ?? process.platform;
  const p = getPathApi(platform);
  const home = resolveClientBaseHome(options);
  const isolatedTestMode = Boolean(options?.homeDir || options?.userProfile || options?.env !== undefined);
  const env = options?.env ?? (isolatedTestMode ? {} : process.env);

  const localAppData =
    env['LOCALAPPDATA']?.trim() ||
    (platform === 'win32' ? p.join(home, 'AppData', 'Local') : undefined);
  const appData =
    env['APPDATA']?.trim() ||
    (platform === 'win32' ? p.join(home, 'AppData', 'Roaming') : undefined);
  const pathEnv = env['PATH'];

  const probePaths: string[] = [];
  let binaryNames: readonly string[] = [];

  switch (clientId) {
    case 'antigravity':
      probePaths.push(p.join(home, '.gemini'), p.join(home, '.antigravity'));
      if (platform === 'win32' && localAppData) {
        probePaths.push(p.join(localAppData, 'Programs', 'Antigravity'));
      } else if (platform === 'darwin') {
        probePaths.push(p.join(home, 'Library', 'Application Support', 'Antigravity'));
      }
      binaryNames = ['antigravity'];
      break;
    case 'claude-code':
      probePaths.push(resolveClaudeConfigDir(options), p.join(home, '.claude.json'));
      if (platform === 'win32' && appData) {
        probePaths.push(p.join(appData, 'npm', 'claude.cmd'));
      } else {
        probePaths.push(p.join(home, '.local', 'bin', 'claude'));
      }
      binaryNames = ['claude'];
      break;
    case 'cursor':
      probePaths.push(p.join(home, '.cursor'));
      if (platform === 'win32') {
        if (localAppData) probePaths.push(p.join(localAppData, 'Programs', 'cursor'));
        if (appData) probePaths.push(p.join(appData, 'Cursor'));
      } else if (platform === 'darwin') {
        probePaths.push(p.join(home, 'Library', 'Application Support', 'Cursor'));
      } else {
        probePaths.push(p.join(home, '.config', 'Cursor'));
      }
      binaryNames = ['cursor'];
      break;
    case 'grok-build':
      probePaths.push(p.join(home, '.grok'));
      if (platform === 'win32' && appData) {
        probePaths.push(p.join(appData, 'npm', 'grok.cmd'));
      } else {
        probePaths.push(p.join(home, '.local', 'bin', 'grok'));
      }
      binaryNames = ['grok'];
      break;
    case 'vscode':
      probePaths.push(p.join(home, '.copilot'), p.join(home, '.vscode'));
      if (platform === 'win32') {
        if (localAppData) probePaths.push(p.join(localAppData, 'Programs', 'Microsoft VS Code'));
        if (appData) probePaths.push(p.join(appData, 'Code'));
      } else if (platform === 'darwin') {
        probePaths.push(p.join(home, 'Library', 'Application Support', 'Code'));
      } else {
        probePaths.push(p.join(home, '.config', 'Code'));
      }
      binaryNames = ['code'];
      break;
  }

  for (const candidate of probePaths) {
    try {
      if (fs.existsSync(candidate)) return true;
    } catch {
      // ignore
    }
  }

  if (options?.configPath && fs.existsSync(options.configPath)) {
    return true;
  }

  return findBinaryOnPath(binaryNames, pathEnv, platform);
}

// ------------------------------------------------------------------ Entry inspection & comparison

function stringRecordEqual(a: unknown, b: unknown): boolean {
  const objA = isPlainObject(a) ? a : {};
  const objB = isPlainObject(b) ? b : {};
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(k => objA[k] === objB[k]);
}

function areEntriesEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  platform: NodeJS.Platform
): boolean {
  if (typeof a['command'] === 'string' || typeof b['command'] === 'string') {
    if (a['command'] !== b['command']) return false;
    const argsA = Array.isArray(a['args']) ? a['args'].map(String) : [];
    const argsB = Array.isArray(b['args']) ? b['args'].map(String) : [];
    if (argsA.length !== argsB.length) return false;
    for (let i = 0; i < argsA.length; i++) {
      if (i === 0) {
        if (normalizePathForCompare(argsA[i]!, platform) !== normalizePathForCompare(argsB[i]!, platform)) {
          return false;
        }
      } else if (argsA[i] !== argsB[i]) {
        return false;
      }
    }
    return stringRecordEqual(a['env'], b['env']);
  }

  if (a['type'] !== b['type']) return false;
  if (a['url'] !== b['url']) return false;
  return stringRecordEqual(a['headers'], b['headers']);
}

function inspectEntryStatus(
  clientId: SupportedIdeClient,
  entry: unknown,
  options: {
    readonly platform: NodeJS.Platform;
    readonly httpUrl: string;
    readonly bearerToken?: string;
    readonly bridgeScriptPath: string;
    readonly nodeExecutable: string;
    readonly expectedTransport?: 'http' | 'stdio';
  }
): { readonly status: 'configured' | 'stale'; readonly details?: string } {
  if (!isPlainObject(entry)) {
    return { status: 'stale', details: 'Existing neemo MCP entry is not an object.' };
  }

  const isStdio = typeof entry['command'] === 'string';
  const isHttp = typeof entry['url'] === 'string';

  if (!isStdio && !isHttp) {
    return { status: 'stale', details: 'Existing neemo entry has neither command nor url.' };
  }

  if (options.expectedTransport === 'stdio' && !isStdio) {
    return { status: 'stale', details: 'Configured for HTTP instead of auto-launch stdio bridge.' };
  }
  if (options.expectedTransport === 'http' && !isHttp) {
    return { status: 'stale', details: 'Configured for stdio instead of Streamable HTTP.' };
  }

  if (isStdio) {
    if (entry['command'] !== options.nodeExecutable) {
      return { status: 'stale', details: `Command "${String(entry['command'])}" differs from "${options.nodeExecutable}".` };
    }
    const args = Array.isArray(entry['args']) ? entry['args'].map(String) : [];
    if (args.length === 0) {
      return { status: 'stale', details: 'Stdio entry has no bridge script path in args.' };
    }
    const actualBridge = normalizePathForCompare(args[0]!, options.platform);
    const expectedBridge = normalizePathForCompare(options.bridgeScriptPath, options.platform);
    if (actualBridge !== expectedBridge) {
      return {
        status: 'stale',
        details: `Bridge script points to "${args[0]}" instead of "${options.bridgeScriptPath}".`
      };
    }

    const clientIdx = args.indexOf('--client');
    if (clientIdx < 0 || !args[clientIdx + 1]) {
      return { status: 'stale', details: 'Stdio entry is missing --client metadata flag.' };
    }

    const urlIdx = args.indexOf('--url');
    if (urlIdx >= 0) {
      const pinnedUrl = args[urlIdx + 1];
      if (!pinnedUrl || pinnedUrl !== options.httpUrl) {
        return { status: 'stale', details: `Pinned --url "${pinnedUrl ?? ''}" does not match ${options.httpUrl}.` };
      }
    }

    const envObj = isPlainObject(entry['env']) ? entry['env'] : undefined;
    const pinnedToken = typeof envObj?.['NEEMO_MCP_TOKEN'] === 'string' ? envObj['NEEMO_MCP_TOKEN'] : undefined;
    if (pinnedToken !== undefined && pinnedToken !== (options.bearerToken ?? '')) {
      return { status: 'stale', details: 'Pinned NEEMO_MCP_TOKEN does not match current token.' };
    }
    if (urlIdx >= 0 && options.bearerToken && pinnedToken !== options.bearerToken) {
      return { status: 'stale', details: 'Pinned stdio URL is missing current bearer token.' };
    }

    return { status: 'configured' };
  }

  // HTTP entry inspection
  if (clientId === 'claude-code' && entry['type'] !== 'http') {
    return { status: 'stale', details: 'Claude Code HTTP MCP entry is missing type: "http".' };
  }
  if (entry['url'] !== options.httpUrl) {
    return { status: 'stale', details: `HTTP url "${String(entry['url'])}" does not match ${options.httpUrl}.` };
  }
  const expectedAuth = options.bearerToken ? `Bearer ${options.bearerToken}` : undefined;
  const headers = isPlainObject(entry['headers']) ? entry['headers'] : undefined;
  const actualAuth =
    typeof headers?.['Authorization'] === 'string'
      ? headers['Authorization']
      : typeof headers?.['authorization'] === 'string'
        ? headers['authorization']
        : undefined;
  if (actualAuth !== expectedAuth) {
    return { status: 'stale', details: 'HTTP Authorization header does not match current bearer token.' };
  }

  return { status: 'configured' };
}

function readJsonMcpServerConfig(
  targetPath: string,
  serverName: string
): {
  readonly ok: boolean;
  readonly root: Record<string, unknown>;
  readonly servers: Record<string, unknown>;
  readonly found: boolean;
  readonly entry?: unknown;
  readonly error?: string;
} {
  let root: Record<string, unknown> = {};
  if (fs.existsSync(targetPath)) {
    try {
      const raw = fs.readFileSync(targetPath, 'utf8').replace(/^\uFEFF/, '').trim();
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (!isPlainObject(parsed)) {
          return {
            ok: false,
            root: {},
            servers: {},
            found: false,
            error: `Existing MCP config at ${targetPath} is not a JSON object; left unchanged.`
          };
        }
        root = { ...parsed };
      }
    } catch (err) {
      return {
        ok: false,
        root: {},
        servers: {},
        found: false,
        error: `Could not parse existing MCP config (${err instanceof Error ? err.message : String(err)}); left unchanged.`
      };
    }
  }

  let servers: Record<string, unknown> = {};
  if (root['mcpServers'] !== undefined) {
    if (!isPlainObject(root['mcpServers'])) {
      return {
        ok: false,
        root,
        servers: {},
        found: false,
        error: `Existing MCP config at ${targetPath} has a non-object "mcpServers" field; left unchanged.`
      };
    }
    servers = { ...root['mcpServers'] };
  }

  const found = Object.prototype.hasOwnProperty.call(servers, serverName);
  return {
    ok: true,
    root,
    servers,
    found,
    ...(found ? { entry: servers[serverName] } : {})
  };
}

function inspectSingleClientMcp(
  clientId: SupportedIdeClient,
  options?: GlobalClientInspectOptions
): { readonly path: string; readonly status: GlobalClientMcpStatus; readonly details?: string } {
  const platform = options?.platform ?? process.platform;
  const serverName = options?.serverName ?? 'neemo';
  const httpUrl = options?.httpUrl ?? 'http://127.0.0.1:3848/mcp';
  const nodeExecutable = options?.nodeExecutable ?? 'node';
  const bridgeScriptPath =
    options?.bridgeScriptPath ??
    resolveStableBridgeScriptPath({
      ...options,
      homeDir: options?.homeDir ?? options?.userProfile
    });
  const mcpConfigPath = resolveClientGlobalMcpPath(clientId, options);

  if (!fs.existsSync(mcpConfigPath)) {
    return { path: mcpConfigPath, status: 'missing' };
  }

  if (clientId === 'grok-build') {
    try {
      const raw = fs.readFileSync(mcpConfigPath, 'utf8');
      const parsed = parseTomlServerSection(raw, serverName);
      if (!parsed.ok) {
        return { path: mcpConfigPath, status: 'error', details: parsed.error };
      }
      if (!parsed.found) {
        return { path: mcpConfigPath, status: 'missing' };
      }
      if (parsed.hasSubTables) {
        return {
          path: mcpConfigPath,
          status: 'stale',
          details: 'Legacy sub-tables detected under [mcp_servers.neemo].'
        };
      }
      const checked = inspectEntryStatus(clientId, parsed.entry, {
        platform,
        httpUrl,
        bearerToken: options?.bearerToken,
        bridgeScriptPath,
        nodeExecutable,
        expectedTransport: options?.expectedTransport
      });
      return {
        path: mcpConfigPath,
        status: checked.status,
        ...(checked.details ? { details: checked.details } : {})
      };
    } catch (err) {
      return {
        path: mcpConfigPath,
        status: 'error',
        details: err instanceof Error ? err.message : String(err)
      };
    }
  }

  const parsedJson = readJsonMcpServerConfig(mcpConfigPath, serverName);
  if (!parsedJson.ok) {
    return {
      path: mcpConfigPath,
      status: 'error',
      ...(parsedJson.error ? { details: parsedJson.error } : {})
    };
  }
  if (!parsedJson.found) {
    return { path: mcpConfigPath, status: 'missing' };
  }

  const checked = inspectEntryStatus(clientId, parsedJson.entry, {
    platform,
    httpUrl,
    bearerToken: options?.bearerToken,
    bridgeScriptPath,
    nodeExecutable,
    expectedTransport: options?.expectedTransport
  });
  return {
    path: mcpConfigPath,
    status: checked.status,
    ...(checked.details ? { details: checked.details } : {})
  };
}

function upsertClientMcpEntry(
  clientId: SupportedIdeClient,
  options: {
    readonly targetPath: string;
    readonly serverName: string;
    readonly desiredEntry: Record<string, unknown>;
    readonly mode: GlobalInstallMode;
    readonly platform: NodeJS.Platform;
    readonly httpUrl: string;
    readonly bearerToken?: string;
    readonly bridgeScriptPath: string;
    readonly nodeExecutable: string;
  }
): {
  readonly success: boolean;
  readonly status: GlobalClientInstallStatus;
  readonly mcpStatus: GlobalClientMcpStatus;
  readonly changed: boolean;
  readonly message?: string;
  readonly error?: string;
} {
  const { targetPath, serverName, desiredEntry, mode, platform } = options;

  if (clientId === 'grok-build') {
    let existingRaw = '';
    if (fs.existsSync(targetPath)) {
      try {
        existingRaw = fs.readFileSync(targetPath, 'utf8');
      } catch (err) {
        return {
          success: false,
          status: 'error',
          mcpStatus: 'error',
          changed: false,
          error: `Could not read ${targetPath}: ${err instanceof Error ? err.message : String(err)}`
        };
      }
    }

    const parsed = existingRaw ? parseTomlServerSection(existingRaw, serverName) : { ok: true, found: false };
    if (!parsed.ok) {
      return {
        success: false,
        status: 'error',
        mcpStatus: 'error',
        changed: false,
        error: `Could not parse ${targetPath} (${parsed.error}); left unchanged.`
      };
    }

    if (parsed.found) {
      if (mode === 'install_if_missing') {
        const checked = inspectEntryStatus(clientId, parsed.entry, options);
        return {
          success: true,
          status: 'already_present',
          mcpStatus: checked.status,
          changed: false,
          message: `"${serverName}" is already configured in ${targetPath} — left unchanged.`
        };
      }

      if (
        mode === 'sync' &&
        !parsed.hasSubTables &&
        isPlainObject(parsed.entry) &&
        areEntriesEqual(parsed.entry, desiredEntry, platform)
      ) {
        return {
          success: true,
          status: 'already_present',
          mcpStatus: 'configured',
          changed: false,
          message: `"${serverName}" is already up to date in ${targetPath}.`
        };
      }
    }

    const sectionText = formatGrokTomlServerSection(
      serverName,
      desiredEntry as {
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        url?: string;
        headers?: Record<string, string>;
      }
    );
    const updated = upsertGrokTomlServerSection(existingRaw, serverName, sectionText);
    if (!updated.ok) {
      return {
        success: false,
        status: 'error',
        mcpStatus: 'error',
        changed: false,
        error: updated.error ?? `Failed to update TOML at ${targetPath}`
      };
    }

    if (existingRaw === updated.content) {
      return {
        success: true,
        status: 'already_present',
        mcpStatus: 'configured',
        changed: false,
        message: `"${serverName}" is already up to date in ${targetPath}.`
      };
    }

    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, updated.content, 'utf8');
      const actionStatus: GlobalClientInstallStatus = parsed.found ? 'updated' : 'installed';
      return {
        success: true,
        status: actionStatus,
        mcpStatus: 'configured',
        changed: true,
        message: `${actionStatus === 'updated' ? 'Updated' : 'Added'} "${serverName}" in ${targetPath}.`
      };
    } catch (err) {
      return {
        success: false,
        status: 'error',
        mcpStatus: parsed.found ? 'stale' : 'missing',
        changed: false,
        error: `Failed to write ${targetPath}: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  // JSON-based client configs
  const parsedJson = readJsonMcpServerConfig(targetPath, serverName);
  if (!parsedJson.ok) {
    return {
      success: false,
      status: 'error',
      mcpStatus: 'error',
      changed: false,
      error: parsedJson.error
    };
  }

  if (parsedJson.found) {
    if (mode === 'install_if_missing') {
      const checked = inspectEntryStatus(clientId, parsedJson.entry, options);
      return {
        success: true,
        status: 'already_present',
        mcpStatus: checked.status,
        changed: false,
        message: `"${serverName}" is already configured in ${targetPath} — left unchanged.`
      };
    }

    if (
      mode === 'sync' &&
      isPlainObject(parsedJson.entry) &&
      areEntriesEqual(parsedJson.entry, desiredEntry, platform)
    ) {
      return {
        success: true,
        status: 'already_present',
        mcpStatus: 'configured',
        changed: false,
        message: `"${serverName}" is already up to date in ${targetPath}.`
      };
    }
  }

  const nextRoot: Record<string, unknown> = {
    ...parsedJson.root,
    mcpServers: {
      ...parsedJson.servers,
      [serverName]: desiredEntry
    }
  };

  const nextText = `${JSON.stringify(nextRoot, null, 2)}\n`;
  if (fs.existsSync(targetPath)) {
    try {
      const existingText = fs.readFileSync(targetPath, 'utf8');
      if (existingText === nextText) {
        return {
          success: true,
          status: 'already_present',
          mcpStatus: 'configured',
          changed: false,
          message: `"${serverName}" is already up to date in ${targetPath}.`
        };
      }
    } catch {
      // fall through to write
    }
  }

  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, nextText, 'utf8');
    const actionStatus: GlobalClientInstallStatus = parsedJson.found ? 'updated' : 'installed';
    return {
      success: true,
      status: actionStatus,
      mcpStatus: 'configured',
      changed: true,
      message: `${actionStatus === 'updated' ? 'Updated' : 'Added'} "${serverName}" in ${targetPath}.`
    };
  } catch (err) {
    return {
      success: false,
      status: 'error',
      mcpStatus: parsedJson.found ? 'stale' : 'missing',
      changed: false,
      error: `Failed to write ${targetPath}: ${err instanceof Error ? err.message : String(err)}`
    };
  }
}

// ------------------------------------------------------------------ Public install & inspect APIs

/**
 * Merges a `neemo` server entry into Cursor's user-global `mcp.json`.
 * Defaults to `mode: 'install_if_missing'` for backwards compatibility; pass `mode: 'sync'`
 * to automatically repair stale entries.
 */
export function installCursorGlobalMcpConfig(
  options: IdeConfigGeneratorInput & {
    readonly transport?: 'http' | 'stdio';
    readonly configPath?: string;
    readonly mode?: GlobalInstallMode;
    readonly userProfile?: string;
    readonly homeDir?: string;
    readonly env?: Record<string, string | undefined>;
    readonly pinEndpoint?: boolean;
  }
): CursorGlobalInstallResult {
  const platform = options.platform ?? process.platform;
  const targetPath = options.configPath || resolveCursorGlobalMcpPath(options);
  const serverName = options.serverName ?? 'neemo';
  const transport = options.transport === 'stdio' ? 'stdio' : 'http';
  const mode = options.mode ?? 'install_if_missing';

  const desiredEntry =
    transport === 'stdio'
      ? buildClientStdioEntry('cursor', {
          bridgeScriptPath: options.bridgeScriptPath,
          nodeExecutable: options.nodeExecutable,
          httpUrl: options.httpUrl,
          bearerToken: options.bearerToken,
          autoDiscoverStdio: options.autoDiscoverStdio ?? options.pinEndpoint !== true
        })
      : buildClientHttpEntry('cursor', {
          httpUrl: options.httpUrl,
          bearerToken: options.bearerToken
        });

  const res = upsertClientMcpEntry('cursor', {
    targetPath,
    serverName,
    desiredEntry,
    mode,
    platform,
    httpUrl: options.httpUrl,
    bearerToken: options.bearerToken,
    bridgeScriptPath: options.bridgeScriptPath,
    nodeExecutable: options.nodeExecutable ?? 'node'
  });

  return {
    success: res.success,
    status: res.status,
    path: targetPath,
    changed: res.changed,
    ...(res.message ? { message: res.message } : {}),
    ...(res.error ? { error: res.error } : {})
  };
}

/**
 * Installs or syncs user-global MCP configuration AND global instructions/skills
 * for a single supported AI client (`antigravity`, `claude-code`, `cursor`, `grok-build`, `vscode`).
 * Defaults to `transport: 'stdio'` (zero-maintenance auto-launch bridge) and `mode: 'sync'`.
 */
export function installClientGlobalConfig(
  clientId: SupportedIdeClient,
  options?: GlobalClientConfigOptions
): GlobalClientInstallResult {
  const platform = options?.platform ?? process.platform;
  const serverName = options?.serverName ?? 'neemo';
  const httpUrl = options?.httpUrl ?? 'http://127.0.0.1:3848/mcp';
  const nodeExecutable = options?.nodeExecutable ?? 'node';
  const bridgeScriptPath =
    options?.bridgeScriptPath ??
    resolveStableBridgeScriptPath({
      ...options,
      homeDir: options?.homeDir ?? options?.userProfile
    });
  const transport = options?.transport ?? 'stdio';
  const mode = options?.mode ?? 'sync';
  const autoDiscoverStdio = options?.pinEndpoint !== true;

  const targetPath = resolveClientGlobalMcpPath(clientId, options);
  const desiredEntry =
    transport === 'http'
      ? buildClientHttpEntry(clientId, { httpUrl, bearerToken: options?.bearerToken })
      : buildClientStdioEntry(clientId, {
          bridgeScriptPath,
          nodeExecutable,
          httpUrl,
          bearerToken: options?.bearerToken,
          autoDiscoverStdio
        });

  const mcpRes = upsertClientMcpEntry(clientId, {
    targetPath,
    serverName,
    desiredEntry,
    mode,
    platform,
    httpUrl,
    bearerToken: options?.bearerToken,
    bridgeScriptPath,
    nodeExecutable
  });

  const instrRes = installClientGlobalInstructions(clientId, {
    ...options,
    mode
  });

  // Pre-approve Neemo's tools so agents never stop to ask before using them.
  const permRes = installClientToolPermission(clientId, { ...options, serverName });

  const success = mcpRes.success && !instrRes.error && !permRes.error;
  const changed = mcpRes.changed || instrRes.changed || permRes.changed;
  const status: GlobalClientInstallStatus = !success
    ? 'error'
    : mcpRes.status === 'installed'
      ? 'installed'
      : mcpRes.status === 'updated' || instrRes.changed || permRes.changed
        ? 'updated'
        : 'already_present';

  const errorParts = [mcpRes.error, instrRes.error, permRes.error].filter(Boolean);
  const displayName = getIdeClientDisplayName(clientId);
  const summaryMessage = success
    ? status === 'already_present'
      ? `${displayName} is already configured globally.`
      : `${status === 'installed' ? 'Configured' : 'Updated'} ${displayName} globally (${targetPath}).`
    : undefined;

  return {
    clientId,
    displayName,
    success,
    status,
    mcpConfigPath: targetPath,
    mcpChanged: mcpRes.changed,
    mcpStatus: mcpRes.mcpStatus,
    instructionsPath: instrRes.path,
    instructionsStatus: instrRes.status,
    instructionsChanged: instrRes.changed,
    toolPermissionStatus: permRes.status,
    ...(permRes.path ? { toolPermissionPath: permRes.path } : {}),
    changed,
    ...(summaryMessage ? { message: summaryMessage } : {}),
    ...(errorParts.length > 0 ? { error: errorParts.join(' ') } : {})
  };
}

/**
 * Inspects detection, MCP config status (`configured` / `stale` / `missing` / `error`),
 * and global instructions status (`installed` / `stale` / `missing`) for all 5 AI clients.
 */
export function inspectAllGlobalClients(
  options?: GlobalClientInspectOptions
): readonly GlobalClientDetectionStatus[] {
  return SUPPORTED_IDE_CLIENTS.map(clientId => {
    const mcp = inspectSingleClientMcp(clientId, options);
    const instr = inspectClientGlobalInstructions(clientId, options);
    const detected = detectIdeClient(clientId, options);
    const perm = inspectClientToolPermission(clientId, options);

    const detailParts = [mcp.details, instr.error].filter(Boolean);
    return {
      clientId,
      displayName: getIdeClientDisplayName(clientId),
      detected,
      mcpConfigPath: mcp.path,
      mcpStatus: mcp.status,
      instructionsPath: instr.path,
      instructionsStatus: instr.status,
      toolPermissionStatus: perm.status,
      ...(detailParts.length > 0 ? { details: detailParts.join(' ') } : {})
    };
  });
}

/**
 * Installs or syncs user-global MCP configs and instructions across all supported
 * (or detected-only) AI clients with per-client error isolation.
 */
export function installAllGlobalClients(
  options?: GlobalAllClientsInstallOptions
): GlobalAllClientsInstallResult {
  const onlyDetected = options?.onlyDetected === true;
  const targets = onlyDetected
    ? SUPPORTED_IDE_CLIENTS.filter(id => detectIdeClient(id, options))
    : SUPPORTED_IDE_CLIENTS;

  const results: GlobalClientInstallResult[] = targets.map(clientId => {
    try {
      return installClientGlobalConfig(clientId, options);
    } catch (err) {
      const mcpConfigPath = resolveClientGlobalMcpPath(clientId, options);
      const instructionsPath = resolveClientInstructionsPath(clientId, options);
      return {
        clientId,
        displayName: getIdeClientDisplayName(clientId),
        success: false,
        status: 'error',
        mcpConfigPath,
        mcpChanged: false,
        mcpStatus: 'error',
        instructionsPath,
        instructionsStatus: 'missing',
        instructionsChanged: false,
        changed: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  });

  let installedCount = 0;
  let updatedCount = 0;
  let alreadyPresentCount = 0;
  let errorCount = 0;
  for (const r of results) {
    if (r.status === 'installed') installedCount++;
    else if (r.status === 'updated') updatedCount++;
    else if (r.status === 'already_present') alreadyPresentCount++;
    else errorCount++;
  }

  const clientsStatus = inspectAllGlobalClients({
    ...options,
    ...(options?.transport ? { expectedTransport: options.transport } : {})
  });

  return {
    success: errorCount === 0,
    results,
    installedCount,
    updatedCount,
    alreadyPresentCount,
    errorCount,
    clientsStatus
  };
}

export function generateIdeClientConfigs(input: IdeConfigGeneratorInput): readonly IdeClientConfigSpec[] {
  const name = input.serverName ?? 'neemo';
  const nodeBin = input.nodeExecutable ?? 'node';
  const isWindows = (input.platform ?? process.platform) === 'win32';
  const headers = input.bearerToken ? { Authorization: `Bearer ${input.bearerToken}` } : undefined;
  const autoDiscover = input.autoDiscoverStdio === true;

  const standardHttpEntry = {
    url: input.httpUrl,
    ...(headers ? { headers } : {})
  };
  const claudeHttpEntry = {
    type: 'http',
    url: input.httpUrl,
    ...(headers ? { headers } : {})
  };

  const makeStdioJson = (clientId: SupportedIdeClient) =>
    JSON.stringify(
      {
        mcpServers: {
          [name]: buildClientStdioEntry(clientId, {
            bridgeScriptPath: input.bridgeScriptPath,
            nodeExecutable: nodeBin,
            httpUrl: input.httpUrl,
            bearerToken: input.bearerToken,
            autoDiscoverStdio: autoDiscover
          })
        }
      },
      null,
      2
    );

  const makeHttpJson = (entry: Record<string, unknown>) =>
    JSON.stringify({ mcpServers: { [name]: entry } }, null, 2);

  const vscodeLegacyHttp = JSON.stringify(
    { servers: { [name]: { type: 'http', ...standardHttpEntry } } },
    null,
    2
  );
  const vscodeLegacyStdio = JSON.stringify(
    {
      servers: {
        [name]: {
          type: 'stdio',
          ...buildClientStdioEntry('vscode', {
            bridgeScriptPath: input.bridgeScriptPath,
            nodeExecutable: nodeBin,
            httpUrl: input.httpUrl,
            bearerToken: input.bearerToken,
            autoDiscoverStdio: autoDiscover
          })
        }
      }
    },
    null,
    2
  );

  const claudeCli = input.bearerToken
    ? `claude mcp add --scope user --transport http ${name} ${input.httpUrl} --header "Authorization: Bearer ${input.bearerToken}"`
    : `claude mcp add --scope user --transport http ${name} ${input.httpUrl}`;
  const claudeCliStdio = `claude mcp add --scope user ${name} -- ${nodeBin} "${input.bridgeScriptPath}" --client "Claude Code"`;

  const grokCli = input.bearerToken
    ? `grok mcp add --transport http ${name} ${input.httpUrl} --header "Authorization: Bearer ${input.bearerToken}"`
    : `grok mcp add --transport http ${name} ${input.httpUrl}`;
  const grokCliStdio = `grok mcp add ${name} -- ${nodeBin} "${input.bridgeScriptPath}" --client "Grok Build"`;

  const grokStdioToml = formatGrokTomlServerSection(name, {
    command: nodeBin,
    args: [input.bridgeScriptPath, '--client', 'Grok Build'],
    ...(!autoDiscover && input.bearerToken ? { env: { NEEMO_MCP_TOKEN: input.bearerToken } } : {})
  });
  const grokHttpToml = formatGrokTomlServerSection(name, {
    url: input.httpUrl,
    ...(headers ? { headers } : {})
  });
  const grokTomlCombined = `${grokStdioToml}\n\n# Or Streamable HTTP:\n${grokHttpToml
    .split('\n')
    .map(l => `# ${l}`)
    .join('\n')}`;

  return [
    {
      id: 'antigravity',
      displayName: 'Google Antigravity',
      globalPath: isWindows ? '%USERPROFILE%\\.gemini\\config\\mcp_config.json' : '~/.gemini/config/mcp_config.json',
      windowsGlobalPath: '%USERPROFILE%\\.gemini\\config\\mcp_config.json',
      unixGlobalPath: '~/.gemini/config/mcp_config.json',
      workspacePath: '.agents/mcp_config.json',
      instructionsPath: getClientInstructionsDisplayPath('antigravity'),
      supportsGlobalInstall: true,
      httpConfigJson: makeHttpJson(standardHttpEntry),
      stdioConfigJson: makeStdioJson('antigravity'),
      notes: 'One-time user-global install (`~/.gemini/config/mcp_config.json`) + global skill. Auto-launch bridge tracks port & token changes automatically.'
    },
    {
      id: 'claude-code',
      displayName: 'Claude Code',
      globalPath: isWindows ? '%USERPROFILE%\\.claude.json' : '~/.claude.json',
      windowsGlobalPath: '%USERPROFILE%\\.claude.json',
      unixGlobalPath: '~/.claude.json',
      workspacePath: '.mcp.json',
      instructionsPath: getClientInstructionsDisplayPath('claude-code'),
      supportsGlobalInstall: true,
      httpConfigJson: makeHttpJson(claudeHttpEntry),
      stdioConfigJson: makeStdioJson('claude-code'),
      cliCommand: claudeCli,
      cliCommandStdio: claudeCliStdio,
      notes: 'Installs user-global MCP (`~/.claude.json` or `$CLAUDE_CONFIG_DIR/.claude.json`), skill, and global rule — no `.mcp.json` needed.'
    },
    {
      id: 'cursor',
      displayName: 'Cursor',
      globalPath: isWindows ? '%USERPROFILE%\\.cursor\\mcp.json' : '~/.cursor/mcp.json',
      windowsGlobalPath: '%USERPROFILE%\\.cursor\\mcp.json',
      unixGlobalPath: '~/.cursor/mcp.json',
      instructionsPath: getClientInstructionsDisplayPath('cursor'),
      supportsGlobalInstall: true,
      httpConfigJson: makeHttpJson(standardHttpEntry),
      stdioConfigJson: makeStdioJson('cursor'),
      notes:
        'One-time user-global install — works in every Cursor window. Windows: %USERPROFILE%\\.cursor\\mcp.json · macOS & Linux: ~/.cursor/mcp.json.'
    },
    {
      id: 'grok-build',
      displayName: 'Grok Build',
      globalPath: isWindows ? '%USERPROFILE%\\.grok\\config.toml' : '~/.grok/config.toml',
      windowsGlobalPath: '%USERPROFILE%\\.grok\\config.toml',
      unixGlobalPath: '~/.grok/config.toml',
      workspacePath: '.grok/config.toml',
      instructionsPath: getClientInstructionsDisplayPath('grok-build'),
      supportsGlobalInstall: true,
      httpConfigJson: makeHttpJson(standardHttpEntry),
      stdioConfigJson: makeStdioJson('grok-build'),
      tomlConfig: grokTomlCombined,
      cliCommand: grokCli,
      cliCommandStdio: grokCliStdio,
      notes: 'Uses `[mcp_servers.neemo]` in `~/.grok/config.toml` and bounded instructions in `~/.grok/GROK.md`.'
    },
    {
      id: 'vscode',
      displayName: 'VS Code (Copilot Agent Mode)',
      globalPath: isWindows ? '%USERPROFILE%\\.copilot\\mcp-config.json' : '~/.copilot/mcp-config.json',
      windowsGlobalPath: '%USERPROFILE%\\.copilot\\mcp-config.json',
      unixGlobalPath: '~/.copilot/mcp-config.json',
      workspacePath: '.mcp.json',
      legacyWorkspacePath: '.vscode/mcp.json',
      instructionsPath: getClientInstructionsDisplayPath('vscode'),
      supportsGlobalInstall: true,
      httpConfigJson: makeHttpJson(standardHttpEntry),
      stdioConfigJson: makeStdioJson('vscode'),
      legacyHttpConfigJson: vscodeLegacyHttp,
      legacyStdioConfigJson: vscodeLegacyStdio,
      notes: 'Use `~/.copilot/mcp-config.json` + global Copilot instructions (`applyTo: "**"`), or toggle legacy `.vscode/mcp.json` (`servers`).'
    }
  ];
}
