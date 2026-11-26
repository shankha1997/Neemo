import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chooseProjectFile, kestrelHttpPort, kestrelPortOverride, parseJsonc, readKestrelEndpoints, resolveDotnetRunProject } from '../src/main/adapters/dotnet-project';
import { FrameworkDetector } from '../src/main/services/framework-detector';
import { DotnetExecutionAdapter } from '../src/main/adapters/framework-adapters';
import type { ProjectMetadata } from '../src/shared/types';

const WEB = '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>';
const LIB = '<Project Sdk="Microsoft.NET.Sdk"></Project>';

describe('chooseProjectFile', () => {
  it('skips a "- Backup" copy next to the real project', () => {
    expect(
      chooseProjectFile([{ name: 'Shop.Api - Backup.csproj', content: WEB }, { name: 'Shop.Api.csproj', content: WEB }], 'Shop.Api')
    ).toBe('Shop.Api.csproj');
  });

  it('skips copies and numbered duplicates', () => {
    for (const leftover of ['App - Copy.csproj', 'App (2).csproj', 'App.old.csproj', 'App_bak.csproj']) {
      expect(chooseProjectFile([{ name: leftover, content: WEB }, { name: 'App.csproj', content: WEB }], 'App')).toBe('App.csproj');
    }
  });

  it('prefers the project named after the folder, then a web project over tests', () => {
    expect(chooseProjectFile([{ name: 'Other.csproj', content: WEB }, { name: 'Api.csproj', content: LIB }], 'Api')).toBe('Api.csproj');
    expect(chooseProjectFile([{ name: 'Api.Tests.csproj', content: LIB }, { name: 'Service.csproj', content: WEB }], 'src')).toBe('Service.csproj');
  });

  it('still returns something when only leftovers exist, and null for none', () => {
    expect(chooseProjectFile([{ name: 'App - Backup.csproj' }], 'App')).toBe('App - Backup.csproj');
    expect(chooseProjectFile([{ name: 'readme.md' }], 'App')).toBeNull();
  });
});

describe('resolveDotnetRunProject', () => {
  const root = path.join(os.tmpdir(), `neemo-dotnet-${Date.now()}`);
  const mk = (rel: string, content = WEB) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
  };

  beforeAll(() => {
    mk('single/Single.csproj');
    mk('two/Portal.csproj');
    mk('two/Portal - Backup.csproj');
    mk('nested/src/Api/Api.csproj');
    mk('sln/Api/Api.csproj');
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('leaves plain `dotnet run` alone with one project file', () => {
    expect(resolveDotnetRunProject(path.join(root, 'single'))).toBeNull();
  });

  it('names the real project when the folder has several', () => {
    expect(resolveDotnetRunProject(path.join(root, 'two'))).toBe('Portal.csproj');
  });

  it('finds a project one level down when the folder has none', () => {
    expect(resolveDotnetRunProject(path.join(root, 'sln'))).toBe(path.join('Api', 'Api.csproj'));
    expect(resolveDotnetRunProject(path.join(root, 'nested'))).toBeNull();
  });

  it('passes --project to dotnet run', () => {
    const project = { path: path.join(root, 'two'), framework: 'dotnet', runtime: 'dotnet', env: {} } as unknown as ProjectMetadata;
    const spec = new DotnetExecutionAdapter().buildExecutionSpec(project, 5039);
    expect(spec.args).toEqual(['run', '--project', '"Portal.csproj"', '--urls=http://localhost:5039']);
  });
});

describe('Kestrel endpoints', () => {
  const root = path.join(os.tmpdir(), `neemo-kestrel-${Date.now()}`);
  const write = (rel: string, text: string) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };

  beforeAll(() => {
    // Comments, trailing commas, a BOM and lower-case keys: all legal in appsettings.
    write(
      'api/appsettings.json',
      '\uFEFF{\n  // pinned ports\n  "Kestrel": { "Endpoints": {\n    "Http": { "Url": "http://localhost:44372" },\n    "Https": { "Url": "https://localhost:44374" }, /* tls */\n  } },\n  "Note": "a // not a comment",\n}'
    );
    write('dev/appsettings.json', '{ "Kestrel": { "Endpoints": { "Web": { "Url": "http://localhost:5100" } } } }');
    write('dev/appsettings.Development.json', '{ "kestrel": { "endpoints": { "web": { "url": "http://0.0.0.0:5200" } } } }');
    write('none/appsettings.json', '{ "Logging": {} }');
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('parses appsettings with comments and trailing commas', () => {
    expect(parseJsonc('{ "a": "x // y", /* c */ "b": [1, 2,], }')).toEqual({ a: 'x // y', b: [1, 2] });
  });

  it('reads endpoints and the HTTP port', () => {
    const eps = readKestrelEndpoints(path.join(root, 'api'));
    expect(eps.map(e => e.name)).toEqual(['Http', 'Https']);
    expect(kestrelHttpPort(eps)).toBe(44372);
  });

  it('layers appsettings.Development.json over appsettings.json', () => {
    const eps = readKestrelEndpoints(path.join(root, 'dev'));
    expect(eps).toHaveLength(1);
    expect(kestrelHttpPort(eps)).toBe(5200);
  });

  it('moves only the HTTP endpoint to the port Neemo chose', () => {
    expect(kestrelPortOverride(readKestrelEndpoints(path.join(root, 'api')), 5039)).toEqual({
      Kestrel__Endpoints__Http__Url: 'http://localhost:5039'
    });
    expect(kestrelPortOverride(readKestrelEndpoints(path.join(root, 'dev')), 6000)).toEqual({
      Kestrel__Endpoints__web__Url: 'http://0.0.0.0:6000'
    });
    expect(kestrelPortOverride(readKestrelEndpoints(path.join(root, 'none')), 6000)).toEqual({});
  });

  it('the adapter passes the override, and detection uses the Kestrel port', async () => {
    write('app/App.csproj', WEB);
    write('app/appsettings.json', '{ "Kestrel": { "Endpoints": { "Http": { "Url": "http://localhost:44372" } } } }');
    write('app/Properties/launchSettings.json', '{ "profiles": { "App": { "commandName": "Project", "applicationUrl": "http://localhost:5039" } } }');
    const project = { path: path.join(root, 'app'), framework: 'dotnet', runtime: 'dotnet', env: {} } as unknown as ProjectMetadata;
    const spec = new DotnetExecutionAdapter().buildExecutionSpec(project, 5039);
    expect(spec.env.Kestrel__Endpoints__Http__Url).toBe('http://localhost:5039');
    const detected = await FrameworkDetector.detect(path.join(root, 'app'));
    expect(detected.configuredPort).toBe(44372);
  });
});