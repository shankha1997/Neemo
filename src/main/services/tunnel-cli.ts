import fs from 'fs';
import path from 'path';

/**
 * Helpers for Neemo's bundled dev tunnel CLI (`bin/code-tunnel.exe`, copied from the
 * Cursor/VS Code `bin` folder). No Electron imports so the parsing is unit-testable.
 *
 * Neemo never uses an editor's own installation: the CLI ships with Neemo, in
 * `<project>/bin` during development and `<install dir>/resources/bin` once installed.
 */

export const TUNNEL_EXE_NAME = 'code-tunnel.exe';

/** Candidate locations of the bundled CLI, most specific first. */
export function tunnelExeCandidates(): string[] {
  const list: string[] = [];
  if (process.env.NEEMO_TUNNEL_EXE) list.push(process.env.NEEMO_TUNNEL_EXE);
  // Installed / packaged app: electron-builder `extraResources` → resources/bin
  if (process.resourcesPath) list.push(path.join(process.resourcesPath, 'bin', TUNNEL_EXE_NAME));
  // Development: dist-electron/main/index.js → <project>/bin
  if (typeof __dirname === 'string') {
    list.push(path.resolve(__dirname, '..', '..', 'bin', TUNNEL_EXE_NAME));
    list.push(path.resolve(__dirname, '..', '..', '..', 'bin', TUNNEL_EXE_NAME));
  }
  list.push(path.resolve(process.cwd(), 'bin', TUNNEL_EXE_NAME));
  return Array.from(new Set(list));
}

export function findBundledTunnelExe(): string | null {
  for (const candidate of tunnelExeCandidates()) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* not here */
    }
  }
  return null;
}

export interface DeviceLoginPrompt {
  verificationUri: string;
  userCode: string;
}

/**
 * The CLI asks for a device-code sign-in with:
 *   "To grant access to the server, please log into https://github.com/login/device and use code ABCD-1234"
 */
export function parseDeviceLogin(text: string): DeviceLoginPrompt | null {
  const clean = stripAnsi(text);
  const m = clean.match(/log\s*in(?:to)?\s+(https?:\/\/\S+?)[.,]?\s+and\s+(?:use|enter)\s+(?:the\s+)?code\s+([A-Z0-9]{4,}(?:-[A-Z0-9]{4,})?)/i);
  if (m) return { verificationUri: m[1], userCode: m[2].toUpperCase() };
  const uri = clean.match(/https?:\/\/(?:github\.com\/login\/device|microsoft\.com\/devicelogin)\S*/i);
  const code = clean.match(/\bcode[:\s]+([A-Z0-9]{4}-[A-Z0-9]{4})\b/i);
  if (uri && code) return { verificationUri: uri[0].replace(/[.,]$/, ''), userCode: code[1].toUpperCase() };
  return null;
}

/** `port_uri_format: Some("https://abc-{port}.inc1.devtunnels.ms/")` or `{"port_format":"…"}` */
export function parsePortFormat(text: string): string | null {
  const m1 = text.match(/port_uri_format:\s*Some\("([^"]+)"\)/);
  if (m1) return m1[1];
  const m2 = text.match(/"port_format"\s*:\s*"([^"]+)"/);
  return m2 ? m2[1] : null;
}

/** Output of `code-tunnel tunnel user show`. */
export function parseUserShow(text: string): { signedIn: boolean; provider?: string } {
  const clean = stripAnsi(text).trim();
  const m = clean.match(/logged in with provider\s+([^\r\n]+)/i);
  if (m) {
    const provider = redactTunnelSecrets(m[1].trim());
    return { signedIn: true, provider: provider.includes('[REDACTED]') ? 'GitHub' : provider };
  }
  return { signedIn: false };
}

/** Redacts GitHub tokens, Bearer headers, and token query/JSON fields from CLI strings. */
export function redactTunnelSecrets(text: string): string {
  return stripAnsi(text)
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/(\b(?:access_token|refresh_token|client_secret|github_token|oauth_token|token)\b\s*[=:]\s*["']?)([^"'\s&,}]+)/gi, '$1[REDACTED]');
}

/** Lines that mean the CLI cannot sign in or reach the tunnel service. */
export function parseTunnelError(text: string): string | null {
  const clean = stripAnsi(text);
  const m = clean.match(/(?:^|\n)\s*(?:\[[^\]]*\]\s*)*(?:error|Error)[:\s]+([^\r\n]+)/);
  if (!m) return null;
  const msg = redactTunnelSecrets(m[1].trim());
  // Verbose logs mention "error" in harmless places; keep the obvious failures only.
  if (/expired|denied|unauthori[sz]ed|forbidden|limit|failed to|could not|unable to|timed out|refused/i.test(msg) || isNetworkError(msg)) {
    return msg.length > 240 ? `${msg.slice(0, 237)}...` : msg;
  }
  return null;
}

/**
 * True when an error from the CLI means the internet (or the tunnel service) could not be
 * reached, e.g. "failed to lookup tunnel: connection error: error sending request for url (…)".
 * The app then shows its offline screen instead of the raw message.
 */
export function isNetworkError(text: string | null | undefined): boolean {
  if (!text) return false;
  return /connection error|error sending request|dns error|failed to lookup address|no such host|name or service not known|network is unreachable|tcp connect error|connection (?:reset|timed out|closed before)|os error 1100[1-4]|\b(?:ENOTFOUND|ENETUNREACH|EAI_AGAIN)\b/i.test(
    text
  );
}

export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

/** Builds the public URL for a port from the tunnel's `{port}` template. */
export function publicUrlFor(format: string, port: number): string {
  return format.replace('{port}', String(port)).replace(/\/$/, '');
}
