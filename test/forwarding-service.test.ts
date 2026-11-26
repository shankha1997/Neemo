import { describe, it, expect, afterAll } from 'vitest';
import net from 'net';
import { PortForwardingService } from '../src/main/services/forwarding-service';
import { ProcessManager } from '../src/main/services/process-manager';
import { ProjectMetadata } from '../src/shared/types';

describe('PortForwardingService Test Suite', () => {
  let tcpServer: net.Server | null = null;
  const testListenPort = 49300;

  afterAll(async () => {
    await PortForwardingService.stopAll();
    await ProcessManager.stopAll();
    if (tcpServer) {
      tcpServer.close();
    }
  });

  it('CRITICAL RULE: should reject port forwarding if project is not running', async () => {
    const res = await PortForwardingService.startForwarding('non-running-proj', 'localhost');
    expect(res.success).toBe(false);
    expect(res.error).toContain('not currently running');
  });

  it('CRITICAL RULE: automatically dismantles forwarding when project stops', async () => {
    // 1. Create a dummy listening server on port 49300
    tcpServer = net.createServer((socket) => {
      socket.on('error', () => undefined);
      socket.end('hello');
    });
    await new Promise<void>((resolve) => tcpServer!.listen(testListenPort, '127.0.0.1', resolve));

    // 2. Start a mock project in ProcessManager
    const mockProject: ProjectMetadata = {
      id: 'fwd-test-proj',
      name: 'forward-sample',
      path: process.cwd(),
      framework: 'nodejs',
      technology: 'Node.js',
      runtime: 'node',
      packageManager: 'npm',
      availableScripts: {},
      defaultScript: 'start',
      customCommand: 'node -e "setInterval(() => {}, 1000);"',
      configuredPort: testListenPort,
      preferredPort: testListenPort,
      allocatedPort: null,
      fallbackPorts: [],
      status: 'stopped',
      pid: null,
      lastStarted: null,
      lastUsed: null,
      uptimeSeconds: 0
    };

    await ProcessManager.startProject(mockProject, testListenPort);

    // 3. Start forwarding
    const fwdRes = await PortForwardingService.startForwarding('fwd-test-proj', 'localhost');
    expect(fwdRes.success).toBe(true);
    expect(fwdRes.entry).toBeDefined();
    expect(fwdRes.entry?.isActive).toBe(true);

    // Verify it is registered
    const activeFwd = PortForwardingService.getForward('fwd-test-proj');
    expect(activeFwd?.isActive).toBe(true);

    // 4. Stop project in ProcessManager -> PortForwardingService must auto-dismantle
    await ProcessManager.stopProject('fwd-test-proj');

    // Wait a brief tick for event loop
    await new Promise((r) => setTimeout(r, 200));

    const dismantledFwd = PortForwardingService.getForward('fwd-test-proj');
    expect(dismantledFwd).toBeUndefined();
  });
});
