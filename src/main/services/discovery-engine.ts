import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { ProjectMetadata, SupportedFramework } from '../../shared/types';
import { DEFAULT_FALLBACK_SEQUENCE, IGNORED_DIRECTORY_NAMES } from '../../shared/constants';
import { FrameworkDetector } from './framework-detector';

export interface ScanProgressCallback {
  (progress: { currentPath: string; discoveredCount: number }): void;
}

const PROJECT_MARKERS = [
  'package.json',
  'angular.json',
  'vite.config.ts',
  'vite.config.js',
  'next.config.js',
  'next.config.mjs',
  'pom.xml',
  'build.gradle',
  'manage.py',
  'pyproject.toml',
  'requirements.txt'
];

/** Folders read or inspected at the same time while scanning. */
const SCAN_CONCURRENCY = 12;

/** Runs async jobs with at most `limit` in flight. Only wrap leaf I/O (never a job that waits for another). */
function createLimiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async function run<T>(job: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>(resolve => queue.push(resolve));
    active++;
    try {
      return await job();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.promises.access(p);
    return true;
  } catch {
    return false;
  }
}

export class DiscoveryEngine {
  /**
   * Scan a root directory recursively to discover development projects.
   *
   * Each folder is read once (asynchronously — the scan never blocks the
   * main process), and sibling folders are read concurrently. Results keep
   * the depth-first order of a sequential walk.
   */
  public static async scan(
    rootDirectory: string,
    maxDepth: number = 4,
    onProgress?: ScanProgressCallback
  ): Promise<ProjectMetadata[]> {
    if (!(await pathExists(rootDirectory))) {
      throw new Error(`Directory not found: ${rootDirectory}`);
    }

    const io = createLimiter(SCAN_CONCURRENCY);
    const discoveredPaths = new Set<string>();
    let discoveredCount = 0;

    const walk = async (currentDir: string, depth: number): Promise<ProjectMetadata[]> => {
      if (depth > maxDepth) return [];

      const baseName = path.basename(currentDir);
      if (IGNORED_DIRECTORY_NAMES.has(baseName) && depth > 0) {
        return [];
      }

      if (onProgress) {
        onProgress({ currentPath: currentDir, discoveredCount });
      }

      let entries: fs.Dirent[] | null = null;
      try {
        entries = await io(() => fs.promises.readdir(currentDir, { withFileTypes: true }));
      } catch {
        entries = null;
      }

      const isProject = entries ? await io(() => this.isProjectDirectory(currentDir, entries!)) : false;

      if (isProject && !discoveredPaths.has(currentDir)) {
        try {
          const project = await io(() => this.createProjectMetadata(currentDir));
          discoveredPaths.add(currentDir);
          discoveredCount++;
          const found = [project];

          // For typical single-repo projects, we don't need to deeply recurse inside their source folders
          // However, we check if this could be a monorepo containing packages or apps
          if (depth < maxDepth) {
            const names = new Set(entries!.map(e => e.name.toLowerCase()));
            const nested = await Promise.all(
              ['packages', 'apps'].filter(n => names.has(n)).map(n => walk(path.join(currentDir, n), depth + 1))
            );
            for (const list of nested) found.push(...list);
          }
          return found;
        } catch (err) {
          console.error(`Failed to inspect project at ${currentDir}:`, err);
        }
      }

      if (!entries) return [];

      const children = entries.filter(
        entry =>
          entry.isDirectory() &&
          !(entry.name.startsWith('.') && entry.name !== '.gemini') &&
          !IGNORED_DIRECTORY_NAMES.has(entry.name)
      );
      const results = await Promise.all(children.map(entry => walk(path.join(currentDir, entry.name), depth + 1)));
      return results.flat();
    };

    return walk(rootDirectory, 0);
  }

  /**
   * Determine if directory contains project markers. Pass the folder's
   * entries when they are already read (the scan does) to skip a re-read.
   */
  public static async isProjectDirectory(dir: string, knownEntries?: fs.Dirent[]): Promise<boolean> {
    let files: string[];
    try {
      files = knownEntries ? knownEntries.map(e => e.name) : await fs.promises.readdir(dir);
    } catch {
      return false;
    }

    // Windows file names are case-insensitive, as the existsSync checks this replaces were.
    const lower = new Set(files.map(f => f.toLowerCase()));
    if (PROJECT_MARKERS.some(marker => lower.has(marker))) return true;

    // Check for *.csproj files - ONLY include runnable projects (Web, Exe, Worker, or with launchSettings.json)
    try {
      const csprojFiles = files.filter(f => f.endsWith('.csproj'));
      if (csprojFiles.length > 0) {
        // 1. Check if launchSettings.json exists (indicating a runnable/debuggable application)
        if (
          (await pathExists(path.join(dir, 'Properties', 'launchSettings.json'))) ||
          (await pathExists(path.join(dir, 'properties', 'launchsettings.json')))
        ) {
          return true;
        }

        // 2. Inspect csproj content
        for (const csproj of csprojFiles) {
          try {
            const content = await fs.promises.readFile(path.join(dir, csproj), 'utf-8');
            // If it is an ASP.NET Web project or Worker service
            if (
              content.includes('Microsoft.NET.Sdk.Web') ||
              content.includes('Microsoft.NET.Sdk.Worker') ||
              content.includes('Microsoft.NET.Sdk.BlazorWebAssembly')
            ) {
              return true;
            }
            // If OutputType is explicitly Exe or WinExe
            if (/<OutputType>\s*(Exe|WinExe)\s*<\/OutputType>/i.test(content)) {
              return true;
            }
          } catch { }
        }

        // It is an internal class library / module layer (Domain, Foundation, Logic, etc.), do NOT treat as a runnable project
        return false;
      }
    } catch { }

    return false;
  }

  /**
   * Construct ProjectMetadata by running the FrameworkDetector on the directory.
   */
  public static async createProjectMetadata(projectPath: string): Promise<ProjectMetadata> {
    const detection = await FrameworkDetector.detect(projectPath);
    const normalizedPath = path.resolve(projectPath);
    const id = this.generateProjectId(normalizedPath);
    const dirName = path.basename(normalizedPath);

    const preferredPort = detection.configuredPort || 3000;
    const fallbackPorts = DEFAULT_FALLBACK_SEQUENCE.map((offset: number) => preferredPort + offset);

    return {
      id,
      name: dirName,
      customDisplayName: undefined,
      path: normalizedPath,
      framework: detection.framework,
      technology: detection.technology,
      runtime: detection.runtime,
      packageManager: detection.packageManager,
      availableScripts: detection.availableScripts,
      defaultScript: detection.defaultScript,
      customCommand: undefined,
      configuredPort: detection.configuredPort,
      preferredPort,
      allocatedPort: null,
      fallbackPorts,
      status: 'stopped',
      pid: null,
      lastStarted: null,
      lastUsed: null,
      uptimeSeconds: 0,
      description: detection.description
    };
  }

  public static generateProjectId(dirPath: string): string {
    return crypto.createHash('sha256').update(path.normalize(dirPath).toLowerCase()).digest('hex').substring(0, 16);
  }
}
