import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { DiscoveryEngine } from '../src/main/services/discovery-engine';

describe('DiscoveryEngine Test Suite', () => {
  const tempDir = path.join(os.tmpdir(), `projecthub-test-discovery-${Date.now()}`);

  beforeAll(async () => {
    // Set up a mock development root directory with multiple framework structures
    fs.mkdirSync(tempDir, { recursive: true });

    // 1. Mock React / Vite project
    const viteProj = path.join(tempDir, 'frontend-app');
    fs.mkdirSync(viteProj, { recursive: true });
    fs.writeFileSync(
      path.join(viteProj, 'package.json'),
      JSON.stringify({
        name: 'frontend-app',
        scripts: { dev: 'vite --port 5173', build: 'vite build' },
        dependencies: { react: '^18.0.0', vite: '^5.0.0' }
      })
    );
    fs.writeFileSync(path.join(viteProj, 'vite.config.ts'), 'export default {}');

    // 2. Mock .NET API project
    const dotnetProj = path.join(tempDir, 'backend-api');
    fs.mkdirSync(dotnetProj, { recursive: true });
    fs.writeFileSync(path.join(dotnetProj, 'Backend.Api.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>');
    const propsDir = path.join(dotnetProj, 'Properties');
    fs.mkdirSync(propsDir, { recursive: true });
    fs.writeFileSync(
      path.join(propsDir, 'launchSettings.json'),
      JSON.stringify({
        profiles: {
          Backend: {
            applicationUrl: 'http://localhost:5290'
          }
        }
      })
    );

    // 3. Mock Angular project
    const angProj = path.join(tempDir, 'angular-portal');
    fs.mkdirSync(angProj, { recursive: true });
    fs.writeFileSync(
      path.join(angProj, 'package.json'),
      JSON.stringify({
        name: 'angular-portal',
        scripts: { start: 'ng serve' },
        dependencies: { '@angular/core': '^17.0.0' }
      })
    );
    fs.writeFileSync(
      path.join(angProj, 'angular.json'),
      JSON.stringify({
        projects: {
          portal: {
            architect: {
              serve: {
                options: { port: 4200 }
              }
            }
          }
        }
      })
    );

    // 4. Mock ignored .NET class library (must NOT be discovered)
    const classLibDir = path.join(tempDir, 'backend-domain');
    fs.mkdirSync(classLibDir, { recursive: true });
    fs.writeFileSync(path.join(classLibDir, 'Backend.Domain.csproj'), '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>net8.0</TargetFramework>\n  </PropertyGroup>\n</Project>');

    // 5. Mock ignored node_modules directory with inner package.json (must NOT be discovered)
    const nodeModulesDir = path.join(viteProj, 'node_modules', 'some-pkg');
    fs.mkdirSync(nodeModulesDir, { recursive: true });
    fs.writeFileSync(
      path.join(nodeModulesDir, 'package.json'),
      JSON.stringify({ name: 'some-pkg', version: '1.0.0' })
    );
  });

  afterAll(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch { }
  });

  it('should recursively discover development projects and ignore node_modules', async () => {
    const projects = await DiscoveryEngine.scan(tempDir, 4);

    expect(projects).toBeDefined();
    expect(projects.length).toBe(3);

    const names = projects.map(p => p.name);
    expect(names).toContain('frontend-app');
    expect(names).toContain('backend-api');
    expect(names).toContain('angular-portal');
    expect(names).not.toContain('some-pkg');
    expect(names).not.toContain('backend-domain');
  });

  it('should generate stable deterministic IDs for projects', () => {
    const id1 = DiscoveryEngine.generateProjectId('D:\\Dev\\AppOne');
    const id2 = DiscoveryEngine.generateProjectId('D:\\Dev\\AppOne');
    const id3 = DiscoveryEngine.generateProjectId('D:\\Dev\\AppTwo');

    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
    expect(id1.length).toBe(16);
  });
});
