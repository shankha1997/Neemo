import type { IdeClientConfigSpec } from '../../../shared/mirror-types';

export interface IdeConfigGeneratorInput {
  readonly serverName?: string;
  readonly httpUrl: string;
  readonly bearerToken?: string;
  readonly bridgeScriptPath: string;
  readonly nodeExecutable?: string;
}

export function generateIdeClientConfigs(input: IdeConfigGeneratorInput): readonly IdeClientConfigSpec[] {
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
      globalPath: '~/.cursor/mcp.json',
      workspacePath: '.cursor/mcp.json',
      httpConfigJson: mcpServersHttp,
      stdioConfigJson: mcpServersStdio,
      notes: 'Supports direct Streamable HTTP URL or local stdio bridge under `mcpServers`.'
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

