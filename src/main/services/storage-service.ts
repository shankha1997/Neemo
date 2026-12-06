import fs from 'fs';
import path from 'path';
import os from 'os';
import { AppSettings, ProjectMetadata, ProjectOverrideConfig, ReverseTetherPersistedSession } from '../../shared/types';

interface PersistedState {
  version: number;
  settings: AppSettings;
  projects: ProjectMetadata[];
  reverseTetherSessions?: ReverseTetherPersistedSession[];
}

const DEFAULT_SETTINGS: AppSettings = {
  rootDirectories: [],
  activeRootDirectory: '',
  theme: 'dark',
  autoScanOnStartup: true,
  maxScanDepth: 4,
  portRangeStart: 3000,
  portRangeEnd: 9999,
  defaultForwardMode: 'localhost',
  openBrowserOnStart: true,
  mcpEnabled: true,
  mcpPort: 3848,
  mcpBearerToken: '',
  mcpAlwaysAllowReadOnly: true,
  mcpAllowedTools: [],
  mcpAllowRules: [],
  projectOverrides: {},
  windowBounds: {
    width: 1360,
    height: 860,
    isMaximized: false
  }
};

/** Writes are coalesced: a burst of updates becomes one write this long after the last one. */
const SAVE_DELAY_MS = 300;

export class StorageService {
  private static filePath: string = '';
  private static memoryState: PersistedState | null = null;
  /** Exactly what is on disk (or being written), so identical saves are skipped. */
  private static lastWritten = '';
  private static pendingJson: string | null = null;
  private static saveTimer: ReturnType<typeof setTimeout> | null = null;

  public static initialize(customDir?: string): void {
    // A pending write belongs to the previous location.
    this.flush();
    let baseDir = customDir;
    if (!baseDir) {
      try {
        // Try getting Electron app userData path if in Electron environment
        const { app } = require('electron');
        if (app && app.getPath) {
          baseDir = path.join(app.getPath('userData'), 'ProjectHub');
        }
      } catch { }
    }

    if (!baseDir) {
      baseDir = path.join(os.homedir(), '.projecthub');
    }

    if (!fs.existsSync(baseDir)) {
      try {
        fs.mkdirSync(baseDir, { recursive: true });
      } catch { }
    }

    this.filePath = path.join(baseDir, 'projecthub-state.json');
    this.loadState();
  }

  private static loadState(): void {
    this.lastWritten = '';
    if (!this.filePath) {
      this.memoryState = {
        version: 1,
        settings: { ...DEFAULT_SETTINGS },
        projects: []
      };
      return;
    }

    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        this.lastWritten = raw;
        const reverseTetherSessions: ReverseTetherPersistedSession[] = Array.isArray(parsed.reverseTetherSessions)
          ? parsed.reverseTetherSessions
              .filter(
                (s: any): s is ReverseTetherPersistedSession =>
                  Boolean(
                    s &&
                      typeof s.deviceId === 'string' &&
                      s.deviceId.trim() &&
                      typeof s.port === 'number' &&
                      Number.isFinite(s.port) &&
                      (typeof s.previousProxy === 'string' || s.previousProxy === null)
                  )
              )
              .map((s: ReverseTetherPersistedSession) => ({
                deviceId: s.deviceId,
                port: s.port,
                previousProxy: s.previousProxy,
                startedAt: typeof s.startedAt === 'number' ? s.startedAt : 0
              }))
          : [];
        this.memoryState = {
          version: parsed.version || 1,
          settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
          // RECONCILIATION RULE: Never treat temporary process states as permanent truth
          projects: (parsed.projects || []).map((p: ProjectMetadata) => ({
            ...p,
            status: 'stopped',
            pid: null,
            allocatedPort: null,
            uptimeSeconds: 0,
            errorMessage: undefined
          })),
          ...(reverseTetherSessions.length > 0 ? { reverseTetherSessions } : {})
        };
        return;
      } catch (err) {
        console.error('Failed to parse persisted state, initializing defaults:', err);
      }
    }

    this.memoryState = {
      version: 1,
      settings: { ...DEFAULT_SETTINGS },
      projects: []
    };
    this.saveState();
  }

  private static saveState(): void {
    if (!this.memoryState || !this.filePath) return;

    // Sanitize projects before saving
    const sanitizedProjects: ProjectMetadata[] = this.memoryState.projects.map(p => ({
      ...p,
      status: 'stopped',
      pid: null,
      allocatedPort: null,
      uptimeSeconds: 0
    }));

    const savedTethers = this.memoryState.reverseTetherSessions || [];
    const data: PersistedState = {
      version: this.memoryState.version,
      settings: this.memoryState.settings,
      projects: sanitizedProjects,
      ...(savedTethers.length > 0 ? { reverseTetherSessions: savedTethers } : {})
    };

    const json = JSON.stringify(data, null, 2);
    // Running/stopped changes are sanitized away above, so most status updates
    // produce the same file: don't touch the disk for those.
    if (json === (this.pendingJson ?? this.lastWritten)) return;
    this.pendingJson = json;
    if (!this.saveTimer) {
      this.saveTimer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
      this.saveTimer.unref?.();
    }
  }

  /**
   * Write any pending state now. Runs once per burst of changes (and on
   * re-init / quit); a single small atomic write, so it stays synchronous —
   * no ordering races between overlapping writes.
   */
  public static flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const json = this.pendingJson;
    if (json === null || !this.filePath) return;
    this.pendingJson = null;
    const tempPath = `${this.filePath}.tmp`;
    try {
      fs.writeFileSync(tempPath, json, 'utf-8');
      fs.renameSync(tempPath, this.filePath);
      this.lastWritten = json;
    } catch (err) {
      console.error('Failed to write state file:', err);
    }
  }

  public static getSettings(): AppSettings {
    if (!this.memoryState) this.loadState();
    return { ...this.memoryState!.settings };
  }

  public static updateSettings(partial: Partial<AppSettings>): AppSettings {
    if (!this.memoryState) this.loadState();
    this.memoryState!.settings = { ...this.memoryState!.settings, ...partial };
    this.saveState();
    return { ...this.memoryState!.settings };
  }

  public static getProjects(): ProjectMetadata[] {
    if (!this.memoryState) this.loadState();
    return [...this.memoryState!.projects];
  }

  public static setProjects(projects: ProjectMetadata[]): void {
    if (!this.memoryState) this.loadState();
    this.memoryState!.projects = [...projects];
    this.saveState();
  }

  public static updateProject(project: ProjectMetadata): void {
    if (!this.memoryState) this.loadState();
    const idx = this.memoryState!.projects.findIndex(p => p.id === project.id);
    if (idx !== -1) {
      this.memoryState!.projects[idx] = { ...project };
      this.saveState();
    }
  }

  public static saveProjectOverride(projectId: string, override: ProjectOverrideConfig): void {
    if (!this.memoryState) this.loadState();
    this.memoryState!.settings.projectOverrides[projectId] = {
      ...(this.memoryState!.settings.projectOverrides[projectId] || {}),
      ...override
    };

    // Also update project directly if it exists in state
    const proj = this.memoryState!.projects.find(p => p.id === projectId);
    if (proj) {
      if (override.customDisplayName !== undefined) proj.customDisplayName = override.customDisplayName;
      if (override.isFavorite !== undefined) proj.isFavorite = override.isFavorite;
      if (override.preferredPort !== undefined) proj.preferredPort = override.preferredPort;
      if (override.fallbackPorts !== undefined) proj.fallbackPorts = override.fallbackPorts;
      if (override.customCommand !== undefined) proj.customCommand = override.customCommand;
      if (override.env !== undefined) proj.env = override.env;
      if (override.defaultScript !== undefined) proj.defaultScript = override.defaultScript;
      if (override.deviceRunCommand !== undefined) proj.deviceRunCommand = override.deviceRunCommand;
      if (override.androidPackage !== undefined) proj.androidPackage = override.androidPackage || undefined;
      if (override.mcpAllowedTools !== undefined) proj.mcpAllowedTools = override.mcpAllowedTools;
      if (override.mcpAllowSensitiveData !== undefined) proj.mcpAllowSensitiveData = override.mcpAllowSensitiveData;
    }

    this.saveState();
  }

  public static getReverseTetherSessions(): ReverseTetherPersistedSession[] {
    if (!this.memoryState) this.loadState();
    return (this.memoryState!.reverseTetherSessions || []).map(s => ({ ...s }));
  }

  public static upsertReverseTetherSession(session: ReverseTetherPersistedSession): void {
    if (!this.memoryState) this.loadState();
    const list = (this.memoryState!.reverseTetherSessions || []).filter(s => s.deviceId !== session.deviceId);
    list.push({ ...session });
    this.memoryState!.reverseTetherSessions = list;
    this.saveState();
    // Persist immediately so crash recovery never loses the device's previous proxy.
    this.flush();
  }

  public static removeReverseTetherSession(deviceId: string): void {
    if (!this.memoryState) this.loadState();
    const prev = this.memoryState!.reverseTetherSessions || [];
    const next = prev.filter(s => s.deviceId !== deviceId);
    if (next.length === prev.length) return;
    this.memoryState!.reverseTetherSessions = next;
    this.saveState();
    this.flush();
  }
}
