import { describe, it, expect, afterAll } from 'vitest';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { PortForwardingService } from '../src/main/services/forwarding-service';
import { ProcessManager } from '../src/main/services/process-manager';
import { ProjectMetadata } from '../src/shared/types';

describe('PortForwardingService Test Suite', () => {
  let tcpServer: net.Server | null = null;
  let tempDir: string | null = null;
  const origTunnelExe = process.env.NEEMO_TUNNEL_EXE;
  const testListenPort = 49300;

  afterAll(async () => {
    await PortForwardingService.stopAll();
    await ProcessManager.stopAll();
    if (origTunnelExe === undefined) delete process.env.NEEMO_TUNNEL_EXE;
    else process.env.NEEMO_TUNNEL_EXE = origTunnelExe;
    if (tcpServer) {
      tcpServer.close();
    }
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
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

  it('public forward returns needsSignIn quickly without blocking 15m, supports sign-in/cancel, and strips tokens', async () => {
    if (!tcpServer) {
      tcpServer = net.createServer((socket) => {
        socket.on('error', () => undefined);
        socket.end('hello');
      });
      await new Promise<void>((resolve) => tcpServer!.listen(testListenPort, '127.0.0.1', resolve));
    }

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neemo-tunnel-test-'));
    const signedInFlag = path.join(tempDir, 'signed-in.flag');
    const mockCli = path.join(tempDir, 'mock-code-tunnel.mjs');
    fs.writeFileSync(
      mockCli,
      `
import fs from 'fs';
const args = process.argv.slice(2);
const signedInFile = ${JSON.stringify(signedInFlag)};
const isSignedIn = () => fs.existsSync(signedInFile);

if (args.includes('show')) {
  console.log(isSignedIn() ? 'logged in with provider GitHub Account' : 'not logged in');
  process.exit(0);
}
if (args.includes('login')) {
  console.log('noise token=ghp_supersecret1234567890');
  console.log('To grant access to the server, please log into https://github.com/login/device and use code ABCD-1234');
  const t = setInterval(() => {
    if (isSignedIn()) {
      clearInterval(t);
      process.exit(0);
    }
  }, 50);
} else if (args.includes('forward-internal')) {
  if (!isSignedIn()) {
    console.log('debug raw line Bearer ghp_secretRawCliToken999999');
    console.log('To grant access to the server, please log into https://github.com/login/device and use code WXYZ-5678');
    setInterval(() => {}, 1000);
  } else {
    console.log('port_uri_format: Some("https://demo-{port}.inc1.devtunnels.ms/")');
    process.stdin.resume();
  }
} else {
  process.exit(0);
}
`,
      'utf8'
    );
    process.env.NEEMO_TUNNEL_EXE = mockCli;

    const publicProject: ProjectMetadata = {
      id: 'fwd-public-proj',
      name: 'public-sample',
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

    await ProcessManager.startProject(publicProject, testListenPort);

    try {
      const started = Date.now();
      const firstAttempt = await PortForwardingService.startForwarding('fwd-public-proj', 'public');
      expect(Date.now() - started).toBeLessThan(5000);
      expect(firstAttempt.success).toBe(false);
      expect(firstAttempt.needsSignIn).toBe(true);
      expect(firstAttempt.verificationUri).toBe('https://github.com/login/device');
      expect(firstAttempt.userCode).toBe('WXYZ-5678');
      expect(JSON.stringify(firstAttempt)).not.toContain('ghp_');
      expect(JSON.stringify(firstAttempt)).not.toContain('debug raw line');

      // Second attempt while pending returns immediately without blocking
      const secondAttempt = await PortForwardingService.startForwarding('fwd-public-proj', 'public');
      expect(secondAttempt.needsSignIn).toBe(true);
      expect(secondAttempt.userCode).toBe('WXYZ-5678');

      // Cancel sign-in clears pending login immediately
      const cancelled = PortForwardingService.cancelTunnelSignIn();
      expect(cancelled.cancelled).toBe(true);
      expect(cancelled.state).toBe('signed-out');
      expect(PortForwardingService.getTunnelStatus().login).toBeUndefined();

      // startTunnelSignIn returns device code promptly without blocking 15m
      const signInStart = await PortForwardingService.startTunnelSignIn();
      expect(signInStart.success).toBe(true);
      expect(signInStart.needsSignIn).toBe(true);
      expect(signInStart.verificationUri).toBe('https://github.com/login/device');
      expect(signInStart.userCode).toBe('ABCD-1234');
      expect(JSON.stringify(signInStart)).not.toContain('ghp_');

      // Complete sign-in in the background
      fs.writeFileSync(signedInFlag, 'ok', 'utf8');
      for (let i = 0; i < 40; i++) {
        if (PortForwardingService.getTunnelStatus().state === 'signed-in') break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(PortForwardingService.getTunnelStatus().state).toBe('signed-in');

      // Now public forward succeeds cleanly
      const activeRes = await PortForwardingService.startForwarding('fwd-public-proj', 'public');
      expect(activeRes.success).toBe(true);
      expect(activeRes.entry?.mode).toBe('public');
      expect(activeRes.entry?.publicUrl).toBe(`https://demo-${testListenPort}.inc1.devtunnels.ms`);
    } finally {
      await PortForwardingService.stopAll();
      await ProcessManager.stopProject('fwd-public-proj');
    }
  });
});
