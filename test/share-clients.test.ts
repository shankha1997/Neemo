import { describe, expect, it } from 'vitest';
import { remoteClients } from '../src/renderer/components/workspace/shareClients';
import type { PortConnectionInfo } from '../src/shared/types';

const conn = (foreignAddress: string, state = 'ESTABLISHED') => ({ protocol: 'TCP', localAddress: '0.0.0.0:5173', foreignAddress, state, pid: 1 }) as PortConnectionInfo;

describe('remoteClients', () => {
  it('groups other machines by address and skips this one', () => {
    const list = [
      conn('192.168.1.40:52344'),
      conn('192.168.1.40:52345'),
      conn('[fe80::1]:6000'),
      conn('127.0.0.1:50000'),
      conn('[::1]:50001'),
      conn('[::ffff:127.0.0.1]:50002'),
      conn('0.0.0.0:0', 'LISTENING'),
      conn('192.168.1.52:40000', 'TIME_WAIT')
    ];
    expect(remoteClients(list)).toEqual([
      { host: '192.168.1.40', count: 2 },
      { host: 'fe80::1', count: 1 }
    ]);
  });
});
