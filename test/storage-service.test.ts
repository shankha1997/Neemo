import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { StorageService } from '../src/main/services/storage-service';
import { ProjectMetadata } from '../src/shared/types';

describe('StorageService Test Suite', () => {
  const tempDir = path.join(os.tmpdir(), `projecthub-test-storage-${Date.now()}`);

  beforeAll(() => {
    StorageService.initialize(tempDir);
  });

  afterAll(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch { }
  });

  it('should save and retrieve application settings', () => {
    const updated = StorageService.updateSettings({
      activeRootDirectory: 'D:\\TestDev',
      theme: 'dark',
      maxScanDepth: 5
    });

    expect(updated.activeRootDirectory).toBe('D:\\TestDev');
    expect(updated.theme).toBe('dark');
    expect(updated.maxScanDepth).toBe(5);

    const reloaded = StorageService.getSettings();
    expect(reloaded.activeRootDirectory).toBe('D:\\TestDev');
  });

  it('should persist project overrides and sanitize runtime state on reload', () => {
    const mockProjects: ProjectMetadata[] = [
      {
        id: 'p-1',
        name: 'test-app',
        path: 'D:\\TestDev\\test-app',
        framework: 'react',
        technology: 'React',
        runtime: 'node',
        packageManager: 'npm',
        availableScripts: {},
        defaultScript: 'start',
        configuredPort: 3000,
        preferredPort: 3000,
        allocatedPort: 3000,
        fallbackPorts: [3100],
        status: 'running', // temporary running state
        pid: 12345,
        lastStarted: Date.now(),
        lastUsed: Date.now(),
        uptimeSeconds: 120
      }
    ];

    StorageService.setProjects(mockProjects);
    StorageService.saveProjectOverride('p-1', {
      customDisplayName: 'My Production App',
      preferredPort: 3500
    });

    // Re-initialize from the same directory to simulate application restart
    StorageService.initialize(tempDir);

    const reloadedProjects = StorageService.getProjects();
    expect(reloadedProjects.length).toBe(1);

    const proj = reloadedProjects[0];
    expect(proj.customDisplayName).toBe('My Production App');
    expect(proj.preferredPort).toBe(3500);

    // RECONCILIATION RULE: Temporary runtime state must be cleared
    expect(proj.status).toBe('stopped');
    expect(proj.pid).toBeNull();
    expect(proj.allocatedPort).toBeNull();
    expect(proj.uptimeSeconds).toBe(0);
  });
});
