import fs from 'fs';
import path from 'path';
import type { ProjectMetadata } from '../../../shared/types';

export interface RegisteredAndroidApp {
  readonly packageName: string;
  readonly projectId: string;
  readonly allowSensitiveData: boolean;
}

const packageCache = new Map<string, { at: number; packages: string[] }>();
const CACHE_TTL_MS = 15_000;

function readTextSafe(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Pure parser that extracts Android applicationId/package names from common
 * project config files (Capacitor, Expo, Cordova, Gradle, AndroidManifest).
 */
export function extractAndroidPackagesFromTexts(files: {
  readonly capacitorJson?: string | null;
  readonly capacitorScript?: string | null;
  readonly appJson?: string | null;
  readonly configXml?: string | null;
  readonly buildGradle?: string | null;
  readonly manifestXml?: string | null;
  readonly packageJson?: string | null;
}): string[] {
  const found = new Set<string>();
  const add = (pkg: unknown) => {
    if (typeof pkg !== 'string') return;
    const trimmed = pkg.trim();
    if (/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/.test(trimmed)) {
      found.add(trimmed);
    }
  };

  if (files.capacitorJson) {
    try {
      const json = JSON.parse(files.capacitorJson);
      add(json?.appId);
    } catch {
      /* ignore invalid JSON */
    }
  }
  if (files.capacitorScript) {
    const m = /\bappId\s*:\s*['"]([^'"]+)['"]/.exec(files.capacitorScript);
    if (m?.[1]) add(m[1]);
  }
  if (files.appJson) {
    try {
      const json = JSON.parse(files.appJson);
      add(json?.expo?.android?.package);
      add(json?.android?.package);
    } catch {
      /* ignore invalid JSON */
    }
  }
  if (files.configXml) {
    const m = /<widget\b[^>]*\bid\s*=\s*['"]([^'"]+)['"]/i.exec(files.configXml);
    if (m?.[1]) add(m[1]);
  }
  if (files.buildGradle) {
    const re = /\bapplicationId(?:\s*=|\s+)\s*['"]([^'"]+)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(files.buildGradle)) !== null) {
      if (m[1]) add(m[1]);
    }
  }
  if (files.manifestXml) {
    const m = /<manifest\b[^>]*\bpackage\s*=\s*['"]([^'"]+)['"]/i.exec(files.manifestXml);
    if (m?.[1]) add(m[1]);
  }
  if (files.packageJson) {
    try {
      const json = JSON.parse(files.packageJson);
      add(json?.appId);
      add(json?.capacitor?.appId);
    } catch {
      /* ignore */
    }
  }

  return [...found];
}

/**
 * Discovers Android package IDs for a Neemo project (explicit `androidPackage` override
 * plus common Capacitor/Expo/Cordova/Android Gradle/Manifest configs).
 */
export function detectAndroidPackagesForProject(project: ProjectMetadata): readonly string[] {
  const packages = new Set<string>();
  if (project.androidPackage?.trim()) {
    packages.add(project.androidPackage.trim());
  }

  if (project.path) {
    const cached = packageCache.get(project.path);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      for (const p of cached.packages) packages.add(p);
      return [...packages];
    }

    const detected = extractAndroidPackagesFromTexts({
      capacitorJson: readTextSafe(path.join(project.path, 'capacitor.config.json')),
      capacitorScript:
        readTextSafe(path.join(project.path, 'capacitor.config.ts')) ??
        readTextSafe(path.join(project.path, 'capacitor.config.js')),
      appJson: readTextSafe(path.join(project.path, 'app.json')) ?? readTextSafe(path.join(project.path, 'app.config.json')),
      configXml: readTextSafe(path.join(project.path, 'config.xml')),
      buildGradle:
        readTextSafe(path.join(project.path, 'android', 'app', 'build.gradle')) ??
        readTextSafe(path.join(project.path, 'android', 'app', 'build.gradle.kts')),
      manifestXml: readTextSafe(path.join(project.path, 'android', 'app', 'src', 'main', 'AndroidManifest.xml')),
      packageJson: readTextSafe(path.join(project.path, 'package.json'))
    });

    packageCache.set(project.path, { at: Date.now(), packages: detected });
    for (const p of detected) packages.add(p);
  }

  return [...packages];
}

export function buildRegisteredAndroidAppMap(projects: readonly ProjectMetadata[]): Map<string, RegisteredAndroidApp> {
  const map = new Map<string, RegisteredAndroidApp>();
  for (const project of projects) {
    const allowSensitiveData = Boolean(project.mcpAllowSensitiveData);
    for (const pkg of detectAndroidPackagesForProject(project)) {
      const key = pkg.toLowerCase();
      const existing = map.get(key);
      // Explicit androidPackage or allowSensitiveData wins if multiple projects reference same pkg
      if (!existing || project.androidPackage?.toLowerCase() === key) {
        map.set(key, {
          packageName: pkg,
          projectId: project.id,
          allowSensitiveData
        });
      }
    }
  }
  return map;
}

