import fs from 'fs';
import path from 'path';
import type { SupportedIdeClient } from '../../../shared/mirror-types';
import { GlobalInstructionsPathOptions, resolveClaudeConfigDir, resolveClientBaseHome } from './global-instructions';

/**
 * Lets agents call Neemo's MCP tools without asking each time, by adding an
 * allow rule to the client's user-global permission file. Zero Electron
 * dependency, unit-tested.
 *
 * Only clients with a documented file format are touched:
 *  - Claude Code: `~/.claude/settings.json` → permissions.allow "mcp__neemo" (every tool of the server)
 *  - Cursor CLI:  `~/.cursor/cli-config.json` → permissions.allow "Mcp(neemo:*)" (only when the file exists)
 * Cursor's editor, VS Code, Antigravity and Grok keep their approvals in their own UI.
 *
 * A rule the user put in `deny` is respected, and a file that isn't valid JSON is never rewritten.
 */

export interface ToolPermissionResult {
  readonly path?: string;
  readonly status: 'added' | 'present' | 'missing' | 'denied_by_user' | 'unsupported' | 'skipped' | 'error';
  readonly changed: boolean;
  readonly error?: string;
}

interface Target {
  readonly path: string;
  readonly rule: string;
  /** Create the file when it doesn't exist (else the client isn't installed: skip). */
  readonly create: boolean;
}

export function resolveToolPermissionTarget(
  clientId: SupportedIdeClient,
  options?: GlobalInstructionsPathOptions & { serverName?: string }
): Target | null {
  const p = (options?.platform ?? process.platform) === 'win32' ? path.win32 : path.posix;
  const server = options?.serverName ?? 'neemo';
  switch (clientId) {
    case 'claude-code':
      return { path: p.join(resolveClaudeConfigDir(options), 'settings.json'), rule: `mcp__${server}`, create: true };
    case 'cursor':
      return { path: p.join(resolveClientBaseHome(options), '.cursor', 'cli-config.json'), rule: `Mcp(${server}:*)`, create: false };
    default:
      return null;
  }
}

function readJson(file: string): { ok: true; value: Record<string, unknown> | null } | { ok: false; error: string } {
  if (!fs.existsSync(file)) return { ok: true, value: null };
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
    if (!raw.trim()) return { ok: true, value: {} };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: `${file} is not a JSON object` };
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (err) {
    return { ok: false, error: `${file} is not valid JSON (${err instanceof Error ? err.message : String(err)}); left unchanged` };
  }
}

function asStringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

export function inspectClientToolPermission(
  clientId: SupportedIdeClient,
  options?: GlobalInstructionsPathOptions & { serverName?: string }
): ToolPermissionResult {
  const target = resolveToolPermissionTarget(clientId, options);
  if (!target) return { status: 'unsupported', changed: false };
  const read = readJson(target.path);
  if (!read.ok) return { path: target.path, status: 'error', changed: false, error: read.error };
  const perms = (read.value?.['permissions'] ?? {}) as Record<string, unknown>;
  if (asStringList(perms['deny']).includes(target.rule)) return { path: target.path, status: 'denied_by_user', changed: false };
  if (asStringList(perms['allow']).includes(target.rule)) return { path: target.path, status: 'present', changed: false };
  if (read.value === null && !target.create) return { path: target.path, status: 'skipped', changed: false };
  return { path: target.path, status: 'missing', changed: false };
}

/** Adds the allow rule if it's missing. Idempotent; keeps every other setting as it was. */
export function installClientToolPermission(
  clientId: SupportedIdeClient,
  options?: GlobalInstructionsPathOptions & { serverName?: string }
): ToolPermissionResult {
  const target = resolveToolPermissionTarget(clientId, options);
  if (!target) return { status: 'unsupported', changed: false };
  const read = readJson(target.path);
  if (!read.ok) return { path: target.path, status: 'error', changed: false, error: read.error };
  if (read.value === null && !target.create) return { path: target.path, status: 'skipped', changed: false };

  const doc: Record<string, unknown> = read.value ?? {};
  const perms = doc['permissions'] && typeof doc['permissions'] === 'object' && !Array.isArray(doc['permissions'])
    ? (doc['permissions'] as Record<string, unknown>)
    : {};
  if (asStringList(perms['deny']).includes(target.rule)) return { path: target.path, status: 'denied_by_user', changed: false };
  const allow = Array.isArray(perms['allow']) ? (perms['allow'] as unknown[]) : [];
  if (allow.includes(target.rule)) return { path: target.path, status: 'present', changed: false };

  try {
    doc['permissions'] = { ...perms, allow: [...allow, target.rule] };
    fs.mkdirSync(path.dirname(target.path), { recursive: true });
    const tmp = `${target.path}.neemo-tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, target.path); // atomic: a crash can't leave a half-written settings file
    return { path: target.path, status: 'added', changed: true };
  } catch (err) {
    return {
      path: target.path,
      status: 'error',
      changed: false,
      error: `Failed to allow Neemo tools in ${target.path}: ${err instanceof Error ? err.message : String(err)}`
    };
  }
}
