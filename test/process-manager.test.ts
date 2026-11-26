import { describe, it, expect, afterAll } from 'vitest';
import { ProcessManager } from '../src/main/services/process-manager';
import { ProjectMetadata } from '../src/shared/types';
import path from 'path';

describe('ProcessManager Test Suite', () => {
  afterAll(async () => {
    await ProcessManager.stopAll();
  });

  it('should start, track, and cleanly stop a background process', async () => {
    const mockProject: ProjectMetadata = {
      id: 'proc-test-1',
      name: 'node-background-worker',
      path: process.cwd(),
      framework: 'nodejs',
      technology: 'Node.js',
      runtime: 'node',
      packageManager: 'npm',
      availableScripts: {},
      defaultScript: 'start',
      customCommand: 'node -e "setInterval(() => console.log(\'tick\'), 500);"',
      configuredPort: 49200,
      preferredPort: 49200,
      allocatedPort: null,
      fallbackPorts: [49201],
      status: 'stopped',
      pid: null,
      lastStarted: null,
      lastUsed: null,
      uptimeSeconds: 0
    };

    const startRes = await ProcessManager.startProject(mockProject, 49200);
    expect(startRes.success).toBe(true);
    expect(startRes.pid).toBeDefined();
    expect(startRes.pid).toBeGreaterThan(0);
    // Nothing listens on the port, so the project stays "starting" (it only
    // becomes "running" once the port accepts connections).
    expect(mockProject.status).toBe('starting');

    // Wait a brief moment for the process to be tracked
    await new Promise((r) => setTimeout(r, 600));

    expect(ProcessManager.isRunning('proc-test-1')).toBe(true);

    // Stop process
    const stopRes = await ProcessManager.stopProject('proc-test-1');
    expect(stopRes).toBe(true);
    expect(ProcessManager.isRunning('proc-test-1')).toBe(false);
    expect(mockProject.status).toBe('stopped');
    expect(mockProject.pid).toBeNull();
  });
});
