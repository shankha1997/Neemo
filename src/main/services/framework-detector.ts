import fs from 'fs';
import path from 'path';
import {
  SupportedFramework,
  RuntimeType,
  PackageManager
} from '../../shared/types';
import { DEFAULT_FRAMEWORK_PORTS } from '../../shared/constants';
import { kestrelHttpPort, readKestrelEndpoints } from '../adapters/dotnet-project';

/** Parse JSON written by any editor: .NET tooling often saves files with a UTF-8 BOM. */
function parseJsonFile(text: string): any {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}


export interface FrameworkDetectionResult {
  framework: SupportedFramework;
  technology: string;
  runtime: RuntimeType;
  packageManager: PackageManager;
  availableScripts: Record<string, string>;
  defaultScript: string;
  configuredPort: number;
  description?: string;
}

export class FrameworkDetector {
  /**
   * Detect framework, runtime, package manager, and configured port for a given directory.
   */
  public static async detect(projectDir: string): Promise<FrameworkDetectionResult> {
    const pkgJsonPath = path.join(projectDir, 'package.json');
    const angularJsonPath = path.join(projectDir, 'angular.json');
    const viteConfigTs = path.join(projectDir, 'vite.config.ts');
    const viteConfigJs = path.join(projectDir, 'vite.config.js');
    const nextConfigJs = path.join(projectDir, 'next.config.js');
    const nextConfigMjs = path.join(projectDir, 'next.config.mjs');
    const ionicConfigJson = path.join(projectDir, 'ionic.config.json');
    const nestCliJson = path.join(projectDir, 'nest-cli.json');
    const managePy = path.join(projectDir, 'manage.py');
    const pomXml = path.join(projectDir, 'pom.xml');
    const buildGradle = path.join(projectDir, 'build.gradle');

    // 1. Check for .NET projects (*.csproj)
    const csprojFiles = await this.findFilesWithExtension(projectDir, '.csproj', 2);
    if (csprojFiles.length > 0) {
      return this.detectDotnetProject(projectDir, csprojFiles[0]);
    }

    // 2. Check for Python projects
    if (fs.existsSync(managePy)) {
      return this.detectDjangoProject(projectDir);
    }
    const pyprojectToml = path.join(projectDir, 'pyproject.toml');
    const reqsTxt = path.join(projectDir, 'requirements.txt');
    if (fs.existsSync(pyprojectToml) || fs.existsSync(reqsTxt)) {
      const pythonResult = await this.detectGenericPython(projectDir);
      if (pythonResult) return pythonResult;
    }

    // 3. Check for Java projects
    if (fs.existsSync(pomXml) || fs.existsSync(buildGradle)) {
      return this.detectJavaProject(projectDir, fs.existsSync(pomXml) ? 'maven' : 'gradle');
    }

    // 4. Check for Node / JavaScript / TypeScript projects
    if (fs.existsSync(pkgJsonPath)) {
      try {
        const pkgContent = parseJsonFile(await fs.promises.readFile(pkgJsonPath, 'utf-8'));
        const scripts: Record<string, string> = pkgContent.scripts || {};
        const deps = { ...pkgContent.dependencies, ...pkgContent.devDependencies };
        const pm = await this.detectNodePackageManager(projectDir);

        // React Native
        if (deps['react-native'] || fs.existsSync(path.join(projectDir, 'android'))) {
          return {
            framework: 'react-native',
            technology: 'React Native (Mobile)',
            runtime: 'node',
            packageManager: pm,
            availableScripts: scripts,
            defaultScript: this.resolveDefaultScript(scripts, ['start', 'android', 'dev']),
            configuredPort: this.extractPortFromScripts(scripts) || 8081,
            description: pkgContent.description
          };
        }

        // Next.js
        if (deps['next'] || fs.existsSync(nextConfigJs) || fs.existsSync(nextConfigMjs)) {
          const port = this.extractPortFromScripts(scripts) || 3000;
          return {
            framework: 'nextjs',
            technology: 'Next.js (React)',
            runtime: 'node',
            packageManager: pm,
            availableScripts: scripts,
            defaultScript: this.resolveDefaultScript(scripts, ['dev', 'start']),
            configuredPort: port,
            description: pkgContent.description
          };
        }

        // Angular
        if (deps['@angular/core'] || fs.existsSync(angularJsonPath)) {
          const port = await this.extractAngularPort(projectDir, angularJsonPath) ||
                       this.extractPortFromScripts(scripts) || 4200;
          return {
            framework: 'angular',
            technology: 'Angular (SPA)',
            runtime: 'node',
            packageManager: pm,
            availableScripts: scripts,
            defaultScript: this.resolveDefaultScript(scripts, ['start', 'serve', 'dev']),
            configuredPort: port,
            description: pkgContent.description
          };
        }

        // Ionic
        if (deps['@ionic/angular'] || deps['@ionic/react'] || deps['@ionic/vue'] || fs.existsSync(ionicConfigJson)) {
          return {
            framework: 'ionic',
            technology: 'Ionic Framework',
            runtime: 'node',
            packageManager: pm,
            availableScripts: scripts,
            defaultScript: this.resolveDefaultScript(scripts, ['start', 'serve', 'dev']),
            configuredPort: this.extractPortFromScripts(scripts) || 8100,
            description: pkgContent.description
          };
        }

        // Vite (standalone, Vue, React, or Svelte)
        if (deps['vite'] || fs.existsSync(viteConfigTs) || fs.existsSync(viteConfigJs)) {
          const port = await this.extractVitePort(projectDir) ||
                       this.extractPortFromScripts(scripts) || 5173;
          const tech = deps['vue'] ? 'Vue.js (Vite)' : deps['react'] ? 'React (Vite)' : 'Vite Application';
          return {
            framework: 'vite',
            technology: tech,
            runtime: 'node',
            packageManager: pm,
            availableScripts: scripts,
            defaultScript: this.resolveDefaultScript(scripts, ['dev', 'start']),
            configuredPort: port,
            description: pkgContent.description
          };
        }

        // NestJS
        if (deps['@nestjs/core'] || fs.existsSync(nestCliJson)) {
          return {
            framework: 'nestjs',
            technology: 'NestJS Backend API',
            runtime: 'node',
            packageManager: pm,
            availableScripts: scripts,
            defaultScript: this.resolveDefaultScript(scripts, ['start:dev', 'start', 'dev']),
            configuredPort: this.extractPortFromScripts(scripts) || 3000,
            description: pkgContent.description
          };
        }

        // Vue (CLI / Webpack)
        if (deps['vue'] || deps['@vue/cli-service']) {
          return {
            framework: 'vue',
            technology: 'Vue.js',
            runtime: 'node',
            packageManager: pm,
            availableScripts: scripts,
            defaultScript: this.resolveDefaultScript(scripts, ['serve', 'dev', 'start']),
            configuredPort: this.extractPortFromScripts(scripts) || 8080,
            description: pkgContent.description
          };
        }

        // Standard React
        if (deps['react']) {
          return {
            framework: 'react',
            technology: 'React Application',
            runtime: 'node',
            packageManager: pm,
            availableScripts: scripts,
            defaultScript: this.resolveDefaultScript(scripts, ['start', 'dev']),
            configuredPort: this.extractPortFromEnv(projectDir) || this.extractPortFromScripts(scripts) || 3000,
            description: pkgContent.description
          };
        }

        // Express / Node.js
        if (deps['express']) {
          return {
            framework: 'express',
            technology: 'Express.js REST API',
            runtime: 'node',
            packageManager: pm,
            availableScripts: scripts,
            defaultScript: this.resolveDefaultScript(scripts, ['dev', 'start', 'server']),
            configuredPort: this.extractPortFromEnv(projectDir) || this.extractPortFromScripts(scripts) || 3000,
            description: pkgContent.description
          };
        }

        // Generic Node.js project
        return {
          framework: 'nodejs',
          technology: 'Node.js Application',
          runtime: 'node',
          packageManager: pm,
          availableScripts: scripts,
          defaultScript: this.resolveDefaultScript(scripts, ['start', 'dev', 'run']),
          configuredPort: this.extractPortFromEnv(projectDir) || this.extractPortFromScripts(scripts) || 3000,
          description: pkgContent.description
        };
      } catch (err) {
        // Fallback for corrupted package.json
      }
    }

    // Default fallback
    return {
      framework: 'unknown',
      technology: 'Generic / Custom Project',
      runtime: 'unknown',
      packageManager: 'none',
      availableScripts: {},
      defaultScript: '',
      configuredPort: 3000
    };
  }

  private static async detectDotnetProject(projectDir: string, csprojPath: string): Promise<FrameworkDetectionResult> {
    const csprojName = path.basename(csprojPath, '.csproj');
    let configuredPort: number | null = null;
    const fallbackPorts: number[] = [];

    // 1. Search for launchSettings.json in candidate locations
    const candidateLaunchPaths = [
      path.join(projectDir, 'Properties', 'launchSettings.json'),
      path.join(projectDir, 'properties', 'launchsettings.json'),
      path.join(path.dirname(csprojPath), 'Properties', 'launchSettings.json'),
      path.join(path.dirname(csprojPath), 'properties', 'launchsettings.json')
    ];

    const discoveredLaunchFiles = await this.findFilesNamed(projectDir, 'launchSettings.json', 3);
    for (const f of discoveredLaunchFiles) {
      if (!candidateLaunchPaths.includes(f)) {
        candidateLaunchPaths.push(f);
      }
    }

    // 0. Kestrel endpoints in appsettings win over launchSettings.json and --urls at run
    //    time, so they are the port the app really uses.
    configuredPort = kestrelHttpPort(readKestrelEndpoints(path.dirname(csprojPath))) || kestrelHttpPort(readKestrelEndpoints(projectDir));

    for (const launchPath of configuredPort ? [] : candidateLaunchPaths) {
      if (fs.existsSync(launchPath)) {
        try {
          const content = parseJsonFile(await fs.promises.readFile(launchPath, 'utf-8'));
          const profiles = content.profiles || {};

          // Check profiles with commandName "Project" first, then any other profiles
          const profileEntries = Object.entries(profiles) as [string, any][];
          const projectProfiles = profileEntries.filter(([_, p]) => p && (p.commandName === 'Project' || !p.commandName));
          const searchProfiles = projectProfiles.length > 0 ? projectProfiles : profileEntries;

          for (const [_, p] of searchProfiles) {
            if (p && typeof p.applicationUrl === 'string') {
              const urls = p.applicationUrl.split(';').map((u: string) => u.trim());
              let httpPort: number | null = null;
              let httpsPort: number | null = null;

              for (const u of urls) {
                const httpMatch = u.match(/^http:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\*):(\d+)/i);
                if (httpMatch && httpMatch[1]) {
                  httpPort = parseInt(httpMatch[1], 10);
                }
                const httpsMatch = u.match(/^https:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\*):(\d+)/i);
                if (httpsMatch && httpsMatch[1]) {
                  httpsPort = parseInt(httpsMatch[1], 10);
                }
              }

              if (httpPort && !configuredPort) {
                configuredPort = httpPort;
                if (httpsPort && !fallbackPorts.includes(httpsPort)) {
                  fallbackPorts.push(httpsPort);
                }
                break;
              } else if (httpsPort && !configuredPort) {
                configuredPort = httpsPort;
                break;
              }
            }
          }

          // Fallback to IIS Express in launchSettings if Project profiles didn't specify applicationUrl
          if (!configuredPort && content.iisSettings?.iisExpress?.applicationUrl) {
            const match = content.iisSettings.iisExpress.applicationUrl.match(/:(\d+)/);
            if (match && match[1]) {
              configuredPort = parseInt(match[1], 10);
            }
          }

          if (configuredPort) break;
        } catch (err) {
          console.warn(`[FrameworkDetector] Failed to parse ${launchPath}:`, err);
        }
      }
    }

    // 2. Check appsettings.Development.json and appsettings.json for Kestrel/Urls
    if (!configuredPort) {
      const appSettingsCandidates = [
        path.join(projectDir, 'appsettings.Development.json'),
        path.join(projectDir, 'appsettings.json'),
        path.join(path.dirname(csprojPath), 'appsettings.Development.json'),
        path.join(path.dirname(csprojPath), 'appsettings.json')
      ];

      for (const appPath of appSettingsCandidates) {
        if (fs.existsSync(appPath)) {
          try {
            const content = parseJsonFile(await fs.promises.readFile(appPath, 'utf-8'));
            const urls = content.Urls || content.urls || content.Kestrel?.Endpoints?.Http?.Url;
            if (urls && typeof urls === 'string') {
              const match = urls.match(/:(\d+)/);
              if (match && match[1]) {
                configuredPort = parseInt(match[1], 10);
                break;
              }
            }
          } catch { }
        }
      }
    }

    // Default only if no configuration file specified any port
    if (!configuredPort) {
      configuredPort = 5000;
    }

    return {
      framework: 'dotnet',
      technology: `.NET Core / ASP.NET (${csprojName})`,
      runtime: 'dotnet',
      packageManager: 'dotnet',
      availableScripts: {
        run: 'dotnet run',
        watch: 'dotnet watch run',
        build: 'dotnet build'
      },
      defaultScript: 'run',
      configuredPort
    };
  }

  private static detectDjangoProject(projectDir: string): FrameworkDetectionResult {
    return {
      framework: 'python-django',
      technology: 'Python Django Framework',
      runtime: 'python',
      packageManager: fs.existsSync(path.join(projectDir, 'poetry.lock')) ? 'poetry' : 'pip',
      availableScripts: {
        runserver: 'python manage.py runserver',
        migrate: 'python manage.py migrate'
      },
      defaultScript: 'runserver',
      configuredPort: 8000
    };
  }

  private static async detectGenericPython(projectDir: string): Promise<FrameworkDetectionResult | null> {
    const pm: PackageManager = fs.existsSync(path.join(projectDir, 'poetry.lock')) ? 'poetry' : 'pip';
    const reqPath = path.join(projectDir, 'requirements.txt');
    let reqContent = '';
    if (fs.existsSync(reqPath)) {
      reqContent = await fs.promises.readFile(reqPath, 'utf-8').catch(() => '');
    }

    if (reqContent.includes('fastapi') || fs.existsSync(path.join(projectDir, 'main.py'))) {
      return {
        framework: 'python-fastapi',
        technology: 'FastAPI (Python)',
        runtime: 'python',
        packageManager: pm,
        availableScripts: {
          start: 'uvicorn main:app --reload'
        },
        defaultScript: 'start',
        configuredPort: 8000
      };
    }

    if (reqContent.includes('flask') || fs.existsSync(path.join(projectDir, 'app.py'))) {
      return {
        framework: 'python-flask',
        technology: 'Flask (Python)',
        runtime: 'python',
        packageManager: pm,
        availableScripts: {
          start: 'python -m flask run'
        },
        defaultScript: 'start',
        configuredPort: 5000
      };
    }

    return null;
  }

  private static detectJavaProject(projectDir: string, pm: 'maven' | 'gradle'): FrameworkDetectionResult {
    return {
      framework: 'java-spring',
      technology: `Spring Boot (${pm === 'maven' ? 'Maven' : 'Gradle'})`,
      runtime: 'java',
      packageManager: pm,
      availableScripts: {
        run: pm === 'maven' ? 'mvn spring-boot:run' : './gradlew bootRun',
        build: pm === 'maven' ? 'mvn clean package' : './gradlew build'
      },
      defaultScript: 'run',
      configuredPort: 8080
    };
  }

  private static async detectNodePackageManager(dir: string): Promise<PackageManager> {
    if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
    if (fs.existsSync(path.join(dir, 'yarn.lock'))) return 'yarn';
    if (fs.existsSync(path.join(dir, 'bun.lockb')) || fs.existsSync(path.join(dir, 'bun.lock'))) return 'bun';
    return 'npm';
  }

  private static resolveDefaultScript(scripts: Record<string, string>, candidates: string[]): string {
    for (const c of candidates) {
      if (scripts[c]) return c;
    }
    const keys = Object.keys(scripts);
    return keys.length > 0 ? keys[0] : '';
  }

  private static extractPortFromScripts(scripts: Record<string, string>): number | null {
    for (const cmd of Object.values(scripts)) {
      // Look for --port 3000, -p 3000, PORT=3000
      const match = cmd.match(/(?:--port|-p|\bPORT=)\s*(\d{4,5})/i);
      if (match && match[1]) {
        return parseInt(match[1], 10);
      }
    }
    return null;
  }

  private static extractPortFromEnv(projectDir: string): number | null {
    const envPaths = [path.join(projectDir, '.env'), path.join(projectDir, '.env.local')];
    for (const ep of envPaths) {
      if (fs.existsSync(ep)) {
        try {
          const content = fs.readFileSync(ep, 'utf-8');
          const match = content.match(/^PORT\s*=\s*(\d{4,5})/m);
          if (match && match[1]) {
            return parseInt(match[1], 10);
          }
        } catch { }
      }
    }
    return null;
  }

  private static async extractAngularPort(projectDir: string, angularJsonPath: string): Promise<number | null> {
    if (!fs.existsSync(angularJsonPath)) return null;
    try {
      const content = parseJsonFile(await fs.promises.readFile(angularJsonPath, 'utf-8'));
      const projects = content.projects || {};
      for (const p of Object.values(projects) as any[]) {
        const serveOpt = p?.architect?.serve?.options;
        if (serveOpt && serveOpt.port) {
          return parseInt(serveOpt.port, 10);
        }
      }
    } catch { }
    return null;
  }

  private static async extractVitePort(projectDir: string): Promise<number | null> {
    for (const f of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs']) {
      const fp = path.join(projectDir, f);
      if (fs.existsSync(fp)) {
        try {
          const content = await fs.promises.readFile(fp, 'utf-8');
          const match = content.match(/port\s*:\s*(\d{4,5})/);
          if (match && match[1]) {
            return parseInt(match[1], 10);
          }
        } catch { }
      }
    }
    return null;
  }

  private static async findFilesNamed(dir: string, targetName: string, maxDepth: number): Promise<string[]> {
    const results: string[] = [];
    const lowerTarget = targetName.toLowerCase();
    const walk = async (currentDir: string, depth: number) => {
      if (depth > maxDepth) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);
        if (entry.isFile() && entry.name.toLowerCase() === lowerTarget) {
          results.push(fullPath);
        } else if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'bin' && entry.name !== 'obj' && entry.name !== 'node_modules') {
          await walk(fullPath, depth + 1);
        }
      }
    };
    await walk(dir, 0);
    return results;
  }

  private static async findFilesWithExtension(dir: string, ext: string, maxDepth: number): Promise<string[]> {
    const results: string[] = [];
    const walk = async (currentDir: string, depth: number) => {
      if (depth > maxDepth) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);
        if (entry.isFile() && entry.name.endsWith(ext)) {
          results.push(fullPath);
        } else if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'bin' && entry.name !== 'obj') {
          await walk(fullPath, depth + 1);
        }
      }
    };
    await walk(dir, 0);
    return results;
  }
}
