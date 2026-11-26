import { ProjectMetadata } from '../../shared/types';
import {
  IFrameworkExecutionAdapter,
  CommandExecutionSpec,
  AdapterRegistry
} from './execution-adapter';
import path from 'path';
import { kestrelPortOverride, readKestrelEndpoints, resolveDotnetRunProject } from './dotnet-project';

/**
 * Angular Adapter
 * CLI standard: ng serve --port <port>
 */
export class AngularExecutionAdapter implements IFrameworkExecutionAdapter {
  canHandle(project: ProjectMetadata): boolean {
    return project.framework === 'angular';
  }

  buildExecutionSpec(project: ProjectMetadata, allocatedPort: number): CommandExecutionSpec {
    const isWindows = process.platform === 'win32';
    const npmCmd = isWindows ? 'npm.cmd' : 'npm';
    const script = project.defaultScript || 'start';

    return {
      command: npmCmd,
      args: ['run', script, '--', `--port=${allocatedPort}`],
      env: {
        ...process.env,
        PORT: allocatedPort.toString(),
        ...(project.env || {})
      },
      cwd: project.path,
      shell: true
    };
  }
}

/**
 * Vite Adapter
 * CLI standard: vite --port <port> --strictPort
 */
export class ViteExecutionAdapter implements IFrameworkExecutionAdapter {
  canHandle(project: ProjectMetadata): boolean {
    return project.framework === 'vite';
  }

  buildExecutionSpec(project: ProjectMetadata, allocatedPort: number): CommandExecutionSpec {
    const isWindows = process.platform === 'win32';
    const npmCmd = isWindows ? 'npm.cmd' : 'npm';
    const script = project.defaultScript || 'dev';

    return {
      command: npmCmd,
      args: ['run', script, '--', '--port', allocatedPort.toString(), '--strictPort'],
      env: {
        ...process.env,
        PORT: allocatedPort.toString(),
        VITE_PORT: allocatedPort.toString(),
        ...(project.env || {})
      },
      cwd: project.path,
      shell: true
    };
  }
}

/**
 * Next.js Adapter
 * CLI standard: next dev -p <port>
 */
export class NextJsExecutionAdapter implements IFrameworkExecutionAdapter {
  canHandle(project: ProjectMetadata): boolean {
    return project.framework === 'nextjs';
  }

  buildExecutionSpec(project: ProjectMetadata, allocatedPort: number): CommandExecutionSpec {
    const isWindows = process.platform === 'win32';
    const npmCmd = isWindows ? 'npm.cmd' : 'npm';
    const script = project.defaultScript || 'dev';

    return {
      command: npmCmd,
      args: ['run', script, '--', '-p', allocatedPort.toString()],
      env: {
        ...process.env,
        PORT: allocatedPort.toString(),
        ...(project.env || {})
      },
      cwd: project.path,
      shell: true
    };
  }
}

/**
 * React Scripts / CRA Adapter
 * Uses PORT environment variable and disables automatic browser popup
 */
export class ReactExecutionAdapter implements IFrameworkExecutionAdapter {
  canHandle(project: ProjectMetadata): boolean {
    return project.framework === 'react';
  }

  buildExecutionSpec(project: ProjectMetadata, allocatedPort: number): CommandExecutionSpec {
    const isWindows = process.platform === 'win32';
    const npmCmd = isWindows ? 'npm.cmd' : 'npm';
    const script = project.defaultScript || 'start';

    return {
      command: npmCmd,
      args: ['run', script],
      env: {
        ...process.env,
        PORT: allocatedPort.toString(),
        BROWSER: 'none',
        ...(project.env || {})
      },
      cwd: project.path,
      shell: true
    };
  }
}

/**
 * .NET Core / ASP.NET Adapter
 * CLI standard: dotnet run --urls=http://localhost:<port>
 */
export class DotnetExecutionAdapter implements IFrameworkExecutionAdapter {
  canHandle(project: ProjectMetadata): boolean {
    return project.framework === 'dotnet' || project.runtime === 'dotnet';
  }

  buildExecutionSpec(project: ProjectMetadata, allocatedPort: number): CommandExecutionSpec {
    // More than one project file in the folder (e.g. a "… - Backup.csproj"): say which one.
    const projectFile = resolveDotnetRunProject(project.path);
    // Kestrel endpoints in appsettings beat --urls ("Overriding address(es) … Binding to
    // endpoints defined via IConfiguration"), so the app would listen elsewhere and
    // Neemo would wait on the wrong port. Move the HTTP endpoint through the environment.
    const appDir = projectFile ? path.dirname(path.join(project.path, projectFile)) : project.path;
    const kestrel = kestrelPortOverride(readKestrelEndpoints(appDir), allocatedPort);
    return {
      command: 'dotnet',
      args: ['run', ...(projectFile ? ['--project', `"${projectFile}"`] : []), `--urls=http://localhost:${allocatedPort}`],
      env: {
        ...process.env,
        ASPNETCORE_URLS: `http://localhost:${allocatedPort}`,
        DOTNET_CLI_TELEMETRY_OPTOUT: '1',
        ...kestrel,
        ...(project.env || {})
      },
      cwd: project.path,
      shell: true
    };
  }
}

/**
 * Python Adapter (Django, Flask, FastAPI)
 */
export class PythonExecutionAdapter implements IFrameworkExecutionAdapter {
  canHandle(project: ProjectMetadata): boolean {
    return project.framework.startsWith('python') || project.runtime === 'python';
  }

  buildExecutionSpec(project: ProjectMetadata, allocatedPort: number): CommandExecutionSpec {
    const env = {
      ...process.env,
      PORT: allocatedPort.toString(),
      PYTHONUNBUFFERED: '1',
      ...(project.env || {})
    };

    if (project.framework === 'python-django') {
      return {
        command: 'python',
        args: ['manage.py', 'runserver', allocatedPort.toString()],
        env,
        cwd: project.path,
        shell: true
      };
    }

    if (project.framework === 'python-flask') {
      return {
        command: 'python',
        args: ['-m', 'flask', 'run', '-p', allocatedPort.toString()],
        env: {
          ...env,
          FLASK_RUN_PORT: allocatedPort.toString()
        },
        cwd: project.path,
        shell: true
      };
    }

    if (project.framework === 'python-fastapi') {
      return {
        command: 'uvicorn',
        args: ['main:app', '--reload', '--port', allocatedPort.toString()],
        env,
        cwd: project.path,
        shell: true
      };
    }

    return {
      command: 'python',
      args: ['app.py'],
      env,
      cwd: project.path,
      shell: true
    };
  }
}

// Register all adapters
AdapterRegistry.register(new AngularExecutionAdapter());
AdapterRegistry.register(new ViteExecutionAdapter());
AdapterRegistry.register(new NextJsExecutionAdapter());
AdapterRegistry.register(new ReactExecutionAdapter());
AdapterRegistry.register(new DotnetExecutionAdapter());
AdapterRegistry.register(new PythonExecutionAdapter());
