#!/usr/bin/env node
// Zero-dependency stdio-to-Streamable-HTTP bridge, auto-launcher, and CLI runner
// for Neemo's embedded MCP server.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MCP_VERSION_2026 = '2026-07-28';
const DEFAULT_MCP_URL = 'http://127.0.0.1:3848/mcp';
const DEFAULT_STARTUP_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 350;
const DEFAULT_PROBE_TIMEOUT_MS = 1_500;
const SETTINGS_HINT = 'Neemo Settings -> AI Tools & MCP Server';

export class NeemoBridgeError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'NeemoBridgeError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function defaultFileExists(filePath) {
  if (!filePath) return false;
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

function getPathImpl(platform = process.platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

export function resolveNeemoLocalDataDir(options = {}) {
  const env = options.env ?? process.env;
  const explicitDir = options.stateDir?.trim() || env['NEEMO_STATE_DIR']?.trim();
  if (explicitDir) return explicitDir;

  const platform = options.platform ?? process.platform;
  const pathImpl = getPathImpl(platform);
  if (platform === 'win32') {
    const home = options.homeDir?.trim() || env['USERPROFILE']?.trim() || os.homedir();
    const localAppData =
      options.localAppData?.trim() ||
      env['LOCALAPPDATA']?.trim() ||
      pathImpl.join(home, 'AppData', 'Local');
    return pathImpl.join(localAppData, 'Neemo');
  }
  const home = options.homeDir?.trim() || env['HOME']?.trim() || os.homedir();
  return pathImpl.join(home, '.neemo');
}

export function resolveRuntimeDiscoveryFilePath(options = {}) {
  const env = options.env ?? process.env;
  const explicit = options.runtimeFilePath?.trim() || env['NEEMO_MCP_RUNTIME_FILE']?.trim();
  if (explicit) return explicit;
  const platform = options.platform ?? process.platform;
  const pathImpl = getPathImpl(platform);
  return pathImpl.join(resolveNeemoLocalDataDir(options), 'mcp-runtime.json');
}

export function readRuntimeDiscoveryFile(options = {}) {
  const filePath = resolveRuntimeDiscoveryFilePath(options);
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;

    let url = typeof parsed.url === 'string' && parsed.url.trim() ? parsed.url.trim() : undefined;
    const port = typeof parsed.port === 'number' && Number.isFinite(parsed.port) ? parsed.port : undefined;
    if (!url && port) {
      url = `http://127.0.0.1:${port}/mcp`;
    }

    return {
      filePath,
      ...(url ? { url } : {}),
      ...(port ? { port } : {}),
      ...(typeof parsed.bearerToken === 'string' && parsed.bearerToken.trim()
        ? { bearerToken: parsed.bearerToken.trim() }
        : {}),
      ...(typeof parsed.exePath === 'string' && parsed.exePath.trim()
        ? { exePath: parsed.exePath.trim() }
        : {}),
      ...(typeof parsed.bridgePath === 'string' && parsed.bridgePath.trim()
        ? { bridgePath: parsed.bridgePath.trim() }
        : {}),
      ...(typeof parsed.pid === 'number' ? { pid: parsed.pid } : {}),
      ...(typeof parsed.updatedAt === 'number' ? { updatedAt: parsed.updatedAt } : {})
    };
  } catch {
    return null;
  }
}

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.round(parsed);
}

function readFlagValue(argv, index, flag) {
  const arg = argv[index];
  if (arg === flag) {
    if (index + 1 < argv.length) {
      return { matched: true, value: argv[index + 1], nextIndex: index + 1 };
    }
    return { matched: true, value: undefined, nextIndex: index };
  }
  const prefix = `${flag}=`;
  if (arg.startsWith(prefix)) {
    return { matched: true, value: arg.slice(prefix.length), nextIndex: index };
  }
  return { matched: false };
}

export function parseBridgeCliArgs(argv = [], env = process.env) {
  const envUrl = env['NEEMO_MCP_URL']?.trim() || undefined;
  const envToken = env['NEEMO_MCP_TOKEN']?.trim() || undefined;
  const envClient = env['NEEMO_MCP_CLIENT']?.trim() || undefined;
  const envExe = env['NEEMO_EXE']?.trim() || undefined;
  const envRuntimeFile = env['NEEMO_MCP_RUNTIME_FILE']?.trim() || undefined;
  const envTimeout = parsePositiveInt(env['NEEMO_MCP_STARTUP_TIMEOUT_MS'], DEFAULT_STARTUP_TIMEOUT_MS);

  let explicitUrl = envUrl;
  let explicitToken = envToken;
  let clientName = envClient;
  let exePath = envExe;
  let runtimeFile = envRuntimeFile;
  let autoDiscover = true;
  let forceAutoDiscover = false;
  let autoStart = true;
  let startupTimeoutMs = envTimeout;
  let action = 'stdio';
  let toolName = undefined;
  let toolArgsRaw = undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    const urlFlag = readFlagValue(argv, i, '--url');
    if (urlFlag.matched) {
      i = urlFlag.nextIndex;
      if (urlFlag.value !== undefined && urlFlag.value.trim()) {
        explicitUrl = urlFlag.value.trim();
      }
      continue;
    }

    const tokenFlag = readFlagValue(argv, i, '--token');
    if (tokenFlag.matched) {
      i = tokenFlag.nextIndex;
      if (tokenFlag.value !== undefined) {
        explicitToken = tokenFlag.value.trim() || undefined;
      }
      continue;
    }

    const clientFlag = readFlagValue(argv, i, '--client');
    if (clientFlag.matched) {
      i = clientFlag.nextIndex;
      if (clientFlag.value !== undefined && clientFlag.value.trim()) {
        clientName = clientFlag.value.trim();
      }
      continue;
    }

    const exeFlag = readFlagValue(argv, i, '--exe');
    if (exeFlag.matched) {
      i = exeFlag.nextIndex;
      if (exeFlag.value !== undefined && exeFlag.value.trim()) {
        exePath = exeFlag.value.trim();
      }
      continue;
    }

    const rtFlag = readFlagValue(argv, i, '--runtime-file');
    if (rtFlag.matched) {
      i = rtFlag.nextIndex;
      if (rtFlag.value !== undefined && rtFlag.value.trim()) {
        runtimeFile = rtFlag.value.trim();
      }
      continue;
    }

    const timeoutFlag = readFlagValue(argv, i, '--startup-timeout');
    if (timeoutFlag.matched) {
      i = timeoutFlag.nextIndex;
      startupTimeoutMs = parsePositiveInt(timeoutFlag.value, startupTimeoutMs);
      continue;
    }

    const callFlag = readFlagValue(argv, i, '--call');
    if (callFlag.matched) {
      i = callFlag.nextIndex;
      action = 'call';
      toolName = callFlag.value?.trim() || undefined;
      continue;
    }

    const argsFlag = readFlagValue(argv, i, '--args');
    if (argsFlag.matched) {
      i = argsFlag.nextIndex;
      toolArgsRaw = argsFlag.value;
      continue;
    }

    if (arg === '--auto-discover') {
      autoDiscover = true;
      forceAutoDiscover = true;
    } else if (arg === '--no-auto-discover' || arg === '--no-autodiscover') {
      autoDiscover = false;
      forceAutoDiscover = false;
    } else if (arg === '--no-autostart' || arg === '--no-auto-start') {
      autoStart = false;
    } else if (arg === '--autostart' || arg === '--auto-start') {
      autoStart = true;
    } else if (arg === '--status') {
      action = 'status';
    } else if (arg === '--list-tools') {
      action = 'list-tools';
    } else if (arg === '--help' || arg === '-h') {
      action = 'help';
    }
  }

  return {
    url: explicitUrl ?? DEFAULT_MCP_URL,
    token: explicitToken,
    clientName,
    explicitUrl,
    explicitToken,
    exePath,
    runtimeFile,
    autoDiscover,
    forceAutoDiscover,
    autoStart,
    startupTimeoutMs,
    action,
    toolName,
    toolArgsRaw
  };
}

export function resolveNeemoExecutablePath(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const pathImpl = getPathImpl(platform);
  const fileExists = options.fileExists ?? defaultFileExists;
  const homeDir = options.homeDir?.trim() || env['USERPROFILE']?.trim() || env['HOME']?.trim() || os.homedir();
  const localAppData =
    options.localAppData?.trim() ||
    env['LOCALAPPDATA']?.trim() ||
    pathImpl.join(homeDir, 'AppData', 'Local');

  const explicitExe = options.explicitExe?.trim() || env['NEEMO_EXE']?.trim();
  if (explicitExe) {
    return {
      exePath: explicitExe,
      source: 'explicit',
      exists: fileExists(explicitExe),
      searched: [explicitExe]
    };
  }

  const searched = [];
  const runtimeExe = options.runtimeExePath?.trim();
  if (runtimeExe) {
    searched.push(runtimeExe);
    if (fileExists(runtimeExe)) {
      return { exePath: runtimeExe, source: 'runtime', exists: true, searched };
    }
  }

  const execPath = options.processExecPath ?? process.execPath;
  if (execPath && /^neemo(\.exe)?$/i.test(pathImpl.basename(execPath))) {
    searched.push(execPath);
    if (fileExists(execPath)) {
      return { exePath: execPath, source: 'process', exists: true, searched };
    }
  }

  const candidates =
    platform === 'win32'
      ? [
          pathImpl.join(localAppData, 'Programs', 'Neemo', 'Neemo.exe'),
          pathImpl.join(env['ProgramFiles']?.trim() || 'C:\\Program Files', 'Neemo', 'Neemo.exe'),
          pathImpl.join(env['ProgramFiles(x86)']?.trim() || 'C:\\Program Files (x86)', 'Neemo', 'Neemo.exe')
        ]
      : platform === 'darwin'
        ? [
            '/Applications/Neemo.app/Contents/MacOS/Neemo',
            pathImpl.join(homeDir, 'Applications', 'Neemo.app', 'Contents', 'MacOS', 'Neemo')
          ]
        : ['/usr/bin/neemo', '/usr/local/bin/neemo', '/opt/Neemo/neemo'];

  for (const candidate of candidates) {
    searched.push(candidate);
    if (fileExists(candidate)) {
      return { exePath: candidate, source: 'default-install', exists: true, searched };
    }
  }

  return { exePath: undefined, source: 'none', exists: false, searched };
}

export function resolveBridgeRuntimeConfig(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const parsed = options.parsedArgs ?? parseBridgeCliArgs(options.argv ?? [], env);

  const autoDiscover = options.autoDiscover ?? parsed.autoDiscover ?? true;
  const forceAutoDiscover = options.forceAutoDiscover ?? parsed.forceAutoDiscover ?? false;
  const autoStart = options.autoStart ?? parsed.autoStart ?? true;
  const startupTimeoutMs = options.startupTimeoutMs ?? parsed.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;

  const runtimeFilePath = resolveRuntimeDiscoveryFilePath({
    env,
    platform,
    homeDir: options.homeDir,
    localAppData: options.localAppData,
    stateDir: options.stateDir,
    runtimeFilePath: options.runtimeFilePath ?? parsed.runtimeFile
  });

  const runtimeState = autoDiscover
    ? readRuntimeDiscoveryFile({
        env,
        platform,
        homeDir: options.homeDir,
        localAppData: options.localAppData,
        stateDir: options.stateDir,
        runtimeFilePath
      })
    : null;

  const explicitUrl = options.url?.trim() || parsed.explicitUrl;
  const explicitToken =
    options.token !== undefined
      ? options.token?.trim() || undefined
      : parsed.explicitToken;

  let url = DEFAULT_MCP_URL;
  let urlSource = 'default';
  if (explicitUrl) {
    url = explicitUrl;
    urlSource = 'explicit';
  } else if (runtimeState?.url) {
    url = runtimeState.url;
    urlSource = 'runtime';
  }

  let token = undefined;
  let tokenSource = 'none';
  if (explicitToken) {
    token = explicitToken;
    tokenSource = 'explicit';
  } else if (runtimeState?.bearerToken) {
    token = runtimeState.bearerToken;
    tokenSource = 'runtime';
  }

  const exeInfo = resolveNeemoExecutablePath({
    explicitExe: options.exePath ?? parsed.exePath,
    runtimeExePath: runtimeState?.exePath,
    processExecPath: options.processExecPath,
    fileExists: options.fileExists,
    env,
    platform,
    homeDir: options.homeDir,
    localAppData: options.localAppData
  });

  return {
    url,
    token,
    clientName: options.clientName ?? parsed.clientName ?? 'Stdio Bridge Client',
    exePath: exeInfo.exePath,
    exeExists: exeInfo.exists,
    exeSearched: exeInfo.searched,
    runtimeFilePath,
    runtimeState,
    urlSource,
    tokenSource,
    exeSource: exeInfo.source,
    urlForced: Boolean(explicitUrl),
    tokenForced: Boolean(explicitToken),
    autoDiscover,
    forceAutoDiscover,
    autoStart,
    startupTimeoutMs,
    action: parsed.action,
    toolName: parsed.toolName,
    toolArgsRaw: parsed.toolArgsRaw
  };
}

export function probeTcpPort(host, port, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS) {
  return new Promise(resolve => {
    let settled = false;
    const socket = net.createConnection({ host, port });
    const done = result => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function extractRpcBodyFromResponseText(contentType, bodyText) {
  const ct = (contentType ?? '').toLowerCase();
  if (ct.includes('text/event-stream')) {
    const dataLines = bodyText
      .split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim())
      .filter(Boolean);
    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(dataLines[i]);
      } catch {
        // continue
      }
    }
    return null;
  }
  const trimmed = bodyText.trim();
  if (!trimmed) return null;
  return JSON.parse(trimmed);
}

async function deleteSessionBestEffort(targetUrl, sessionId, bearerToken, fetchImpl) {
  if (!sessionId) return;
  try {
    const headers = { 'Mcp-Session-Id': sessionId };
    if (bearerToken) headers['Authorization'] = `Bearer ${bearerToken}`;
    await fetchImpl(targetUrl, { method: 'DELETE', headers });
  } catch {
    // ignore cleanup failure
  }
}

export async function probeMcpEndpoint(config, hooks = {}) {
  const timeoutMs = hooks.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const fetchImpl = hooks.fetchImpl ?? fetch;

  let parsedUrl;
  try {
    parsedUrl = new URL(config.url);
  } catch {
    return {
      ok: false,
      status: 'error',
      error: `Invalid Neemo MCP URL: "${config.url}"`
    };
  }

  const host = parsedUrl.hostname.replace(/^\[|\]$/g, '') || '127.0.0.1';
  const port = parsedUrl.port ? Number(parsedUrl.port) : parsedUrl.protocol === 'https:' ? 443 : 80;

  if (hooks.probeTcp || !hooks.fetchImpl) {
    const tcpFn = hooks.probeTcp ?? probeTcpPort;
    const tcpOpen = await tcpFn(host, port, Math.min(timeoutMs, 1_000));
    if (!tcpOpen) {
      return {
        ok: false,
        status: 'unreachable',
        error: `TCP port ${host}:${port} is not listening`
      };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': MCP_VERSION_2026,
      'X-MCP-Client': config.clientName ?? 'Stdio Bridge Client'
    };
    if (config.token) headers['Authorization'] = `Bearer ${config.token}`;

    const response = await fetchImpl(config.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'neemo-bridge-probe',
        method: 'initialize',
        params: {
          protocolVersion: MCP_VERSION_2026,
          clientInfo: { name: config.clientName ?? 'Stdio Bridge Client' }
        }
      }),
      signal: controller.signal
    });

    if (response.status === 401) {
      return {
        ok: false,
        status: 'unauthorized',
        httpStatus: 401,
        error: `Neemo MCP HTTP server returned 401 Unauthorized at ${config.url}. Check or update the Bearer token in ${SETTINGS_HINT}.`
      };
    }

    const rawText = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        status: 'error',
        httpStatus: response.status,
        error: `Neemo MCP server returned HTTP ${response.status}: ${rawText}`
      };
    }

    let parsedJson = null;
    try {
      parsedJson = extractRpcBodyFromResponseText(response.headers.get('content-type'), rawText);
    } catch {
      return {
        ok: false,
        status: 'error',
        httpStatus: response.status,
        error: `Invalid JSON response from Neemo MCP server at ${config.url}`
      };
    }

    if (parsedJson?.error) {
      return {
        ok: false,
        status: 'error',
        httpStatus: response.status,
        error: parsedJson.error.message || 'MCP initialize probe failed'
      };
    }

    const sessionId = response.headers.get('mcp-session-id') ?? undefined;
    if (hooks.cleanupProbeSession !== false && sessionId) {
      await deleteSessionBestEffort(config.url, sessionId, config.token, fetchImpl);
    }

    return {
      ok: true,
      status: 'ready',
      httpStatus: response.status,
      protocolVersion: parsedJson?.result?.protocolVersion ?? MCP_VERSION_2026,
      serverInfo: parsedJson?.result?.serverInfo,
      ...(hooks.cleanupProbeSession === false && sessionId ? { sessionId } : {})
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 'unreachable',
      error: msg
    };
  } finally {
    clearTimeout(timer);
  }
}

export function isNeemoProcessRunning(options = {}) {
  const platform = options.platform ?? process.platform;
  return new Promise(resolve => {
    if (platform === 'win32') {
      execFile(
        'tasklist',
        ['/FI', 'IMAGENAME eq Neemo.exe', '/NH', '/FO', 'CSV'],
        { windowsHide: true, timeout: 3_000 },
        (err, stdout) => {
          if (err || typeof stdout !== 'string') {
            resolve(false);
            return;
          }
          resolve(stdout.toLowerCase().includes('neemo.exe'));
        }
      );
      return;
    }

    const cmd = 'pgrep';
    const args = platform === 'darwin' ? ['-x', 'Neemo'] : ['-x', 'neemo'];
    execFile(cmd, args, { timeout: 3_000 }, err => {
      resolve(!err);
    });
  });
}

function defaultLaunchNeemo(exePath) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(exePath, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.once('error', err => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.unref();
    // Yield one tick so synchronous/immediate ENOENT errors surface before returning.
    setImmediate(() => {
      if (!settled) {
        settled = true;
        resolve();
      }
    });
  });
}

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function refreshConfigFromRuntime(currentConfig, resolveOptions) {
  if (!currentConfig.autoDiscover) return currentConfig;
  const runtimeState = readRuntimeDiscoveryFile({
    env: resolveOptions.env ?? process.env,
    platform: resolveOptions.platform ?? process.platform,
    homeDir: resolveOptions.homeDir,
    localAppData: resolveOptions.localAppData,
    stateDir: resolveOptions.stateDir,
    runtimeFilePath: currentConfig.runtimeFilePath
  });
  if (!runtimeState) return currentConfig;

  const canReplaceUrl = !currentConfig.urlForced || currentConfig.forceAutoDiscover;
  const canReplaceToken = !currentConfig.tokenForced || currentConfig.forceAutoDiscover;
  const nextUrl = canReplaceUrl && runtimeState.url ? runtimeState.url : currentConfig.url;
  const nextToken = canReplaceToken ? runtimeState.bearerToken : currentConfig.token;

  return {
    ...currentConfig,
    url: nextUrl,
    token: nextToken,
    runtimeState,
    urlSource: canReplaceUrl && runtimeState.url ? 'runtime' : currentConfig.urlSource,
    tokenSource: canReplaceToken ? (runtimeState.bearerToken ? 'runtime' : 'none') : currentConfig.tokenSource
  };
}

export async function ensureNeemoMcpReady(options = {}) {
  const resolveOpts = {
    argv: options.argv,
    parsedArgs: options.parsedArgs,
    env: options.env,
    platform: options.platform,
    homeDir: options.homeDir,
    localAppData: options.localAppData,
    stateDir: options.stateDir,
    runtimeFilePath: options.runtimeFilePath,
    url: options.url,
    token: options.token,
    clientName: options.clientName,
    exePath: options.exePath,
    processExecPath: options.processExecPath,
    fileExists: options.fileExists,
    autoDiscover: options.autoDiscover,
    forceAutoDiscover: options.forceAutoDiscover,
    autoStart: options.autoStart,
    startupTimeoutMs: options.startupTimeoutMs
  };

  let config = options.config ?? resolveBridgeRuntimeConfig(resolveOpts);
  const probeFn = options.probeEndpoint ?? (cfg => probeMcpEndpoint(cfg, options));
  const checkRunningFn = options.isNeemoRunning ?? (() => isNeemoProcessRunning({ platform: options.platform }));
  const launchFn = options.launchNeemo ?? defaultLaunchNeemo;
  const sleep = options.sleep ?? sleepMs;
  const now = options.now ?? Date.now;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const logStderr = options.stderr ?? process.stderr;

  const tryProbeWithAutoRefresh = async cfg => {
    let activeConfig = cfg;
    let probe = await probeFn(activeConfig);
    if ((probe.status === 'unauthorized' || probe.status === 'unreachable') && activeConfig.autoDiscover) {
      const refreshed = refreshConfigFromRuntime(activeConfig, resolveOpts);
      if (refreshed.url !== activeConfig.url || refreshed.token !== activeConfig.token) {
        activeConfig = refreshed;
        probe = await probeFn(activeConfig);
      }
    }
    return { config: activeConfig, probe };
  };

  const initial = await tryProbeWithAutoRefresh(config);
  config = initial.config;
  let probe = initial.probe;

  if (probe.ok) {
    return {
      ok: true,
      url: config.url,
      bearerToken: config.token,
      exePath: config.exePath,
      autoStarted: false,
      protocolVersion: probe.protocolVersion,
      serverInfo: probe.serverInfo,
      sessionId: probe.sessionId,
      config
    };
  }

  if (probe.status === 'unauthorized') {
    throw new NeemoBridgeError(
      'NEEMO_MCP_UNAUTHORIZED',
      probe.error || `Neemo MCP authentication failed (401). Update your token in ${SETTINGS_HINT}.`,
      { url: config.url }
    );
  }

  if (!config.autoStart) {
    throw new NeemoBridgeError(
      'NEEMO_MCP_UNREACHABLE',
      `Cannot reach Neemo MCP server at ${config.url} (${probe.error ?? 'unreachable'}). Start the Neemo desktop application or omit --no-autostart.`,
      { url: config.url }
    );
  }

  let autoStarted = false;
  const alreadyRunning = await checkRunningFn();
  if (!alreadyRunning) {
    if (!config.exePath || !config.exeExists) {
      const tried = config.exeSearched?.length ? ` Searched: ${config.exeSearched.join(', ')}` : '';
      throw new NeemoBridgeError(
        'NEEMO_EXE_NOT_FOUND',
        `Neemo is not running and Neemo executable was not found.${tried} Pass --exe <path> or set NEEMO_EXE.`,
        { searched: config.exeSearched }
      );
    }

    try {
      logStderr?.write?.(`[neemo-mcp-bridge] Launching Neemo (${config.exePath})...\n`);
    } catch {
      // ignore stderr write failures
    }
    try {
      await launchFn(config.exePath);
      autoStarted = true;
    } catch (err) {
      throw new NeemoBridgeError(
        'NEEMO_LAUNCH_FAILED',
        `Failed to launch Neemo at "${config.exePath}": ${err instanceof Error ? err.message : String(err)}`,
        { exePath: config.exePath }
      );
    }
  }

  const deadline = now() + config.startupTimeoutMs;
  let lastError = probe.error;

  while (now() <= deadline) {
    await sleep(pollIntervalMs);
    if (config.autoDiscover) {
      config = refreshConfigFromRuntime(config, resolveOpts);
    }
    const attempt = await tryProbeWithAutoRefresh(config);
    config = attempt.config;
    probe = attempt.probe;

    if (probe.ok) {
      return {
        ok: true,
        url: config.url,
        bearerToken: config.token,
        exePath: config.exePath,
        autoStarted,
        protocolVersion: probe.protocolVersion,
        serverInfo: probe.serverInfo,
        sessionId: probe.sessionId,
        config
      };
    }

    if (probe.status === 'unauthorized') {
      throw new NeemoBridgeError(
        'NEEMO_MCP_UNAUTHORIZED',
        probe.error || `Neemo MCP authentication failed (401). Check ${SETTINGS_HINT}.`,
        { url: config.url }
      );
    }

    lastError = probe.error;
  }

  const runningHint = alreadyRunning
    ? `Neemo appears to be running, but its MCP server at ${config.url} did not respond within ${config.startupTimeoutMs}ms. Check ${SETTINGS_HINT} to ensure the MCP server is enabled.`
    : `Timed out after ${config.startupTimeoutMs}ms waiting for Neemo MCP server at ${config.url} (${lastError ?? 'no response'}).`;

  throw new NeemoBridgeError('NEEMO_STARTUP_TIMEOUT', runningHint, {
    url: config.url,
    timeoutMs: config.startupTimeoutMs
  });
}

export class NeemoMcpStdioBridge {
  constructor(options) {
    this.targetUrl = options.targetUrl;
    this.bearerToken = options.bearerToken;
    this.clientName = options.clientName ?? 'Stdio Bridge Client';
    this.input = options.input ?? process.stdin;
    this.output = options.output ?? process.stdout;
    this.stderr = options.stderr ?? process.stderr;
    this.autoDiscover = options.autoDiscover ?? false;
    this.forceAutoDiscover = options.forceAutoDiscover ?? false;
    this.urlForced = options.urlForced ?? false;
    this.tokenForced = options.tokenForced ?? false;
    this.runtimeFilePath = options.runtimeFilePath;
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.homeDir = options.homeDir;
    this.localAppData = options.localAppData;
    this.stateDir = options.stateDir;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.ensureReadyFn = options.ensureReady ?? null;

    this.sessionId = null;
    this.protocolVersion = MCP_VERSION_2026;
    this.buffer = '';
    this.active = false;
    this.initInFlight = null;
    this.ensureInFlight = null;
    this.onData = this.handleData.bind(this);
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.input.setEncoding('utf8');
    this.input.on('data', this.onData);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.input.off('data', this.onData);
  }

  handleData(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) void this.forwardLine(trimmed);
    }
  }

  refreshFromRuntime() {
    if (!this.autoDiscover) return false;
    const runtime = readRuntimeDiscoveryFile({
      env: this.env,
      platform: this.platform,
      homeDir: this.homeDir,
      localAppData: this.localAppData,
      stateDir: this.stateDir,
      runtimeFilePath: this.runtimeFilePath
    });
    if (!runtime) return false;

    let changed = false;
    if (runtime.url && (!this.urlForced || this.forceAutoDiscover) && runtime.url !== this.targetUrl) {
      this.targetUrl = runtime.url;
      changed = true;
    }
    if ((!this.tokenForced || this.forceAutoDiscover) && runtime.bearerToken !== this.bearerToken) {
      this.bearerToken = runtime.bearerToken;
      changed = true;
    }
    if (changed) {
      this.sessionId = null;
    }
    return changed;
  }

  async runEnsureReadySerialized() {
    if (!this.ensureReadyFn) return null;
    if (!this.ensureInFlight) {
      this.ensureInFlight = (async () => {
        try {
          const ready = await this.ensureReadyFn();
          if (ready?.url && (!this.urlForced || this.forceAutoDiscover)) {
            this.targetUrl = ready.url;
          }
          if ((!this.tokenForced || this.forceAutoDiscover) && ready?.bearerToken !== this.bearerToken) {
            this.bearerToken = ready.bearerToken;
          }
          this.sessionId = null;
          return ready;
        } finally {
          this.ensureInFlight = null;
        }
      })();
    }
    return await this.ensureInFlight;
  }

  async postJsonRpc(rawLine) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': this.protocolVersion,
      'X-MCP-Client': this.clientName
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    if (this.bearerToken) headers['Authorization'] = `Bearer ${this.bearerToken}`;

    return await this.fetchImpl(this.targetUrl, {
      method: 'POST',
      headers,
      body: rawLine
    });
  }

  writeJsonRpcError(id, code, message) {
    this.output.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: id ?? null,
        error: { code, message }
      })}\n`
    );
  }

  async handleHttpResponse(response, parsed) {
    const returnedSessionId = response.headers.get('mcp-session-id');
    if (returnedSessionId) this.sessionId = returnedSessionId;
    const returnedProto = response.headers.get('mcp-protocol-version');
    if (returnedProto) this.protocolVersion = returnedProto;

    if (response.status === 202 || parsed?.id === undefined) return;

    const text = await response.text();
    if (!response.ok) {
      if (response.status === 401) {
        const authMsg = `Neemo MCP HTTP server returned 401 Unauthorized at ${this.targetUrl}. Check or update the Bearer token in ${SETTINGS_HINT}.`;
        try {
          this.stderr?.write?.(`[neemo-mcp-bridge] ${authMsg}\n`);
        } catch {
          // ignore
        }
        this.writeJsonRpcError(parsed.id ?? null, -32000, authMsg);
        return;
      }
      this.writeJsonRpcError(
        parsed.id ?? null,
        -32000,
        `Neemo MCP HTTP server returned HTTP ${response.status}: ${text}`
      );
      return;
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/event-stream')) {
      const dataLines = text
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trim())
        .filter(Boolean);
      for (const dataLine of dataLines) {
        await this.writeOutputLine(dataLine);
      }
      return;
    }

    const singleLine = (text.includes('\n') || text.includes('\r') ? text.replace(/\r?\n/g, ' ') : text).trim();
    if (singleLine) {
      await this.writeOutputLine(singleLine);
    }
  }

  async writeOutputLine(line) {
    const chunk = line.endsWith('\n') ? line : `${line}\n`;
    const canContinue = this.output.write(chunk);
    if (!canContinue && typeof this.output.once === 'function') {
      await new Promise(resolve => {
        let timer;
        const done = () => {
          if (timer) clearTimeout(timer);
          this.output.off?.('drain', done);
          this.output.off?.('close', done);
          resolve();
        };
        this.output.once('drain', done);
        this.output.once('close', done);
        timer = setTimeout(done, 5000);
        timer.unref?.();
      });
    }
  }

  async postWithAutoRecovery(rawLine) {
    try {
      let response = await this.postJsonRpc(rawLine);
      if (response.status === 401 && this.autoDiscover && this.refreshFromRuntime()) {
        response = await this.postJsonRpc(rawLine);
      }
      return response;
    } catch (error) {
      let finalError = error;

      if (this.autoDiscover && this.refreshFromRuntime()) {
        try {
          let retried = await this.postJsonRpc(rawLine);
          if (retried.status === 401 && this.refreshFromRuntime()) {
            retried = await this.postJsonRpc(rawLine);
          }
          return retried;
        } catch (retryErr) {
          finalError = retryErr;
        }
      }

      if (this.ensureReadyFn) {
        try {
          await this.runEnsureReadySerialized();
          return await this.postJsonRpc(rawLine);
        } catch (relaunchErr) {
          finalError = relaunchErr;
        }
      }

      throw finalError;
    }
  }

  async forwardLine(rawLine) {
    let parsed = null;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      this.writeJsonRpcError(null, -32700, 'Parse error in stdio bridge input');
      return;
    }

    if (parsed?.method !== 'initialize' && this.initInFlight) {
      await this.initInFlight.catch(() => undefined);
    }

    const executeForward = async () => {
      try {
        const response = await this.postWithAutoRecovery(rawLine);
        await this.handleHttpResponse(response, parsed);
      } catch (error) {
        if (parsed?.id === undefined) return;
        const msg = error instanceof Error ? error.message : String(error);
        this.writeJsonRpcError(
          parsed.id ?? null,
          -32001,
          `Cannot reach running Neemo MCP server at ${this.targetUrl} (${msg}). Ensure the Neemo desktop application is open or check ${SETTINGS_HINT}.`
        );
      }
    };

    if (parsed?.method === 'initialize') {
      const p = executeForward();
      this.initInFlight = p;
      try {
        await p;
      } finally {
        if (this.initInFlight === p) this.initInFlight = null;
      }
      return;
    }

    await executeForward();
  }
}

async function sendRpcJson(config, method, params, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': MCP_VERSION_2026,
    'X-MCP-Client': config.clientName ?? 'Neemo MCP CLI'
  };
  if (config.token) headers['Authorization'] = `Bearer ${config.token}`;
  if (options.sessionId) headers['Mcp-Session-Id'] = options.sessionId;

  const response = await fetchImpl(config.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: options.id ?? `cli-${Date.now()}`,
      method,
      params
    })
  });

  const text = await response.text();
  if (!response.ok) {
    if (response.status === 401) {
      throw new NeemoBridgeError(
        'NEEMO_MCP_UNAUTHORIZED',
        `Neemo MCP HTTP server returned 401 Unauthorized. Check or update the Bearer token in ${SETTINGS_HINT}.`
      );
    }
    throw new NeemoBridgeError('NEEMO_HTTP_ERROR', `HTTP ${response.status} from ${config.url}: ${text}`);
  }

  const parsed = extractRpcBodyFromResponseText(response.headers.get('content-type'), text);
  if (!parsed) {
    throw new NeemoBridgeError('NEEMO_INVALID_RESPONSE', `Empty or invalid JSON-RPC response from ${config.url}`);
  }
  if (parsed.error) {
    throw new NeemoBridgeError(
      'NEEMO_RPC_ERROR',
      parsed.error.message || `MCP RPC error ${parsed.error.code}`,
      parsed.error
    );
  }
  return parsed.result;
}

function formatToolCallOutput(result) {
  if (!result || typeof result !== 'object') {
    return JSON.stringify(result, null, 2);
  }
  const content = Array.isArray(result.content) ? result.content : [];
  const hasImage = content.some(item => item?.type === 'image');

  if (result.structuredContent !== undefined && !hasImage) {
    return JSON.stringify(result.structuredContent, null, 2);
  }
  if (content.length === 1 && content[0]?.type === 'text' && typeof content[0].text === 'string') {
    const text = content[0].text;
    try {
      const parsed = JSON.parse(text);
      return JSON.stringify(parsed, null, 2);
    } catch {
      return text;
    }
  }
  return JSON.stringify(result, null, 2);
}

function formatHelpText() {
  return [
    'Usage: neemo-mcp-bridge [options]',
    '',
    'Modes:',
    '  (default)                      Run MCP stdio-to-HTTP bridge (auto-launches Neemo)',
    '  --status                       Ensure Neemo is running and print MCP status JSON',
    '  --list-tools                   Ensure Neemo is running and print available tools JSON',
    '  --call <tool> [--args <json>]  Ensure Neemo is running and invoke an MCP tool',
    '',
    'Options:',
    '  --url <url>                    Override Neemo MCP endpoint URL',
    '  --token <token>                Override Bearer auth token',
    '  --client <name>                Client display name (shown in Neemo activity)',
    '  --exe <path>                   Explicit path to Neemo executable',
    '  --runtime-file <path>          Override mcp-runtime.json discovery file path',
    '  --startup-timeout <ms>         Auto-launch readiness timeout (default: 60000)',
    '  --auto-discover                Force live refresh from mcp-runtime.json on 401/ECONNREFUSED',
    '  --no-auto-discover             Disable reading mcp-runtime.json',
    '  --no-autostart                 Do not launch Neemo automatically if unreachable',
    '  -h, --help                     Show this help'
  ].join('\n');
}

export async function runCliAction(options = {}) {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const fetchImpl = options.fetchImpl ?? fetch;

  const parsed = options.parsedArgs ?? parseBridgeCliArgs(options.argv ?? [], options.env ?? process.env);
  if (parsed.action === 'help') {
    const out = `${formatHelpText()}\n`;
    stdout.write(out);
    return { exitCode: 0, stdout: out };
  }

  let parsedToolArgs = {};
  if (parsed.action === 'call') {
    if (!parsed.toolName) {
      const msg = 'Missing tool name for --call <toolName>.';
      stderr.write(`${msg}\n`);
      return { exitCode: 1, error: msg };
    }
    if (parsed.toolArgsRaw !== undefined && parsed.toolArgsRaw.trim() !== '') {
      let decoded;
      try {
        decoded = JSON.parse(parsed.toolArgsRaw);
      } catch (err) {
        const msg = `Invalid JSON passed to --args: ${err instanceof Error ? err.message : String(err)}`;
        stderr.write(`${msg}\n`);
        return { exitCode: 1, error: msg };
      }
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
        const msg = '--args must decode to a JSON object.';
        stderr.write(`${msg}\n`);
        return { exitCode: 1, error: msg };
      }
      parsedToolArgs = decoded;
    }
  }

  const config = options.config ?? resolveBridgeRuntimeConfig({ ...options, parsedArgs: parsed });

  try {
    const ready = await ensureNeemoMcpReady({
      ...options,
      config,
      parsedArgs: parsed,
      cleanupProbeSession: false
    });
    const liveConfig = ready.config ?? config;
    const sessionId = ready.sessionId;

    try {
      if (parsed.action === 'status') {
        let health = null;
        try {
          const healthUrl = new URL('/health', liveConfig.url).toString();
          const healthHeaders = liveConfig.token ? { Authorization: `Bearer ${liveConfig.token}` } : {};
          const healthRes = await fetchImpl(healthUrl, { method: 'GET', headers: healthHeaders });
          if (healthRes.ok) {
            health = await healthRes.json();
          }
        } catch {
          // /health is optional if custom mock only serves POST /mcp
        }

        const listResult = await sendRpcJson(liveConfig, 'tools/list', {}, { fetchImpl, sessionId });
        const tools = Array.isArray(listResult?.tools) ? listResult.tools : [];
        const payload = {
          ok: true,
          running: true,
          service: health?.service ?? ready.serverInfo?.name ?? 'neemo-mcp',
          url: liveConfig.url,
          host: health?.host ?? new URL(liveConfig.url).hostname,
          port: health?.port ?? (Number(new URL(liveConfig.url).port) || 3848),
          activeSessions: health?.activeSessions ?? 0,
          toolCount: tools.length,
          autoStarted: ready.autoStarted,
          protocolVersion: ready.protocolVersion,
          ...(ready.serverInfo ? { serverInfo: ready.serverInfo } : {})
        };
        const out = `${JSON.stringify(payload, null, 2)}\n`;
        stdout.write(out);
        return { exitCode: 0, data: payload, stdout: out };
      }

      if (parsed.action === 'list-tools') {
        const listResult = await sendRpcJson(liveConfig, 'tools/list', {}, { fetchImpl, sessionId });
        const tools = Array.isArray(listResult?.tools) ? listResult.tools : [];
        const payload = { count: tools.length, tools };
        const out = `${JSON.stringify(payload, null, 2)}\n`;
        stdout.write(out);
        return { exitCode: 0, data: payload, stdout: out };
      }

      if (parsed.action === 'call') {
        const callResult = await sendRpcJson(
          liveConfig,
          'tools/call',
          { name: parsed.toolName, arguments: parsedToolArgs },
          { fetchImpl, sessionId }
        );
        const formatted = `${formatToolCallOutput(callResult)}\n`;
        stdout.write(formatted);
        const exitCode = callResult?.isError ? 1 : 0;
        return { exitCode, data: callResult, stdout: formatted };
      }
    } finally {
      if (sessionId) {
        await deleteSessionBestEffort(liveConfig.url, sessionId, liveConfig.token, fetchImpl);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    stderr.write(`${msg}\n`);
    return { exitCode: 1, error: msg };
  }

  return { exitCode: 0 };
}

function writeEarlyErrorsAndExit(lines, err) {
  const code = err?.code === 'NEEMO_MCP_UNAUTHORIZED' ? -32000 : -32001;
  const message = err instanceof Error ? err.message : String(err);
  let pendingStdout = false;

  for (const raw of lines) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.id !== undefined) {
        pendingStdout = true;
        process.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            error: { code, message }
          })}\n`
        );
      }
    } catch {
      // ignore unparseable line on abort
    }
  }

  const done = () => process.exit(1);
  process.stderr.write(`[neemo-mcp-bridge] ${message}\n`, () => {
    if (pendingStdout) {
      process.stdout.write('', done);
    } else {
      done();
    }
  });
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  try {
    const entryReal = fs.realpathSync(path.resolve(process.argv[1]));
    const selfReal = fs.realpathSync(fileURLToPath(import.meta.url));
    if (process.platform === 'win32') {
      return entryReal.toLowerCase() === selfReal.toLowerCase();
    }
    return entryReal === selfReal;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
}

async function main() {
  const parsed = parseBridgeCliArgs(process.argv.slice(2), process.env);
  if (parsed.action !== 'stdio') {
    const result = await runCliAction({ parsedArgs: parsed });
    process.exitCode = result.exitCode;
    return;
  }

  let config = resolveBridgeRuntimeConfig({ parsedArgs: parsed });
  const earlyLines = [];
  let earlyTail = '';
  let bridge = null;

  if (config.autoStart) {
    process.stdin.setEncoding('utf8');
    const onEarlyData = chunk => {
      earlyTail += chunk;
      const parts = earlyTail.split(/\r?\n/);
      earlyTail = parts.pop() ?? '';
      for (const part of parts) {
        const trimmed = part.trim();
        if (trimmed) earlyLines.push(trimmed);
      }
    };
    process.stdin.on('data', onEarlyData);

    try {
      const ready = await ensureNeemoMcpReady({
        parsedArgs: parsed,
        config,
        cleanupProbeSession: true
      });
      if (ready.config) config = ready.config;
    } catch (err) {
      process.stdin.off('data', onEarlyData);
      process.stdin.pause();
      if (earlyTail.trim()) earlyLines.push(earlyTail.trim());
      writeEarlyErrorsAndExit(earlyLines, err instanceof Error ? err : new Error(String(err)));
      return;
    }

    process.stdin.off('data', onEarlyData);
  }

  bridge = new NeemoMcpStdioBridge({
    targetUrl: config.url,
    bearerToken: config.token,
    clientName: config.clientName,
    autoDiscover: config.autoDiscover,
    forceAutoDiscover: config.forceAutoDiscover,
    urlForced: config.urlForced,
    tokenForced: config.tokenForced,
    runtimeFilePath: config.runtimeFilePath,
    ensureReady: config.autoStart
      ? () =>
          ensureNeemoMcpReady({
            parsedArgs: parsed,
            cleanupProbeSession: true
          })
      : null
  });
  if (earlyTail) bridge.buffer = earlyTail;
  bridge.start();
  for (const line of earlyLines) {
    void bridge.forwardLine(line);
  }
}

if (isMainEntry()) {
  void main();
}
