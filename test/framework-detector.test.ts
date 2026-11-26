import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { FrameworkDetector } from '../src/main/services/framework-detector';

describe('FrameworkDetector Test Suite', () => {
  const tempDir = path.join(os.tmpdir(), `projecthub-test-frameworks-${Date.now()}`);

  beforeAll(() => {
    fs.mkdirSync(tempDir, { recursive: true });
  });

  afterAll(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch { }
  });

  it('should accurately detect Next.js framework and port', async () => {
    const dir = path.join(tempDir, 'nextjs-site');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'nextjs-site',
        scripts: { dev: 'next dev -p 3000', start: 'next start' },
        dependencies: { next: '^14.0.0', react: '^18.0.0' }
      })
    );
    fs.writeFileSync(path.join(dir, 'next.config.js'), 'module.exports = {}');

    const result = await FrameworkDetector.detect(dir);
    expect(result.framework).toBe('nextjs');
    expect(result.runtime).toBe('node');
    expect(result.configuredPort).toBe(3000);
    expect(result.defaultScript).toBe('dev');
  });

  it('should accurately detect Angular framework and port from angular.json', async () => {
    const dir = path.join(tempDir, 'angular-app');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'angular-app',
        scripts: { start: 'ng serve' },
        dependencies: { '@angular/core': '^17.0.0' }
      })
    );
    fs.writeFileSync(
      path.join(dir, 'angular.json'),
      JSON.stringify({
        projects: {
          app: {
            architect: {
              serve: {
                options: { port: 4200 }
              }
            }
          }
        }
      })
    );

    const result = await FrameworkDetector.detect(dir);
    expect(result.framework).toBe('angular');
    expect(result.configuredPort).toBe(4200);
    expect(result.defaultScript).toBe('start');
  });

  it('should accurately detect .NET Core Web API with launchSettings.json port', async () => {
    const dir = path.join(tempDir, 'dotnet-api');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'MyService.csproj'), '<Project></Project>');
    const propDir = path.join(dir, 'Properties');
    fs.mkdirSync(propDir, { recursive: true });
    fs.writeFileSync(
      path.join(propDir, 'launchSettings.json'),
      JSON.stringify({
        profiles: {
          MyService: {
            applicationUrl: 'http://localhost:5290;https://localhost:7290'
          }
        }
      })
    );

    const result = await FrameworkDetector.detect(dir);
    expect(result.framework).toBe('dotnet');
    expect(result.runtime).toBe('dotnet');
    expect(result.configuredPort).toBe(5290);
    expect(result.defaultScript).toBe('run');
  });

  it('reads launchSettings.json saved with a UTF-8 BOM (Visual Studio default)', async () => {
    const dir = path.join(tempDir, 'dotnet-bom');
    fs.mkdirSync(path.join(dir, 'Properties'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Bom.Api.csproj'), '<Project></Project>');
    const json = JSON.stringify({ profiles: { http: { commandName: 'Project', applicationUrl: 'http://localhost:5123' } } });
    fs.writeFileSync(path.join(dir, 'Properties', 'launchSettings.json'), '﻿' + json, 'utf8');

    const result = await FrameworkDetector.detect(dir);
    expect(result.framework).toBe('dotnet');
    expect(result.configuredPort).toBe(5123);
  });

  it('should accurately detect Python Django project', async () => {
    const dir = path.join(tempDir, 'django-app');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manage.py'), '#!/usr/bin/env python');

    const result = await FrameworkDetector.detect(dir);
    expect(result.framework).toBe('python-django');
    expect(result.runtime).toBe('python');
    expect(result.configuredPort).toBe(8000);
  });
});
