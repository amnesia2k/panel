import { createServer, connect, type AddressInfo, type Server } from 'node:net';
import { timingSafeEqual } from 'node:crypto';
import {
  Server as SshServer,
  utils,
  type Connection,
  type ParsedKey,
} from 'ssh2';
import { fingerprintOf, SshTunnelError } from '../domain/ssh-tunnel';
import {
  DatabaseTunnelsService,
  type TunnelSpec,
} from './database-tunnels.service';

/**
 * The tunnel against a real SSH server, run in this process by ssh2's own
 * Server: keys are made for each run (never committed), a TCP echo server
 * stands in for the database, and `getent hosts` is answered the way a
 * jump host's would be. The CI job database-ssh-tunnel also runs one
 * through OpenSSH's sshd to PostgreSQL (ssh-tunnel.integration.spec.ts).
 */

const clientKey = utils.generateKeyPairSync('ed25519');
const hostKey = utils.generateKeyPairSync('ed25519');
const otherHostKey = utils.generateKeyPairSync('ed25519');

function publicBlob(privateKey: string): Buffer {
  const parsed = utils.parseKey(privateKey);
  if (parsed instanceof Error) throw parsed;
  const key: ParsedKey = Array.isArray(parsed)
    ? (parsed[0] as ParsedKey)
    : parsed;
  return key.getPublicSSH();
}

const HOST_FINGERPRINT = fingerprintOf(publicBlob(hostKey.private));
const allowedKey = publicBlob(clientKey.private);

/** What the fake jump host's `getent hosts` prints, per name. */
const GETENT: Record<string, string> = {
  'db.internal': '10.0.0.5      db.internal\n',
  'sneaky.internal': '169.254.169.254 sneaky.internal\n',
};

interface Jump {
  port: number;
  forwarded: string[];
  close(): Promise<void>;
}

let echo: Server;
let echoPort = 0;

async function startJump(key = hostKey.private): Promise<Jump> {
  const forwarded: string[] = [];
  const server = new SshServer({ hostKeys: [key] }, (client: Connection) => {
    client.on('authentication', (ctx) => {
      if (ctx.method !== 'publickey' || ctx.username !== 'tunnel')
        return ctx.reject(['publickey']);
      const ok =
        ctx.key.data.length === allowedKey.length &&
        timingSafeEqual(ctx.key.data, allowedKey);
      if (!ok) return ctx.reject(['publickey']);
      ctx.accept();
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('exec', (acceptExec, _reject, info) => {
          const stream = acceptExec();
          const name = /^getent hosts (\S+)$/.exec(info.command)?.[1] ?? '';
          stream.write(GETENT[name] ?? '');
          stream.exit(GETENT[name] ? 0 : 2);
          stream.end();
        });
      });
      // Every forward lands on the echo server, as if it were the database.
      client.on('tcpip', (accept, reject, info) => {
        forwarded.push(`${info.destIP}:${info.destPort}`);
        if (info.destPort === 1) return reject();
        const channel = accept();
        const socket = connect(echoPort, '127.0.0.1');
        socket.pipe(channel).pipe(socket);
      });
    });
    client.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    forwarded,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function spec(jump: Jump, over: Partial<TunnelSpec> = {}): TunnelSpec {
  return {
    jumpAddress: '127.0.0.1',
    jumpName: 'jump.example.com',
    jumpPort: jump.port,
    username: 'tunnel',
    privateKey: clientKey.private,
    passphrase: '',
    hostKey: HOST_FINGERPRINT,
    targetHost: 'db.internal',
    targetPort: 5432,
    ...over,
  };
}

/** Sends a line through the tunnel's local port and reads it back. */
function roundTrip(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(text));
    socket.once('data', (data) => {
      resolve(data.toString('utf8'));
      socket.end();
    });
    socket.once('error', reject);
  });
}

describe('DatabaseTunnelsService', () => {
  const tunnels = new DatabaseTunnelsService();
  let jump: Jump;

  beforeAll(async () => {
    echo = createServer((socket) => socket.pipe(socket));
    await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
    echoPort = (echo.address() as AddressInfo).port;
    jump = await startJump();
  });

  afterAll(async () => {
    await jump.close();
    await new Promise((resolve) => echo.close(resolve));
  });

  it('forwards to the address the jump host resolved, after checking it', async () => {
    const tunnel = await tunnels.open(spec(jump));
    try {
      expect(tunnel.target).toBe('10.0.0.5');
      expect(tunnel.hostKey).toBe(HOST_FINGERPRINT);
      await expect(roundTrip(tunnel.port, 'ping')).resolves.toBe('ping');
      expect(jump.forwarded).toContain('10.0.0.5:5432');
    } finally {
      await tunnel.close();
    }
  });

  it('closes its local port with the tunnel, and says so once', async () => {
    const tunnel = await tunnels.open(spec(jump));
    const closed = jest.fn();
    tunnel.onClosed(closed);
    await tunnel.close();
    expect(closed).toHaveBeenCalledTimes(1);
    await expect(roundTrip(tunnel.port, 'x')).rejects.toThrow();
  });

  it('reports the fingerprint on first use, when none is pinned (Test connection)', async () => {
    const report: { hostKey?: string } = {};
    const tunnel = await tunnels.open(spec(jump, { hostKey: '' }), report);
    await tunnel.close();
    expect(report.hostKey).toBe(HOST_FINGERPRINT);
  });

  it('refuses a jump host whose key changed, naming both fingerprints', async () => {
    const impostor = await startJump(otherHostKey.private);
    try {
      const error = await tunnels
        .open(spec(impostor))
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SshTunnelError);
      const tunnelError = error as SshTunnelError;
      expect(tunnelError.failure).toBe('host_key_changed');
      expect(tunnelError.message).toContain(HOST_FINGERPRINT);
      expect(tunnelError.seenHostKey).toBe(
        fingerprintOf(publicBlob(otherHostKey.private)),
      );
    } finally {
      await impostor.close();
    }
  });

  it('says the key was refused, without the key in the message', async () => {
    const stranger = utils.generateKeyPairSync('ed25519');
    const error = (await tunnels
      .open(spec(jump, { privateKey: stranger.private }))
      .catch((caught: unknown) => caught)) as SshTunnelError;
    expect(error.failure).toBe('auth_failed');
    expect(error.message).toMatch(/authorized_keys/);
    expect(error.message).not.toContain('PRIVATE KEY');
  });

  it("refuses a target the jump host resolves to its cloud's metadata service", async () => {
    await expect(
      tunnels.open(spec(jump, { targetHost: 'sneaky.internal' })),
    ).rejects.toThrow(/metadata/);
    await expect(
      tunnels.open(spec(jump, { targetHost: '169.254.169.254' })),
    ).rejects.toThrow(/metadata/);
  });

  it('forwards a name the jump host could not resolve as it is (the trade-off)', async () => {
    const tunnel = await tunnels.open(
      spec(jump, { targetHost: 'unknown.internal' }),
    );
    await tunnel.close();
    expect(tunnel.target).toBe('unknown.internal');
  });

  it("keeps the jump host's refusal to forward, for a clear error", async () => {
    const tunnel = await tunnels.open(spec(jump, { targetPort: 1 }));
    try {
      await expect(roundTrip(tunnel.port, 'x')).rejects.toThrow();
      expect(tunnel.forwardError?.failure).toBe('forward_refused');
    } finally {
      await tunnel.close();
    }
  });

  it('says plainly when the jump host does not answer', async () => {
    const error = (await tunnels
      .open(spec(jump, { jumpPort: 1 }))
      .catch((caught: unknown) => caught)) as SshTunnelError;
    expect(error.failure).toBe('unreachable');
  });

  it('checks a pasted key: a public key, a missing passphrase, a good key', async () => {
    await expect(tunnels.checkPrivateKey(clientKey.public, '')).rejects.toThrow(
      /public key/,
    );
    const locked = utils.generateKeyPairSync('ed25519', {
      passphrase: 'correct horse',
      cipher: 'aes256-cbc',
      rounds: 4,
    });
    await expect(tunnels.checkPrivateKey(locked.private, '')).rejects.toThrow(
      /passphrase/,
    );
    await expect(
      tunnels.checkPrivateKey(locked.private, 'correct horse'),
    ).resolves.toBeUndefined();
    await expect(
      tunnels.checkPrivateKey(clientKey.private, ''),
    ).resolves.toBeUndefined();
  });
});
