import fs from 'fs';
import path from 'path';

/**
 * Which project file `dotnet run` should use. No Electron imports, unit-tested.
 *
 * `dotnet run` refuses to start in a folder that holds more than one project file
 * ("Specify which project file to use because … contains more than one project
 * file"), which is common: a "Name - Backup.csproj" or "Name - Copy.csproj" left
 * next to the real one, or a test project in the same folder. When there is a
 * choice, Neemo passes `--project <file>` itself.
 */

export const PROJECT_FILE_EXTENSIONS = ['.csproj', '.fsproj', '.vbproj'];

export interface ProjectFileCandidate {
  /** File name, e.g. "Shop.Api.csproj". */
  name: string;
  /** Contents of the file, when it could be read (used to prefer web projects). */
  content?: string;
}

/** Names that mark a leftover copy or a project that is not meant to be run. */
const LEFTOVER = /(?:^|[\s._()-])(?:backup|bak|copy|old|orig|original|temp|tmp)(?:$|[\s._()-])|\(\d+\)/i;
const NOT_RUNNABLE = /(?:^|[._-])(?:tests?|specs?|benchmarks?)(?:$|[._-])/i;

function score(candidate: ProjectFileCandidate, folderName: string): number {
  const base = path.parse(candidate.name).name;
  let s = 0;
  if (base.toLowerCase() === folderName.toLowerCase()) s += 100;
  if (LEFTOVER.test(base)) s -= 1000;
  if (NOT_RUNNABLE.test(base)) s -= 500;
  const content = candidate.content || '';
  if (/Sdk\s*=\s*"Microsoft\.NET\.Sdk\.(?:Web|Worker|BlazorWebAssembly|Razor)"/i.test(content)) s += 50;
  if (/<OutputType>\s*(?:Exe|WinExe)\s*<\/OutputType>/i.test(content)) s += 20;
  if (/<IsTestProject>\s*true\s*<\/IsTestProject>/i.test(content)) s -= 500;
  return s;
}

/**
 * Picks the project to run among several in one folder: one named after the folder,
 * then a web/executable project, never a backup/copy or a test project unless nothing
 * else is left. Ties keep the shortest name. Returns null for an empty list.
 */
export function chooseProjectFile(candidates: ProjectFileCandidate[], folderName: string): string | null {
  const files = candidates.filter(c => PROJECT_FILE_EXTENSIONS.includes(path.extname(c.name).toLowerCase()));
  if (files.length === 0) return null;
  const ranked = files
    .map(c => ({ name: c.name, score: score(c, folderName) }))
    .sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name));
  return ranked[0].name;
}

// ------------------------------------------------------------------ Kestrel endpoints

export interface KestrelEndpoint {
  /** Endpoint name under Kestrel:Endpoints, e.g. "Http". */
  name: string;
  url: string;
}

/** appsettings files allow // and /* *\/ comments and trailing commas; JSON.parse doesn't. */
export function parseJsonc(text: string): any {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      out += c;
    }
  }
  out = out.replace(/,(\s*[}\]])/g, '$1');
  if (out.charCodeAt(0) === 0xfeff) out = out.slice(1);
  return JSON.parse(out);
}

/** Case-insensitive property lookup (.NET configuration keys are case-insensitive). */
function prop(obj: any, key: string): any {
  if (!obj || typeof obj !== 'object') return undefined;
  const k = Object.keys(obj).find(n => n.toLowerCase() === key.toLowerCase());
  return k === undefined ? undefined : obj[k];
}

/** `Kestrel:Endpoints` from one parsed appsettings object. */
export function kestrelEndpointsOf(settings: any): KestrelEndpoint[] {
  const endpoints = prop(prop(settings, 'Kestrel'), 'Endpoints');
  if (!endpoints || typeof endpoints !== 'object') return [];
  const list: KestrelEndpoint[] = [];
  for (const [name, value] of Object.entries(endpoints)) {
    const url = prop(value, 'Url');
    if (typeof url === 'string' && url.trim()) list.push({ name, url: url.trim() });
  }
  return list;
}

/**
 * The Kestrel endpoints the app will use in Development: appsettings.json, with
 * appsettings.Development.json layered on top (same order as ASP.NET Core).
 * Endpoints configured here win over `--urls`, ASPNETCORE_URLS and launchSettings.json.
 */
export function readKestrelEndpoints(dir: string): KestrelEndpoint[] {
  const merged = new Map<string, KestrelEndpoint>();
  for (const file of ['appsettings.json', 'appsettings.Development.json']) {
    try {
      const settings = parseJsonc(fs.readFileSync(path.join(dir, file), 'utf-8'));
      for (const ep of kestrelEndpointsOf(settings)) merged.set(ep.name.toLowerCase(), ep);
    } catch {
      /* missing or unreadable: skip */
    }
  }
  return [...merged.values()];
}

/** Port of the first plain-HTTP endpoint (else the first endpoint), or null. */
export function kestrelHttpPort(endpoints: KestrelEndpoint[]): number | null {
  const pick = endpoints.find(e => /^http:/i.test(e.url)) || endpoints[0];
  const m = pick?.url.match(/:(\d+)(?:\/|$)/);
  return m ? parseInt(m[1], 10) : null;
}

/**
 * Environment variables that move the app's HTTP Kestrel endpoint to `port`.
 * Environment variables override appsettings, so this makes the port Neemo chose (or
 * the one the user picked to avoid a conflict) the one the app really listens on.
 * HTTPS endpoints are left alone (they need a certificate setup Neemo doesn't know).
 */
export function kestrelPortOverride(endpoints: KestrelEndpoint[], port: number): Record<string, string> {
  const env: Record<string, string> = {};
  const http = endpoints.filter(e => /^http:/i.test(e.url));
  for (const ep of http) {
    const host = ep.url.match(/^http:\/\/([^/:]+|\[[^\]]+\])/i)?.[1] || 'localhost';
    env[`Kestrel__Endpoints__${ep.name}__Url`] = `http://${host}:${port}`;
    break; // one endpoint is enough: the first HTTP one
  }
  return env;
}

// ------------------------------------------------------------------ project file

/**
 * The `--project` argument for `dotnet run` in `dir`, or null when plain `dotnet run`
 * works (exactly one project file there). If the folder has none, a single project
 * file one level down (e.g. `src/App/App.csproj` under a solution folder) is used.
 */
export function resolveDotnetRunProject(dir: string): string | null {
  const projectFilesIn = (folder: string): string[] => {
    try {
      return fs
        .readdirSync(folder, { withFileTypes: true })
        .filter(e => e.isFile() && PROJECT_FILE_EXTENSIONS.includes(path.extname(e.name).toLowerCase()))
        .map(e => e.name);
    } catch {
      return [];
    }
  };
  const read = (file: string): string | undefined => {
    try {
      return fs.readFileSync(file, 'utf-8');
    } catch {
      return undefined;
    }
  };

  const here = projectFilesIn(dir);
  if (here.length === 1) return null;
  if (here.length > 1) {
    return chooseProjectFile(
      here.map(name => ({ name, content: read(path.join(dir, name)) })),
      path.basename(dir)
    );
  }

  // No project file in the folder itself: look one level down.
  const below: ProjectFileCandidate[] = [];
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'bin' || e.name === 'obj' || e.name === 'node_modules') continue;
      for (const name of projectFilesIn(path.join(dir, e.name))) {
        const rel = path.join(e.name, name);
        below.push({ name: rel, content: read(path.join(dir, rel)) });
      }
    }
  } catch {
    /* unreadable folder: let dotnet report it */
  }
  if (below.length === 0) return null;
  return chooseProjectFile(below, path.basename(dir));
}
