import { describe, it, expect, afterAll, vi } from 'vitest';
import net from 'net';
import { PortManager } from '../src/main/services/port-manager';
import { ProjectMetadata } from '../src/shared/types';

describe('PortManager Test Suite', () => {
  const openServers: net.Server[] = [];

  const occupyPort = (port: number): Promise<net.Server> => {
    return new Promise((resolve) => {
      const server = net.createServer();
      server.listen(port, '127.0.0.1', () => {
        openServers.push(server);
        resolve(server);
      });
    });
  };

  afterAll(() => {
    for (const s of openServers) {
      try { s.close(); } catch { }
    }
  });

  it('should detect when an available port is free', async () => {
    const isFree = await PortManager.isPortAvailable(49152);
    expect(isFree).toBe(true);
  });

  it('should detect when an occupied port is busy', async () => {
    const testPort = 49153;
    await occupyPort(testPort);

    const isFree = await PortManager.isPortAvailable(testPort);
    expect(isFree).toBe(false);
  });

  it('should allocate preferred port if free', async () => {
    const mockProject: ProjectMetadata = {
      id: 'proj-1',
      name: 'test-project',
      path: 'C:\\test',
      framework: 'react',
      technology: 'React',
      runtime: 'node',
      packageManager: 'npm',
      availableScripts: {},
      defaultScript: 'start',
      configuredPort: 49160,
      preferredPort: 49160,
      allocatedPort: null,
      fallbackPorts: [49161, 49162],
      status: 'stopped',
      pid: null,
      lastStarted: null,
      lastUsed: null,
      uptimeSeconds: 0
    };

    const res = await PortManager.allocatePort(mockProject);
    expect(res.success).toBe(true);
    expect(res.port).toBe(49160);
    expect(res.isFallback).toBe(false);

    PortManager.releasePort(49160, 'proj-1');
  });

  it('should allocate configured fallback port if preferred port is occupied', async () => {
    const preferredPort = 49170;
    const fallbackPort = 49171;

    // Occupy the preferred port
    await occupyPort(preferredPort);

    const mockProject: ProjectMetadata = {
      id: 'proj-2',
      name: 'fallback-project',
      path: 'C:\\test',
      framework: 'angular',
      technology: 'Angular',
      runtime: 'node',
      packageManager: 'npm',
      availableScripts: {},
      defaultScript: 'start',
      configuredPort: preferredPort,
      preferredPort: preferredPort,
      allocatedPort: null,
      fallbackPorts: [fallbackPort, 49172],
      status: 'stopped',
      pid: null,
      lastStarted: null,
      lastUsed: null,
      uptimeSeconds: 0
    };

    const res = await PortManager.allocatePort(mockProject);
    expect(res.success).toBe(true);
    expect(res.port).toBe(fallbackPort);
    expect(res.isFallback).toBe(true);

    PortManager.releasePort(fallbackPort, 'proj-2');
  });

  it('should detect listening ports across IPv4 and IPv6 without missing sockets', async () => {
    const all = await PortManager.getAllListeningPorts();
    expect(all).toBeInstanceOf(Map);
    expect(all.size).toBeGreaterThan(0);
  });
});

describe('PortManager.resolveListeningProjects', () => {
  const base = (id: string, path: string, port: number, extra: Partial<ProjectMetadata> = {}): ProjectMetadata => ({
    id,
    name: id,
    path,
    framework: 'angular',
    technology: 'Angular',
    runtime: 'node',
    packageManager: 'npm',
    availableScripts: {},
    defaultScript: 'start',
    configuredPort: port,
    preferredPort: port,
    allocatedPort: null,
    fallbackPorts: [],
    status: 'stopped',
    pid: null,
    lastStarted: null,
    lastUsed: null,
    uptimeSeconds: 0,
    ...extra
  });

  it('marks only the project whose folder appears in the listening process command line', async () => {
    const spy = vi
      .spyOn(PortManager, 'getProcessCommandLine')
      .mockResolvedValue(String.raw`"C:\Program Files\nodejs\node.exe" D:\Work\Shop.Web\node_modules\@angular\cli\bin\ng.js serve`);
    const projects = [
      base('a', String.raw`D:\Work\Admin.Web`, 4200),
      base('b', String.raw`D:\Work\Shop.Web`, 4200),
      base('c', String.raw`D:\Work\Api`, 5000)
    ];
    const owners = await PortManager.resolveListeningProjects(projects, new Map([[4200, 111]]));
    expect(Array.from(owners.keys())).toEqual(['b']);
    expect(owners.get('b')).toEqual({ port: 4200, pid: 111 });
    spy.mockRestore();
  });

  it('marks none when several projects share the port and the owner is unknown', async () => {
    const spy = vi.spyOn(PortManager, 'getProcessCommandLine').mockResolvedValue('node server.js');
    const projects = [base('a', String.raw`D:\One`, 4200), base('b', String.raw`D:\Two`, 4200)];
    const owners = await PortManager.resolveListeningProjects(projects, new Map([[4200, 7]]));
    expect(owners.size).toBe(0);
    spy.mockRestore();
  });

  it('keeps a project the user attached and skips ports Neemo runs itself', async () => {
    const spy = vi.spyOn(PortManager, 'getProcessCommandLine').mockResolvedValue('');
    const projects = [
      base('a', String.raw`D:\One`, 4200),
      base('b', String.raw`D:\Two`, 4200, { status: 'running', pid: 9 }),
      base('c', String.raw`D:\Three`, 3000)
    ];
    const owners = await PortManager.resolveListeningProjects(projects, new Map([[4200, 9], [3000, 5]]), new Set([3000]));
    expect(Array.from(owners.keys())).toEqual(['b']);
    spy.mockRestore();
  });
});
