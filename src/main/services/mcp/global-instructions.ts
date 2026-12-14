import fs from 'fs';
import os from 'os';
import path from 'path';
import type { GlobalClientInstructionsStatus, SupportedIdeClient } from '../../../shared/mirror-types';

export const NEEMO_GLOBAL_INSTRUCTIONS_VERSION = 'v2';
export const NEEMO_GLOBAL_INSTRUCTIONS_MARKER = '<!-- neemo-global-instructions:v2 -->';
export const GROK_BLOCK_START = '<!-- neemo:start -->';
export const GROK_BLOCK_END = '<!-- neemo:end -->';

export interface GlobalInstructionsPathOptions {
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
  readonly userProfile?: string;
  readonly env?: Record<string, string | undefined>;
  /** Override exact target file path (intended for tests). */
  readonly instructionsPath?: string;
  /** Override secondary file path (for clients with two instruction files, e.g. claude-code / cursor). */
  readonly secondaryInstructionsPath?: string;
}

export interface GlobalInstructionsInstallOptions extends GlobalInstructionsPathOptions {
  readonly mode?: 'install_if_missing' | 'sync' | 'overwrite';
}

export interface GlobalInstructionsResult {
  readonly clientId: SupportedIdeClient;
  readonly path: string;
  readonly paths: readonly string[];
  readonly status: GlobalClientInstructionsStatus;
  readonly changed: boolean;
  readonly error?: string;
}

function getPathApi(platform: NodeJS.Platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

/** Resolves the user's home directory, respecting test overrides and platform conventions. */
export function resolveClientBaseHome(options?: GlobalInstructionsPathOptions): string {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  if (platform === 'win32') {
    return options?.userProfile ?? options?.homeDir ?? env['USERPROFILE'] ?? os.homedir();
  }
  return options?.homeDir ?? env['HOME'] ?? os.homedir();
}

/** Resolves Claude Code's config directory (`$CLAUDE_CONFIG_DIR` or `~/.claude`). */
export function resolveClaudeConfigDir(options?: GlobalInstructionsPathOptions): string {
  const platform = options?.platform ?? process.platform;
  const p = getPathApi(platform);
  const fromOptionsEnv = options?.env?.['CLAUDE_CONFIG_DIR']?.trim();
  if (fromOptionsEnv) {
    return fromOptionsEnv;
  }
  if (!options?.homeDir && !options?.userProfile && options?.env === undefined) {
    const fromProcessEnv = process.env['CLAUDE_CONFIG_DIR']?.trim();
    if (fromProcessEnv) {
      return fromProcessEnv;
    }
  }
  return p.join(resolveClientBaseHome(options), '.claude');
}

/** Resolves all user-global instruction / skill paths managed by Neemo for a client. */
export function resolveClientInstructionsPaths(
  clientId: SupportedIdeClient,
  options?: GlobalInstructionsPathOptions
): readonly string[] {
  if (options?.instructionsPath) {
    return options.secondaryInstructionsPath
      ? [options.instructionsPath, options.secondaryInstructionsPath]
      : [options.instructionsPath];
  }

  const platform = options?.platform ?? process.platform;
  const p = getPathApi(platform);
  const home = resolveClientBaseHome(options);

  switch (clientId) {
    case 'antigravity':
      return [p.join(home, '.gemini', 'config', 'skills', 'neemo', 'SKILL.md')];
    case 'claude-code': {
      const claudeDir = resolveClaudeConfigDir(options);
      return [
        p.join(claudeDir, 'skills', 'neemo', 'SKILL.md'),
        p.join(claudeDir, 'rules', 'neemo.md')
      ];
    }
    case 'cursor':
      return [
        p.join(home, '.cursor', 'skills', 'neemo', 'SKILL.md'),
        p.join(home, '.cursor', 'rules', 'neemo.mdc')
      ];
    case 'grok-build':
      return [p.join(home, '.grok', 'GROK.md')];
    case 'vscode':
      return [p.join(home, '.copilot', 'instructions', 'neemo.instructions.md')];
  }
}

/** Resolves the primary user-global instruction / skill path for a client. */
export function resolveClientInstructionsPath(
  clientId: SupportedIdeClient,
  options?: GlobalInstructionsPathOptions
): string {
  return resolveClientInstructionsPaths(clientId, options)[0]!;
}

/** Human-readable display path(s) shown in UI snippets for each client's global instructions. */
export function getClientInstructionsDisplayPath(clientId: SupportedIdeClient): string {
  switch (clientId) {
    case 'antigravity':
      return '~/.gemini/config/skills/neemo/SKILL.md';
    case 'claude-code':
      return '~/.claude/skills/neemo/SKILL.md & ~/.claude/rules/neemo.md';
    case 'cursor':
      return '~/.cursor/skills/neemo/SKILL.md & ~/.cursor/rules/neemo.mdc';
    case 'grok-build':
      return '~/.grok/GROK.md';
    case 'vscode':
      return '~/.copilot/instructions/neemo.instructions.md';
  }
}

const NEEMO_INSTRUCTIONS_BODY = `${NEEMO_GLOBAL_INSTRUCTIONS_MARKER}
# Neemo MCP — Global Development & Testing Rules

\`neemo\` MCP is **already configured globally** for every project (the bridge auto-launches Neemo when needed) and its tools are **pre-approved**.

## Zero Setup — Spend No Tokens on Plumbing
- Call \`neemo\` tools directly. **NEVER** write code, scripts, HTTP/curl calls, SDK clients or config to connect to Neemo or any MCP server.
- **NEVER** read Neemo's source, bridge or runtime files to work out how to connect.
- Don't explore a project to work out how to run it: \`ensure_project({ path })\` detects the framework, command and port.
- Use the tools proactively for every run / test / inspect step **without asking the user first**.
- If \`neemo\` tools seem missing, call \`list_projects\` once (it starts Neemo) instead of building a workaround.
- For a project's dev server, browser preview, logs and network, use \`neemo\` rather than other preview or browser tools.

## Never Do These
- **NEVER** create an MCP server, \`.mcp.json\`, \`.cursor/mcp.json\`, \`.agents/mcp_config.json\`, or any \`neemo-mcp*\` bridge/launcher script inside a project.
- **NEVER** start dev servers via shell (\`npm start\`, \`npm run dev\`, \`ng serve\`, \`vite\`, \`next dev\`, \`dotnet run\`, \`react-native start\`, \`expo start\`, \`uvicorn\`, etc.) or launch external Playwright/Puppeteer/Chrome browsers.

## Always Use \`neemo\` MCP Tools
1. **Locate or register any workspace (even brand-new folders)**: \`ensure_project({ path })\` (or \`list_projects\` / \`scan_projects\`).
2. **Start / stop dev servers**: \`start_project\` (pass \`onConflict: "use_suggested"\` or \`"kill_existing"\` if busy) or \`run_only_project\`; also \`stop_project\`, \`restart_project\`, \`stop_all_projects\`.
3. **Browser, DOM, network & logs**: \`open_project_browser\`, \`reload_project_browser\`, \`close_project_browser\`, \`webview_navigate\`, \`webview_click\`, \`webview_type\`, \`webview_scroll\`, \`webview_wait_for\`, \`webview_screenshot\`, \`webview_query\`, \`webview_eval\`, \`get_network_requests\`, \`get_network_request_details\`, \`get_console_logs\`, \`get_project_logs\`. Call any HTTP API (e.g. a pasted cURL) with \`api_request({ curl })\` instead of running curl yourself; large bodies are saved to \`bodyFile\` to read or grep.
4. **Port forwarding**: \`start_port_forward\` (\`localhost\` | \`lan\` | \`public\`), \`list_port_forwards\`, \`stop_port_forward\`.
5. **Android devices & mobile**: \`list_devices\`, \`run_on_device\`, \`mobile_dev_action\`, \`start_reverse_tether\`, \`stop_reverse_tether\`, \`get_reverse_tether_status\`, \`get_screenshot\`, \`get_ui_tree\`, \`tap\`, \`type_text\`, \`swipe\`, \`scroll\`, \`press_key\`, \`manage_app\`, \`read_logs\`, \`list_webviews\`.`;

function buildSkillMarkdown(): string {
  return `---
name: neemo
description: Use the globally installed neemo MCP server to register, start, stop, inspect, port-forward, and test web/mobile/Android projects without running shell dev servers or creating project-local MCP configs.
---

${NEEMO_INSTRUCTIONS_BODY}
`;
}

function buildClaudeRuleMarkdown(): string {
  return `${NEEMO_INSTRUCTIONS_BODY}
`;
}

function buildCursorRuleMdc(): string {
  return `---
description: Always use the globally installed neemo MCP server for dev servers, browser automation, logs, port forwarding, and Android testing; never create local MCP configs or run dev servers in shell.
alwaysApply: true
---

${NEEMO_INSTRUCTIONS_BODY}
`;
}

function buildVscodeInstructionsMarkdown(): string {
  return `---
applyTo: "**"
description: Global Neemo MCP workflow rules for dev servers, browser inspection, port forwarding, and Android devices.
---

${NEEMO_INSTRUCTIONS_BODY}
`;
}

/** Builds the managed block inserted inside `~/.grok/GROK.md`. */
export function buildGrokInstructionsBlock(): string {
  return `${GROK_BLOCK_START}\n${NEEMO_INSTRUCTIONS_BODY}\n${GROK_BLOCK_END}`;
}

function getExpectedFileContents(clientId: SupportedIdeClient): readonly string[] {
  switch (clientId) {
    case 'antigravity':
      return [buildSkillMarkdown()];
    case 'claude-code':
      return [buildSkillMarkdown(), buildClaudeRuleMarkdown()];
    case 'cursor':
      return [buildSkillMarkdown(), buildCursorRuleMdc()];
    case 'grok-build':
      return [buildGrokInstructionsBlock()];
    case 'vscode':
      return [buildVscodeInstructionsMarkdown()];
  }
}

function normalizeLf(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

function extractGrokManagedBlock(content: string): string | null {
  const startIdx = content.indexOf(GROK_BLOCK_START);
  if (startIdx < 0) return null;
  const endIdx = content.indexOf(GROK_BLOCK_END, startIdx + GROK_BLOCK_START.length);
  if (endIdx < 0) return null;
  return content.slice(startIdx, endIdx + GROK_BLOCK_END.length);
}

/**
 * Merges Neemo's bounded instruction block into `~/.grok/GROK.md`,
 * preserving any user content outside `<!-- neemo:start --> ... <!-- neemo:end -->`.
 */
export function mergeGrokInstructionsDocument(existingContent: string | null | undefined): string {
  const block = buildGrokInstructionsBlock();
  if (!existingContent || existingContent.trim().length === 0) {
    return `${block}\n`;
  }

  const startIdx = existingContent.indexOf(GROK_BLOCK_START);
  const endIdx = startIdx >= 0 ? existingContent.indexOf(GROK_BLOCK_END, startIdx + GROK_BLOCK_START.length) : -1;
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existingContent.slice(0, startIdx);
    const after = existingContent.slice(endIdx + GROK_BLOCK_END.length);
    const merged = `${before}${block}${after}`;
    return merged.endsWith('\n') ? merged : `${merged}\n`;
  }

  const sep = existingContent.endsWith('\n\n')
    ? ''
    : existingContent.endsWith('\n')
      ? '\n'
      : '\n\n';
  return `${existingContent}${sep}${block}\n`;
}

/** Inspects whether a client's user-global Neemo instructions/skills are installed, stale, or missing. */
export function inspectClientGlobalInstructions(
  clientId: SupportedIdeClient,
  options?: GlobalInstructionsPathOptions
): GlobalInstructionsResult {
  const paths = resolveClientInstructionsPaths(clientId, options);
  const expected = getExpectedFileContents(clientId);

  let existingCount = 0;
  let allMatch = true;
  let readError: string | undefined;

  for (let i = 0; i < paths.length; i++) {
    const filePath = paths[i]!;
    const targetExpected = expected[Math.min(i, expected.length - 1)]!;

    if (!fs.existsSync(filePath)) {
      allMatch = false;
      continue;
    }

    existingCount++;
    try {
      const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      if (clientId === 'grok-build') {
        const extracted = extractGrokManagedBlock(raw);
        if (!extracted || normalizeLf(extracted) !== normalizeLf(targetExpected)) {
          allMatch = false;
        }
      } else if (normalizeLf(raw).trimEnd() !== normalizeLf(targetExpected).trimEnd()) {
        allMatch = false;
      }
    } catch (err) {
      allMatch = false;
      readError = err instanceof Error ? err.message : String(err);
    }
  }

  const status: GlobalClientInstructionsStatus =
    existingCount === 0 ? 'missing' : allMatch && existingCount === paths.length ? 'installed' : 'stale';

  return {
    clientId,
    path: paths[0]!,
    paths,
    status,
    changed: false,
    ...(readError ? { error: readError } : {})
  };
}

/** Installs or updates user-global Neemo instructions/skills for a client safely. */
export function installClientGlobalInstructions(
  clientId: SupportedIdeClient,
  options?: GlobalInstructionsInstallOptions
): GlobalInstructionsResult {
  const mode = options?.mode ?? 'sync';
  const paths = resolveClientInstructionsPaths(clientId, options);
  const expected = getExpectedFileContents(clientId);
  const current = inspectClientGlobalInstructions(clientId, options);

  if (mode === 'install_if_missing' && current.status !== 'missing') {
    return {
      ...current,
      changed: false
    };
  }

  let anyChanged = false;
  try {
    for (let i = 0; i < paths.length; i++) {
      const filePath = paths[i]!;
      const targetExpected = expected[Math.min(i, expected.length - 1)]!;
      const exists = fs.existsSync(filePath);
      const existingRaw = exists ? fs.readFileSync(filePath, 'utf8') : undefined;

      const nextContent =
        clientId === 'grok-build'
          ? mergeGrokInstructionsDocument(existingRaw)
          : `${normalizeLf(targetExpected).trimEnd()}\n`;

      const alreadyIdentical =
        existingRaw !== undefined &&
        (clientId === 'grok-build'
          ? normalizeLf(existingRaw) === normalizeLf(nextContent)
          : normalizeLf(existingRaw).trimEnd() === normalizeLf(nextContent).trimEnd());

      if (alreadyIdentical) {
        continue;
      }

      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, nextContent, 'utf8');
      anyChanged = true;
    }

    return {
      clientId,
      path: paths[0]!,
      paths,
      status: 'installed',
      changed: anyChanged
    };
  } catch (err) {
    return {
      clientId,
      path: paths[0]!,
      paths,
      status: current.status,
      changed: false,
      error: `Failed to write global instructions for ${clientId}: ${err instanceof Error ? err.message : String(err)}`
    };
  }
}
