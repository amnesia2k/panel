import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import {
  fingerprintOfPublicKeyLine,
  SshTunnelError,
} from '../domain/ssh-tunnel';
import { PostgresqlEngine } from '../engines/postgresql.engine';
import {
  DatabaseTunnelsService,
  type TunnelSpec,
} from './database-tunnels.service';

/**
 * The SSH tunnel against OpenSSH's sshd on a jump host, to PostgreSQL that
 * only the jump host can reach by name. Runs only when the CI job
 * database-ssh-tunnel sets these (the key is made on the runner for each
 * run and never committed):
 *   DB_TEST_SSH_HOST=127.0.0.1 DB_TEST_SSH_PORT=2222 DB_TEST_SSH_USER=tunnel
 *   DB_TEST_SSH_KEY_FILE=<private key> DB_TEST_SSH_HOST_KEY_FILE=<host .pub>
 *   DB_TEST_SSH_TARGET=pg DB_TEST_SSH_PG_USER/PASSWORD/DB
 *
 * Shaped like one more entry for the shared adapter contract suite: a
 * jump host, a target behind it, and the checks it must pass.
 */

const env = process.env;
const enabled = Boolean(env.DB_TEST_SSH_HOST && env.DB_TEST_SSH_KEY_FILE);

// A fresh sshd answers its first key exchange slowly on a CI runner.
jest.setTimeout(60_000);

const ctx = { ticket: '' };
const POSTGRES_PORT = 5432;

function spec(overrides: Partial<TunnelSpec> = {}): TunnelSpec {
  const hostKeyLine = readFileSync(env.DB_TEST_SSH_HOST_KEY_FILE ?? '', 'utf8');
  return {
    jumpAddress: env.DB_TEST_SSH_HOST ?? '',
    jumpName: env.DB_TEST_SSH_HOST ?? '',
    jumpPort: Number(env.DB_TEST_SSH_PORT ?? '22'),
    username: env.DB_TEST_SSH_USER ?? '',
    privateKey: readFileSync(env.DB_TEST_SSH_KEY_FILE ?? '', 'utf8'),
    passphrase: '',
    hostKey: fingerprintOfPublicKeyLine(hostKeyLine) ?? '',
    targetHost: env.DB_TEST_SSH_TARGET ?? '',
    targetPort: POSTGRES_PORT,
    ...overrides,
  };
}

(enabled ? describe : describe.skip)(
  'SSH tunnel through OpenSSH (real sshd)',
  () => {
    const tunnels = new DatabaseTunnelsService();

    it('refuses a jump host whose key is not the pinned one, naming both', async () => {
      const wrong = 'SHA256:' + 'A'.repeat(43);
      const error = await tunnels
        .open(spec({ hostKey: wrong }))
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SshTunnelError);
      expect((error as SshTunnelError).failure).toBe('host_key_changed');
      expect((error as SshTunnelError).message).toContain(wrong);
      expect((error as SshTunnelError).message).toContain(spec().hostKey);
    });

    it('reports the fingerprint on first use, and it is the host key on disk', async () => {
      const report: { hostKey?: string } = {};
      const tunnel = await tunnels.open(spec({ hostKey: '' }), report);
      await tunnel.close();
      expect(report.hostKey).toBe(spec().hostKey);
    });

    it('resolves the database name on the jump host and queries through it', async () => {
      const tunnel = await tunnels.open(spec());
      try {
        // `pg` exists only in the jump host's network: the address came from there.
        expect(isIP(tunnel.target)).toBe(4);
        const engine = new PostgresqlEngine();
        const pool = await engine.open({
          engine: 'postgresql',
          host: '127.0.0.1',
          port: tunnel.port,
          socket: '',
          database: env.DB_TEST_SSH_PG_DB ?? '',
          username: env.DB_TEST_SSH_PG_USER ?? '',
          password: env.DB_TEST_SSH_PG_PASSWORD ?? '',
          tlsMode: 'disable',
          caCert: '',
          sqlitePath: '',
          authSource: '',
        });
        try {
          const result = await engine.query(pool, ctx, {
            database: env.DB_TEST_SSH_PG_DB ?? '',
            sql: 'SELECT 1 AS one',
            readOnly: true,
            timeoutMs: 10_000,
            maxRows: 10,
            adHoc: true,
          });
          expect(result.columns).toEqual(['one']);
          expect(result.rows).toHaveLength(1);
        } finally {
          await engine.close(pool);
        }
      } finally {
        await tunnel.close();
      }
    });

    it('refuses a key the jump host does not know, without echoing it', async () => {
      const { utils } = await import('ssh2');
      const stranger = utils.generateKeyPairSync('ed25519').private;
      const error = await tunnels
        .open(spec({ privateKey: stranger }))
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SshTunnelError);
      expect((error as SshTunnelError).failure).toBe('auth_failed');
      expect((error as SshTunnelError).message).not.toContain('PRIVATE KEY');
    });

    it('tells the pool when the tunnel closes', async () => {
      const tunnel = await tunnels.open(spec());
      const closed = new Promise<void>((resolve) => tunnel.onClosed(resolve));
      await tunnel.close();
      await expect(closed).resolves.toBeUndefined();
    });
  },
);
