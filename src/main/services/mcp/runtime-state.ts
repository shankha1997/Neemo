import fs from 'fs';
import os from 'os';
import path from 'path';

export interface RuntimeStatePathOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly localAppData?: string;
  readonly stateDir?: string;
}

export interface RuntimeDiscoveryPathOptions extends RuntimeStatePathOptions {
  readonly runtimeFilePath?: string;
}

export interface McpRuntimeDiscoveryState {
  readonly url: string;
  readonly port: number;
  readonly bearerToken?: string;
  readonly exePath?: string;
  readonly bridgePath: string;
  readonly pid?: number;
  readonly updatedAt: number;
}

export interface SyncStableBridgeAndRuntimeInput extends RuntimeStatePathOptions {
  readonly sourceBridgePath: string;
  readonly url: string;
  readonly port: number;
  readonly bearerToken?: string;
  readonly exePath?: string;
  readonly pid?: number;
  readonly runtimeFilePath?: string;
  readonly stableBridgePath?: string;
}

export interface SyncStableBridgeAndRuntimeResult {
  readonly skipped: boolean;
  readonly bridgePath: string;
  readonly runtimeFilePath: string;
  readonly bridgeCopied: boolean;
  readonly runtimeWritten: boolean;
  readonly runtime: McpRuntimeDiscoveryState;
  readonly error?: string;
}

function getPathImpl(platform: NodeJS.Platform): typeof path.win32 | typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix;
}

function writeFileSafe(targetPath: string, data: Buffer | string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, data);
    try {
      fs.renameSync(tmpPath, targetPath);
    } catch {
      fs.writeFileSync(targetPath, data);
    }
  } finally {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // ignore temp cleanup failure
    }
  }
}

/**
 * Resolves Neemo's user-local state directory (`%LOCALAPPDATA%\Neemo` on Windows,
 * `~/.neemo` on POSIX), respecting `NEEMO_STATE_DIR` or explicit overrides.
 */
export function resolveNeemoLocalDataDir(options?: RuntimeStatePathOptions): string {
  const env = options?.env ?? process.env;
  const explicitDir = options?.stateDir?.trim() || env['NEEMO_STATE_DIR']?.trim();
  if (explicitDir) {
    return explicitDir;
  }

  const platform = options?.platform ?? process.platform;
  const pathImpl = getPathImpl(platform);

  if (platform === 'win32') {
    const home = options?.homeDir?.trim() || env['USERPROFILE']?.trim() || os.homedir();
    const localAppData =
      options?.localAppData?.trim() ||
      env['LOCALAPPDATA']?.trim() ||
      pathImpl.join(home, 'AppData', 'Local');
    return pathImpl.join(localAppData, 'Neemo');
  }

  const home = options?.homeDir?.trim() || env['HOME']?.trim() || os.homedir();
  return pathImpl.join(home, '.neemo');
}

/**
 * Resolves the stable user-local copy of `neemo-mcp-bridge.mjs` so IDE configs
 * remain valid even if Neemo is reinstalled or upgraded.
 */
export function resolveStableBridgeScriptPath(options?: RuntimeStatePathOptions): string {
  const platform = options?.platform ?? process.platform;
  const pathImpl = getPathImpl(platform);
  return pathImpl.join(resolveNeemoLocalDataDir(options), 'bin', 'neemo-mcp-bridge.mjs');
}

/**
 * Resolves the live MCP runtime discovery file (`mcp-runtime.json`), honoring
 * `NEEMO_MCP_RUNTIME_FILE` when set.
 */
export function resolveRuntimeDiscoveryFilePath(options?: RuntimeDiscoveryPathOptions): string {
  const env = options?.env ?? process.env;
  const explicitFile = options?.runtimeFilePath?.trim() || env['NEEMO_MCP_RUNTIME_FILE']?.trim();
  if (explicitFile) {
    return explicitFile;
  }

  const platform = options?.platform ?? process.platform;
  const pathImpl = getPathImpl(platform);
  return pathImpl.join(resolveNeemoLocalDataDir(options), 'mcp-runtime.json');
}

/**
 * Reads and parses the runtime discovery JSON if present and valid.
 */
export function readRuntimeDiscoveryFile(options?: RuntimeDiscoveryPathOptions): McpRuntimeDiscoveryState | null {
  const filePath = resolveRuntimeDiscoveryFilePath(options);
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<McpRuntimeDiscoveryState> | null;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.url !== 'string') {
      return null;
    }
    return {
      url: parsed.url,
      port: typeof parsed.port === 'number' ? parsed.port : 3848,
      ...(typeof parsed.bearerToken === 'string' && parsed.bearerToken ? { bearerToken: parsed.bearerToken } : {}),
      ...(typeof parsed.exePath === 'string' && parsed.exePath ? { exePath: parsed.exePath } : {}),
      bridgePath: typeof parsed.bridgePath === 'string' ? parsed.bridgePath : resolveStableBridgeScriptPath(options),
      ...(typeof parsed.pid === 'number' ? { pid: parsed.pid } : {}),
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0
    };
  } catch {
    return null;
  }
}

/**
 * Copies the bundled/dev MCP bridge script to a stable user-local path when missing or
 * changed, and writes `mcp-runtime.json` with the active MCP URL, port, bearer token,
 * and executable path for zero-config discovery & auto-launch.
 *
 * When running under Vitest (`process.env.VITEST`), skips writing to the real user
 * `%LOCALAPPDATA%\Neemo` / `~/.neemo` directory unless explicit path overrides are supplied.
 */
export function syncStableBridgeAndRuntime(
  input: SyncStableBridgeAndRuntimeInput
): SyncStableBridgeAndRuntimeResult {
  const env = input.env ?? process.env;
  const isVitest = Boolean(process.env['VITEST'] || env['VITEST']);
  const hasExplicitStateDir = Boolean(input.stateDir?.trim() || env['NEEMO_STATE_DIR']?.trim());

  const stableBridgePath = input.stableBridgePath?.trim() || resolveStableBridgeScriptPath(input);
  const runtimeFilePath = input.runtimeFilePath?.trim() || resolveRuntimeDiscoveryFilePath(input);

  const canWriteBridge = !isVitest || Boolean(input.stableBridgePath?.trim()) || hasExplicitStateDir;
  const canWriteRuntime =
    !isVitest ||
    Boolean(input.runtimeFilePath?.trim()) ||
    Boolean(env['NEEMO_MCP_RUNTIME_FILE']?.trim()) ||
    hasExplicitStateDir;

  const runtime: McpRuntimeDiscoveryState = {
    url: input.url,
    port: input.port,
    ...(input.bearerToken ? { bearerToken: input.bearerToken } : {}),
    ...(input.exePath ? { exePath: input.exePath } : {}),
    bridgePath: stableBridgePath,
    ...(input.pid ? { pid: input.pid } : {}),
    updatedAt: Date.now()
  };

  if (!canWriteBridge && !canWriteRuntime) {
    return {
      skipped: true,
      bridgePath: stableBridgePath,
      runtimeFilePath,
      bridgeCopied: false,
      runtimeWritten: false,
      runtime
    };
  }

  let bridgeCopied = false;
  let runtimeWritten = false;
  const errors: string[] = [];

  if (canWriteBridge) {
    try {
      const sourcePath = input.sourceBridgePath;
      if (!fs.existsSync(sourcePath)) {
        errors.push(`Source bridge script does not exist: ${sourcePath}`);
      } else {
        const sourceBytes = fs.readFileSync(sourcePath);
        let matchesExisting = false;
        if (fs.existsSync(stableBridgePath)) {
          try {
            const existingBytes = fs.readFileSync(stableBridgePath);
            matchesExisting = Buffer.compare(sourceBytes, existingBytes) === 0;
          } catch {
            matchesExisting = false;
          }
        }
        if (!matchesExisting) {
          writeFileSafe(stableBridgePath, sourceBytes);
          bridgeCopied = true;
        }
      }
    } catch (err) {
      errors.push(`Failed to sync bridge script to ${stableBridgePath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (canWriteRuntime) {
    try {
      writeFileSafe(runtimeFilePath, `${JSON.stringify(runtime, null, 2)}\n`);
      runtimeWritten = true;
    } catch (err) {
      errors.push(`Failed to write runtime discovery file ${runtimeFilePath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    skipped: false,
    bridgePath: stableBridgePath,
    runtimeFilePath,
    bridgeCopied,
    runtimeWritten,
    runtime,
    ...(errors.length > 0 ? { error: errors.join('; ') } : {})
  };
}
