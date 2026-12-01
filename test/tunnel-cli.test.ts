import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  findBundledTunnelExe,
  parseDeviceLogin,
  parsePortFormat,
  parseTunnelError,
  parseUserShow,
  publicUrlFor,
  redactTunnelSecrets,
  tunnelExeCandidates
} from '../src/main/services/tunnel-cli';

describe('tunnel-cli', () => {
  it('reads the GitHub device-code prompt', () => {
    const out = '[2026-11-14 11:30:01] info To grant access to the server, please log into https://github.com/login/device and use code 3F2A-9B1C\n';
    expect(parseDeviceLogin(out)).toEqual({ verificationUri: 'https://github.com/login/device', userCode: '3F2A-9B1C' });
  });

  it('reads the Microsoft device-code prompt and ANSI-coloured output', () => {
    const out = '\x1b[1mTo grant access to the server, please log into https://microsoft.com/devicelogin and use code ABCD12345\x1b[0m';
    expect(parseDeviceLogin(out)).toEqual({ verificationUri: 'https://microsoft.com/devicelogin', userCode: 'ABCD12345' });
  });

  it('returns null when there is no prompt', () => {
    expect(parseDeviceLogin('[info] Creating tunnel with the name: neemo')).toBeNull();
  });

  it('reads the port URI template in both formats', () => {
    expect(parsePortFormat('port_uri_format: Some("https://abc-{port}.inc1.devtunnels.ms/")')).toBe('https://abc-{port}.inc1.devtunnels.ms/');
    expect(parsePortFormat('{"port_format":"https://x-{port}.euw.devtunnels.ms"}')).toBe('https://x-{port}.euw.devtunnels.ms');
    expect(parsePortFormat('nothing yet')).toBeNull();
    expect(publicUrlFor('https://abc-{port}.inc1.devtunnels.ms/', 4300)).toBe('https://abc-4300.inc1.devtunnels.ms');
  });

  it('reads `tunnel user show`', () => {
    expect(parseUserShow('logged in with provider GitHub Account\n')).toEqual({ signedIn: true, provider: 'GitHub Account' });
    expect(parseUserShow('not logged in\n')).toEqual({ signedIn: false });
  });

  it('keeps only real failures from error lines and redacts GitHub tokens', () => {
    expect(parseTunnelError('error: the device code expired')).toBe('the device code expired');
    expect(parseTunnelError('[trace] error_count=0')).toBeNull();
    const leaked = parseTunnelError('error: failed to connect with token=ghp_1234567890abcdef1234 and Bearer tok_abcdefgh');
    expect(leaked).not.toBeNull();
    expect(leaked).not.toContain('ghp_1234567890abcdef1234');
    expect(leaked).not.toContain('tok_abcdefgh');
    expect(leaked).toContain('[REDACTED]');
    expect(redactTunnelSecrets('github_pat_abcdef1234567890')).toBe('[REDACTED]');
  });

  it('uses only Neemo’s bundled copy of the CLI', () => {
    const candidates = tunnelExeCandidates();
    expect(candidates.every(c => !/cursor|Microsoft VS Code/i.test(c))).toBe(true);
    const bundled = path.resolve(process.cwd(), 'bin', 'code-tunnel.exe');
    if (fs.existsSync(bundled)) expect(findBundledTunnelExe()).toBe(bundled);
  });
});
