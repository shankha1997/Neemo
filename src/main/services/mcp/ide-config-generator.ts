import fs from 'fs';
import os from 'os';
import path from 'path';
import type { CursorGlobalInstallResult, IdeClientConfigSpec } from '../../../shared/mirror-types';

export interface IdeConfigGeneratorInput {
  readonly serverName?: string;
  readonly httpUrl: string;
  readonly bearerToken?: string;
  readonly bridgeScriptPath: string;
  readonly nodeExecutable?: string;
  readonly platform?: NodeJS.Platform;
}

function buildIdeServerEntries(input: IdeConfigGeneratorInput) {
  const name = input.serverName ?? 'neemo';
  const nodeBin = input.nodeExecutable ?? 'node';
  const headers = input.bearerToken ? { Authorization: `Bearer ${input.bearerToken}` } : undefined;

  const httpEntry = {
    url: input.httpUrl,
    ...(headers ? { headers } : {})
  };

  const stdioEntry = {
    command: nodeBin,
    args: [input.bridgeScriptPath, '--url', input.httpUrl],
    ...(input.bearerToken ? { env: { NEEMO_MCP_TOKEN: input.bearerToken } } : {})
  };

  return { name, httpEntry, stdioEntry };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Resolves Cursor's user-global `mcp.json` path (never a project/workspace file). */
export function resolveCursorGlobalMcpPath(options?: {
  readonly platform?: NodeJS.Platform;
  readonly userProfile?: string;
  readonly homeDir?: string;
}): string {
  const platform = options?.platform ?? process.platform;
  if (platform === 'win32') {
    const base = options?.userProfile ?? options?.homeDir ?? process.env.USERPROFILE ?? os.homedir();
    return path.win32.join(base, '.cursor', 'mcp.json');
  }
  const base = options?.homeDir ?? os.homedir();
  return path.posix.join(base, '.cursor', 'mcp.json');
}

/**
 * Merges a `neemo` server entry into Cursor's user-global `mcp.json`.
 * If `mcpServers[serverName]` is already present, leaves the file and entry untouched.
 */
export function installCursorGlobalMcpConfig(
  options: IdeConfigGeneratorInput & {
    readonly transport?: 'http' | 'stdio';
    readonly configPath?: string;
  }
): CursorGlobalInstallResult {
  const targetPath = options.configPath || resolveCursorGlobalMcpPath({ platform: options.platform });
  const { name, httpEntry, stdioEntry } = buildIdeServerEntries(options);
  const entry = options.transport === 'stdio' ? stdioEntry : httpEntry;

  let root: Record<string, unknown> = {};
  if (fs.existsSync(targetPath)) {
    try {
      const raw = fs.readFileSync(targetPath, 'utf8').replace(/^\uFEFF/, '').trim();
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (!isPlainObject(parsed)) {
          return {
            success: false,
            status: 'error',
            path: targetPath,
            changed: false,
            error: `Existing Cursor mcp.json at ${targetPath} is not a JSON object; left unchanged.`
          };
        }
        root = { ...parsed };
      }
    } catch (err) {
      return {
        success: false,
        status: 'error',
        path: targetPath,
        changed: false,
        error: `Could not parse existing Cursor mcp.json (${err instanceof Error ? err.message : String(err)}); left unchanged.`
      };
    }
  }

  let existingServers: Record<string, unknown> = {};
  if (root['mcpServers'] !== undefined) {
    if (!isPlainObject(root['mcpServers'])) {
      return {
        success: false,
        status: 'error',
        path: targetPath,
        changed: false,
        error: `Existing Cursor mcp.json at ${targetPath} has a non-object "mcpServers" field; left unchanged.`
      };
    }
    existingServers = root['mcpServers'];
  }

  if (Object.prototype.hasOwnProperty.call(existingServers, name)) {
    return {
      success: true,
      status: 'already_present',
      path: targetPath,
      changed: false,
      message: `"${name}" is already configured in ${targetPath} — left unchanged.`
    };
  }

  const nextRoot: Record<string, unknown> = {
    ...root,
    mcpServers: {
      ...existingServers,
      [name]: entry
    }
  };

  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, `${JSON.stringify(nextRoot, null, 2)}\n`, 'utf8');
    return {
      success: true,
      status: 'installed',
      path: targetPath,
      changed: true,
      message: `Added "${name}" to ${targetPath}. It now works across every Cursor window.`
    };
  } catch (err) {
    return {
      success: false,
      status: 'error',
      path: targetPath,
      changed: false,
      error: `Failed to write ${targetPath}: ${err instanceof Error ? err.message : String(err)}`
    };
  }
}

export function generateIdeClientConfigs(input: IdeConfigGeneratorInput): readonly IdeClientConfigSpec[] {
  const { name, httpEntry, stdioEntry } = buildIdeServerEntries(input);
  const isWindows = (input.platform ?? process.platform) === 'win32';

  const mcpServersHttp = JSON.stringify({ mcpServers: { [name]: httpEntry } }, null, 2);
  const mcpServersStdio = JSON.stringify({ mcpServers: { [name]: stdioEntry } }, null, 2);

  const vscodeLegacyHttp = JSON.stringify(
    { servers: { [name]: { type: 'http', ...httpEntry } } },
    null,
    2
  );
  const vscodeLegacyStdio = JSON.stringify(
    { servers: { [name]: { type: 'stdio', ...stdioEntry } } },
    null,
    2
  );

  const claudeCli = input.bearerToken
    ? `claude mcp add --transport http ${name} ${input.httpUrl} --header "Authorization: Bearer ${input.bearerToken}"`
    : `claude mcp add --transport http ${name} ${input.httpUrl}`;

  return [
    {
      id: 'antigravity',
      displayName: 'Google Antigravity',
      globalPath: '~/.gemini/config/mcp_config.json',
      workspacePath: '.agents/mcp_config.json',
      httpConfigJson: mcpServersHttp,
      stdioConfigJson: mcpServersStdio,
      notes: 'Uses Streamable HTTP (`url`) or `neemo-mcp-bridge` (`command`) under `mcpServers`.'
    },
    {
      id: 'claude-code',
      displayName: 'Claude Code',
      globalPath: '~/.claude.json',
      workspacePath: '.mcp.json',
      httpConfigJson: mcpServersHttp,
      stdioConfigJson: mcpServersStdio,
      cliCommand: claudeCli,
      notes: 'Run the CLI command or paste into `~/.claude.json` (user) or `.mcp.json` (project).'
    },
    {
      id: 'cursor',
      displayName: 'Cursor',
      globalPath: isWindows ? '%USERPROFILE%\\.cursor\\mcp.json' : '~/.cursor/mcp.json',
      windowsGlobalPath: '%USERPROFILE%\\.cursor\\mcp.json',
      unixGlobalPath: '~/.cursor/mcp.json',
      httpConfigJson: mcpServersHttp,
      stdioConfigJson: mcpServersStdio,
      notes:
        'One-time user-global install — works in every Cursor window. Windows: %USERPROFILE%\\.cursor\\mcp.json · macOS & Linux: ~/.cursor/mcp.json.'
    },
    {
      id: 'vscode',
      displayName: 'VS Code (Copilot Agent Mode)',
      globalPath: '~/.copilot/mcp-config.json',
      workspacePath: '.mcp.json',
      legacyWorkspacePath: '.vscode/mcp.json',
      httpConfigJson: mcpServersHttp,
      stdioConfigJson: mcpServersStdio,
      legacyHttpConfigJson: vscodeLegacyHttp,
      legacyStdioConfigJson: vscodeLegacyStdio,
      notes: 'Use `~/.copilot/mcp-config.json` / `.mcp.json` (`mcpServers`), or toggle legacy `.vscode/mcp.json` (`servers`).'
    }
  ];
}
