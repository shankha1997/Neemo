import { describe, it, expect, afterEach } from 'vitest';
import net from 'net';
import { canReach, checkInternet, probeTargets } from '../src/main/services/connectivity';
import { isNetworkError, parseTunnelError } from '../src/main/services/tunnel-cli';

function listen(): Promise<{ server: net.Server; port: number }> {
  return new Promise(resolve => {
    const server = net.createServer(socket => socket.destroy());
    server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as net.AddressInfo).port }));
  });
}

/** A port nothing listens on: bind one, note it, close it. */
async function closedPort(): Promise<number> {
  const { server, port } = await listen();
  await new Promise(resolve => server.close(resolve));
  return port;
}

describe('connectivity', () => {
  const saved = process.env.NEEMO_NET_PROBE;
  afterEach(() => {
    if (saved === undefined) delete process.env.NEEMO_NET_PROBE;
    else process.env.NEEMO_NET_PROBE = saved;
  });

  it('reaches a listening port and reports a closed one as unreachable', async () => {
    const { server, port } = await listen();
    try {
      expect(await canReach('127.0.0.1', port, 2000)).toBe(true);
    } finally {
      server.close();
    }
    expect(await canReach('127.0.0.1', await closedPort(), 2000)).toBe(false);
  });

  it('is online as soon as one target answers, offline when none does', async () => {
    const { server, port } = await listen();
    const dead = await closedPort();
    try {
      expect(await checkInternet([{ host: '127.0.0.1', port: dead }, { host: '127.0.0.1', port }], 2000)).toBe(true);
    } finally {
      server.close();
    }
    expect(await checkInternet([{ host: '127.0.0.1', port: dead }], 2000)).toBe(false);
    expect(await checkInternet([], 2000)).toBe(false);
  });

  it('reads probe hosts from NEEMO_NET_PROBE', () => {
    process.env.NEEMO_NET_PROBE = '127.0.0.1:9, example.test:443';
    expect(probeTargets()).toEqual([
      { host: '127.0.0.1', port: 9 },
      { host: 'example.test', port: 443 }
    ]);
    delete process.env.NEEMO_NET_PROBE;
    expect(probeTargets().some(t => t.host === 'github.com')).toBe(true);
  });

  it('recognises the dev tunnel CLI’s network failures', () => {
    const offline =
      'failed to lookup tunnel: connection error: error sending request for url (https://inc1.rel.tunnels.api.visualstudio.com/tunnels/x?includePorts=true)';
    expect(isNetworkError(offline)).toBe(true);
    expect(isNetworkError('error sending request for url (https://github.com/login/device/code): dns error: No such host is known. (os error 11001)')).toBe(true);
    expect(parseTunnelError(`error: ${offline}`)).toBe(offline);
    expect(parseTunnelError('error: error sending request for url (https://github.com/login/device/code)')).toContain('error sending request');
  });

  it('does not mistake other failures for being offline', () => {
    expect(isNetworkError('the device code expired')).toBe(false);
    expect(isNetworkError('GitHub sign-in was cancelled, so no public link was created.')).toBe(false);
    expect(isNetworkError('Cannot forward port: Service on port 5290 is not yet listening for connections.')).toBe(false);
    expect(isNetworkError('Failed to bind forwarder on port 15290: listen EADDRINUSE')).toBe(false);
    expect(isNetworkError(undefined)).toBe(false);
  });
});
