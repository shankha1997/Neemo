import { describe, it, expect } from 'vitest';
import { GenericExecutionAdapter } from '../src/main/adapters/execution-adapter';
import {
  AngularExecutionAdapter,
  NextJsExecutionAdapter,
  ReactExecutionAdapter,
  ViteExecutionAdapter
} from '../src/main/adapters/framework-adapters';
import type { ProjectMetadata } from '../src/shared/types';

function makeProject(overrides: Partial<ProjectMetadata> = {}): ProjectMetadata {
  return {
    id: 'test-id',
    name: 'sample',
    path: 'D:\\Projects\\sample',
    framework: 'angular',
    technology: 'Angular',
    runtime: 'node',
    packageManager: 'npm',
    availableScripts: { start: 'ng serve' },
    defaultScript: 'start',
    configuredPort: 4200,
    preferredPort: 4200,
    allocatedPort: null,
    fallbackPorts: [4300],
    status: 'stopped',
    pid: null,
    lastStarted: null,
    lastUsed: null,
    uptimeSeconds: 0,
    ...overrides
  };
}

describe('Node execution adapters', () => {
  it('uses bare npm with shell:true for Angular, Vite, Next.js, and React', () => {
    const cases = [
      {
        adapter: new AngularExecutionAdapter(),
        project: makeProject({ framework: 'angular', defaultScript: 'start' }),
        port: 4200,
        args: ['run', 'start', '--', '--port=4200']
      },
      {
        adapter: new ViteExecutionAdapter(),
        project: makeProject({ framework: 'vite', defaultScript: '' }),
        port: 5173,
        args: ['run', 'dev', '--', '--port', '5173', '--strictPort']
      },
      {
        adapter: new NextJsExecutionAdapter(),
        project: makeProject({ framework: 'nextjs', defaultScript: 'dev' }),
        port: 3000,
        args: ['run', 'dev', '--', '-p', '3000']
      },
      {
        adapter: new ReactExecutionAdapter(),
        project: makeProject({ framework: 'react', defaultScript: 'start' }),
        port: 3001,
        args: ['run', 'start']
      }
    ];

    for (const c of cases) {
      const spec = c.adapter.buildExecutionSpec(c.project, c.port);
      expect(spec.command).toBe('npm');
      expect(spec.shell).toBe(true);
      expect(spec.args).toEqual(c.args);
      expect(spec.env.PORT).toBe(String(c.port));
    }
  });

  it('uses bare packageManager without .cmd in GenericExecutionAdapter', () => {
    const adapter = new GenericExecutionAdapter();

    for (const pm of ['npm', 'yarn', 'pnpm', 'bun'] as const) {
      const spec = adapter.buildExecutionSpec(makeProject({ framework: 'nodejs', packageManager: pm }), 4500);
      expect(spec.command).toBe(pm);
      expect(spec.shell).toBe(true);
      expect(spec.args).toEqual(['run', 'start', '--', '--port=4500']);
    }

    const fallback = adapter.buildExecutionSpec(makeProject({ framework: 'unknown', packageManager: 'none' }), 4500);
    expect(fallback.command).toBe('npm');
    expect(fallback.shell).toBe(true);
    expect(fallback.args).toEqual(['start']);
  });
});
