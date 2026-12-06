import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { inspectClientToolPermission, installClientToolPermission } from '../src/main/services/mcp/global-permissions';
import { installClientGlobalConfig } from '../src/main/services/mcp/ide-config-generator';

const dirs: string[] = [];
function home(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'neemo-perm-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const opts = (h: string) => ({ homeDir: h, userProfile: h, env: {} });

describe('global tool permissions', () => {
  it('pre-approves Neemo in Claude Code settings.json, keeping other settings', () => {
    const h = home();
    const file = path.join(h, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ model: 'sonnet', permissions: { allow: ['Bash(ls)'], deny: ['Bash(rm)'] } }));

    expect(inspectClientToolPermission('claude-code', opts(h)).status).toBe('missing');
    expect(installClientToolPermission('claude-code', opts(h))).toMatchObject({ status: 'added', changed: true });
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(doc).toEqual({ model: 'sonnet', permissions: { allow: ['Bash(ls)', 'mcp__neemo'], deny: ['Bash(rm)'] } });
    expect(installClientToolPermission('claude-code', opts(h))).toMatchObject({ status: 'present', changed: false });
  });

  it('creates Claude settings when missing, but only edits Cursor CLI config when it exists', () => {
    const h = home();
    expect(installClientToolPermission('claude-code', opts(h)).status).toBe('added');
    expect(installClientToolPermission('cursor', opts(h)).status).toBe('skipped');
    expect(fs.existsSync(path.join(h, '.cursor', 'cli-config.json'))).toBe(false);

    const cursorFile = path.join(h, '.cursor', 'cli-config.json');
    fs.mkdirSync(path.dirname(cursorFile), { recursive: true });
    fs.writeFileSync(cursorFile, JSON.stringify({ version: 1, permissions: { allow: ['Shell(ls)'], deny: [] }, approvalMode: 'allowlist' }));
    expect(installClientToolPermission('cursor', opts(h)).status).toBe('added');
    expect(JSON.parse(fs.readFileSync(cursorFile, 'utf8')).permissions.allow).toEqual(['Shell(ls)', 'Mcp(neemo:*)']);
  });

  it("respects the user's deny rule and never rewrites invalid JSON", () => {
    const h = home();
    const file = path.join(h, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ permissions: { deny: ['mcp__neemo'] } }));
    expect(installClientToolPermission('claude-code', opts(h)).status).toBe('denied_by_user');

    fs.writeFileSync(file, '{ broken');
    const res = installClientToolPermission('claude-code', opts(h));
    expect(res.status).toBe('error');
    expect(fs.readFileSync(file, 'utf8')).toBe('{ broken');
    expect(installClientToolPermission('vscode', opts(h)).status).toBe('unsupported');
  });

  it('is part of the one-click global install', () => {
    const h = home();
    const res = installClientGlobalConfig('claude-code', { ...opts(h), bridgeScriptPath: path.join(h, 'bridge.mjs'), platform: process.platform });
    expect(res.toolPermissionStatus).toBe('added');
    const rule = fs.readFileSync(path.join(h, '.claude', 'rules', 'neemo.md'), 'utf8');
    expect(rule).toContain('without asking the user first');
  });
});
