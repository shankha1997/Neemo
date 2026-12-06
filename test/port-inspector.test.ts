import { describe, expect, it } from 'vitest';
import { isSystemProcess, processLabel } from '../src/renderer/components/ports/portInspector';

describe('port inspector helpers', () => {
  it('names the program from its command line', () => {
    expect(processLabel('"C:\\Program Files\\nodejs\\node.exe" server.js --port 3999', 1)).toBe('node.exe');
    expect(processLabel('node  server.js --port 3999', 1)).toBe('node');
    expect(processLabel('', 812)).toBe('PID 812');
  });

  it('tells Windows services from dev servers', () => {
    expect(isSystemProcess('C:\\WINDOWS\\system32\\svchost.exe -k RPCSS', 1000)).toBe(true);
    expect(isSystemProcess('', 1000)).toBe(true);
    expect(isSystemProcess('anything', 4)).toBe(true);
    expect(isSystemProcess('"C:\\Program Files\\dotnet\\dotnet.exe" run', 1000)).toBe(false);
  });
});
