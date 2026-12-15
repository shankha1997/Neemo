import { ProjectMetadata } from '../../shared/types';

export interface CommandExecutionSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  shell?: boolean | string;
}

export interface IFrameworkExecutionAdapter {
  canHandle(project: ProjectMetadata): boolean;
  buildExecutionSpec(project: ProjectMetadata, allocatedPort: number): CommandExecutionSpec;
}

export class AdapterRegistry {
  private static adapters: IFrameworkExecutionAdapter[] = [];

  public static register(adapter: IFrameworkExecutionAdapter): void {
    this.adapters.push(adapter);
  }

  public static getAdapter(project: ProjectMetadata): IFrameworkExecutionAdapter {
    for (const adapter of this.adapters) {
      if (adapter.canHandle(project)) {
        return adapter;
      }
    }
    // Return the fallback generic adapter
    return new GenericExecutionAdapter();
  }
}

export class GenericExecutionAdapter implements IFrameworkExecutionAdapter {
  canHandle(_project: ProjectMetadata): boolean {
    return true;
  }

  buildExecutionSpec(project: ProjectMetadata, allocatedPort: number): CommandExecutionSpec {
    const env: Record<string, string> = {
      ...process.env,
      PORT: allocatedPort.toString(),
      ...(project.env || {})
    };

    if (project.customCommand) {
      const formattedCmd = project.customCommand.replace('{port}', allocatedPort.toString());
      return {
        command: formattedCmd,
        args: [],
        env,
        cwd: project.path,
        shell: true
      };
    }

    if (project.packageManager === 'npm' || project.packageManager === 'yarn' || project.packageManager === 'pnpm' || project.packageManager === 'bun') {
      const script = project.defaultScript || 'start';
      return {
        // Leave off .cmd so Windows cmd.exe resolves both .cmd scripts and .exe shims via PATHEXT.
        command: project.packageManager,
        args: ['run', script, '--', `--port=${allocatedPort}`],
        env,
        cwd: project.path,
        shell: true
      };
    }

    return {
      command: 'npm',
      args: ['start'],
      env,
      cwd: project.path,
      shell: true
    };
  }
}
