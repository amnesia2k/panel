import { HttpException, Logger, type LoggerService } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { utils } from 'ssh2';
import type { RequestSession } from '../../../common/auth/request-session';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import type { PanelConfig } from '../../../config/panel-config.validation';
import { migrate } from '../../../db/database';
import { MIGRATIONS } from '../../../db/migrations';
import { FakeHelper } from '../../auth/services/test-fakes';
import type {
  DatabaseEngine,
  QueryRequest,
  QueryResult,
} from '../engines/database-engine';
import { pgDialect } from '../engines/postgresql.engine';
import { SqliteDatabasesRepository } from '../repositories/sqlite-databases.repository';
import { ChangeGuardError, guardRows } from '../engines/data-change';
import { DatabaseAuditService } from './database-audit.service';
import { DatabaseBrowserService } from './database-browser.service';
import { DatabaseChangesService } from './database-changes.service';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabasePoolsService } from './database-pools.service';
import { DatabaseRunnerService } from './database-runner.service';
import { DatabaseSecretsService } from './database-secrets.service';

const PASSWORD = 'sup3r-secret-pw';

const admin: RequestSession = {
  idHash: 'h',
  username: 'ada',
  role: 'admin',
  helperTicket: 'ticket-admin',
  csrfToken: 'c',
  expiresAt: new Date(Date.now() + 60_000),
};
const viewer: RequestSession = {
  ...admin,
  username: 'vic',
  role: 'viewer',
  helperTicket: 'ticket-viewer',
};

const EMPTY: QueryResult = {
  columns: ['a'],
  rows: [[1]],
  truncated: [],
  hasMore: false,
  rowsAffected: null,
  command: 'SELECT',
};

/** A PostgreSQL-shaped engine that records what it was asked. */
class FakeEngine implements DatabaseEngine<{ password: string }> {
  readonly id = 'postgresql' as const;
  readonly label = 'PostgreSQL';
  readonly model = 'relational' as const;
  readonly defaultPort = 5432;
  readonly dialect = pgDialect;
  readonly capabilities = {
    schemas: true,
    poolPerDatabase: true,
    cancel: true,
    explain: true,
    listDatabases: true,
  };
  readonly queries: QueryRequest[] = [];
  failWith?: Error;
  /** Streams (exports) get their columns, then failWith: a failure part way. */
  failAfterColumns = false;
  closeFailWith?: Error;
  /** What the next query answers (and the guard reads), instead of EMPTY. */
  nextResult?: QueryResult;

  open(target: { password: string; host: string }) {
    this.openedHosts.push(target.host);
    return Promise.resolve({ password: target.password });
  }
  readonly openedHosts: string[] = [];
  close() {
    return this.closeFailWith
      ? Promise.reject(this.closeFailWith)
      : Promise.resolve();
  }
  version() {
    if (this.failWith) return Promise.reject(this.failWith);
    return Promise.resolve('PostgreSQL 17.2');
  }
  tree() {
    return Promise.resolve({ databases: ['app'], current: 'app', schemas: [] });
  }
  table() {
    return Promise.resolve({
      ref: { database: 'app', schema: 'public', table: 't' },
      kind: 'table' as const,
      columns: [
        { name: 'id', type: 'int', nullable: false, defaultValue: null },
      ],
      primaryKey: ['id'],
      indexes: [],
      foreignKeys: [],
      ddl: '',
    });
  }
  query(_pool: unknown, _ctx: unknown, request: QueryRequest) {
    this.queries.push(request);
    if (this.failWith && this.failAfterColumns && request.onColumns) {
      request.onColumns(['a']);
      const failure = this.failWith;
      return new Promise<never>((_, reject) =>
        setImmediate(() => reject(failure)),
      );
    }
    if (this.failWith) return Promise.reject(this.failWith);
    const result = this.nextResult ?? EMPTY;
    // Like the real engines: a change that touched too many rows throws
    // before COMMIT.
    try {
      guardRows(request, result);
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    return Promise.resolve(result);
  }
  explain() {
    return Promise.resolve([]);
  }
  cancel() {
    return Promise.resolve(true);
  }
}

describe('Databases services', () => {
  let dir: string;
  let db: DatabaseSync;
  let engine: FakeEngine;
  let helper: FakeHelper;
  let pools: DatabasePoolsService;
  let connections: DatabaseConnectionsService;
  let browser: DatabaseBrowserService;
  let changes: DatabaseChangesService;
  let repo: SqliteDatabasesRepository;
  let lastAuthAt: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'panel-db-'));
    db = new DatabaseSync(':memory:');
    migrate(db, MIGRATIONS);
    repo = new SqliteDatabasesRepository(db);
    engine = new FakeEngine();
    lastAuthAt = new Date().toISOString();
    helper = new FakeHelper()
      .on('auth.session', () => ({
        user: 'ada',
        role: 'admin',
        expiresAt: '',
        lastAuthAt,
        setupOnly: false,
      }))
      .on('databases.discover', () => ({ databases: [] }))
      .on('audit.record', () => ({}))
      .on('databases.accessCreate', () => ({
        user: 'panel_ro',
        password: PASSWORD,
        host: '',
        port: 3306,
        socket: '/run/mysqld/mysqld.sock',
      }));
    const secrets = new DatabaseSecretsService({
      storage: { data_dir: dir },
    } as unknown as PanelConfig);
    pools = new DatabasePoolsService();
    const lookup = (host: string) =>
      Promise.resolve([
        { address: host === 'internal.example' ? '10.0.0.9' : '93.184.216.34' },
      ]);
    const runner = new DatabaseRunnerService(
      [engine],
      lookup,
      helper,
      secrets,
      pools,
    );
    connections = new DatabaseConnectionsService(
      repo,
      helper,
      runner,
      secrets,
      pools,
    );
    const audit = new DatabaseAuditService(helper);
    browser = new DatabaseBrowserService(repo, connections, runner, audit);
    changes = new DatabaseChangesService(connections, runner, audit);
  });

  afterEach(async () => {
    await pools.onModuleDestroy();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const save = (over: Record<string, unknown> = {}) =>
    connections.create(admin, {
      name: 'Shop',
      engine: 'postgresql',
      host: 'db.example.com',
      database: 'app',
      username: 'app',
      password: PASSWORD,
      ...over,
    });

  it('stores the password encrypted and never sends it back', async () => {
    const view = await save();
    const stored = repo.findConnection(view.id);
    expect(stored?.secretCiphertext).toMatch(/^v1:/);
    expect(JSON.stringify(stored)).not.toContain(PASSWORD);
    expect(view.hasPassword).toBe(true);
    const overview = await connections.overview(admin);
    for (const body of [view, overview, connections.get(view.id)]) {
      const text = JSON.stringify(body);
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(stored?.secretCiphertext ?? 'x');
    }
  });

  describe('through an SSH tunnel', () => {
    // Made for this run, never committed.
    const key = utils.generateKeyPairSync('ed25519', {
      passphrase: 'tunnel-passphrase',
      cipher: 'aes256-cbc',
      rounds: 4,
    });
    const FINGERPRINT = `SHA256:${'A'.repeat(43)}`;
    const tunnel = (over: Record<string, unknown> = {}) =>
      save({
        host: 'db.internal',
        sshHost: 'jump.example.com',
        sshUser: 'panel-tunnel',
        sshPrivateKey: key.private,
        sshPassphrase: 'tunnel-passphrase',
        ...over,
      });

    it("won't save before the jump host's fingerprint is confirmed", async () => {
      await expect(tunnel()).rejects.toThrow(/fingerprint/);
    });

    it('keeps the key and passphrase encrypted, and never sends either back', async () => {
      const view = await tunnel({ sshHostKey: FINGERPRINT });
      expect(view.ssh).toEqual({
        host: 'jump.example.com',
        port: 22,
        user: 'panel-tunnel',
        hasKey: true,
        hasPassphrase: true,
        hostKey: FINGERPRINT,
      });
      // localhost behind a jump host is never "this server".
      expect(view.local).toBe(false);
      const stored = repo.findConnection(view.id);
      expect(stored?.sshKeyCiphertext).toMatch(/^v1:/);
      const keyBody = key.private.split('\n')[1] ?? 'x';
      for (const body of [stored, view, await connections.overview(admin)]) {
        const text = JSON.stringify(body);
        expect(text).not.toContain(keyBody);
        expect(text).not.toContain('tunnel-passphrase');
      }
    });

    it('keeps the pinned fingerprint on an edit, and drops it when the jump host changes', async () => {
      const view = await tunnel({ sshHostKey: FINGERPRINT });
      const edit = {
        name: 'Shop',
        engine: 'postgresql' as const,
        host: 'db.internal',
      };
      await expect(
        connections.update(admin, view.id, edit),
      ).resolves.toMatchObject({ ssh: { hostKey: FINGERPRINT } });
      await expect(
        connections.update(admin, view.id, {
          ...edit,
          sshHost: 'other.example.com',
        }),
      ).rejects.toThrow(/fingerprint/);
    });

    it('refuses a public key, or the metadata service as the target', async () => {
      await expect(
        tunnel({ sshHostKey: FINGERPRINT, sshPrivateKey: key.public }),
      ).rejects.toThrow(/public key/);
      await expect(
        tunnel({ sshHostKey: FINGERPRINT, host: '169.254.169.254' }),
      ).rejects.toThrow(/metadata/);
    });
  });

  it('takes a pasted connection string apart and keeps no copy of it', async () => {
    const view = await connections.create(admin, {
      name: 'Pasted',
      engine: 'postgresql',
      connectionString: `postgres://app:${encodeURIComponent(PASSWORD)}@db.example.com:6543/shop?sslmode=require`,
    });
    expect(view).toMatchObject({
      host: 'db.example.com',
      port: 6543,
      database: 'shop',
      username: 'app',
      tlsMode: 'require',
    });
    expect(JSON.stringify(repo.findConnection(view.id))).not.toContain(
      PASSWORD,
    );
  });

  it('refuses private addresses unless the connection allows them', async () => {
    await expect(save({ host: 'internal.example' })).rejects.toThrow(
      HttpException,
    );
    await expect(
      save({ host: '169.254.169.254', allowPrivate: true }),
    ).rejects.toThrow(/metadata/);
    await expect(
      save({ host: 'internal.example', allowPrivate: true }),
    ).resolves.toMatchObject({ allowPrivate: true });
  });

  it('connects to the checked address, never the name', async () => {
    const view = await save();
    await browser.tree(admin, view.id);
    expect(engine.openedHosts).toEqual(['93.184.216.34']);
  });

  it('runs every viewer query read-only and refuses their writes', async () => {
    const view = await save({ readOnly: false });
    await browser.query(viewer, view.id, { sql: 'SELECT 1' });
    expect(engine.queries[0]?.readOnly).toBe(true);
    await expect(
      browser.query(viewer, view.id, {
        sql: 'DELETE FROM t',
        allowWrites: true,
      }),
    ).rejects.toThrow(/Only admins/);
  });

  it('lets an admin write only on a read-write connection with a fresh password', async () => {
    const readOnly = await save();
    await expect(
      browser.query(admin, readOnly.id, {
        sql: 'DELETE FROM t',
        allowWrites: true,
      }),
    ).rejects.toThrow(/read-only/);

    const writable = await save({ name: 'RW', readOnly: false });
    lastAuthAt = new Date(Date.now() - 10 * 60_000).toISOString();
    const stale = await browser
      .query(admin, writable.id, { sql: 'DELETE FROM t', allowWrites: true })
      .catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(HttpException);
    expect((stale as HttpException).getResponse()).toMatchObject({
      code: ErrorCodes.REAUTH_REQUIRED,
    });

    lastAuthAt = new Date().toISOString();
    const run = await browser.query(admin, writable.id, {
      sql: 'DELETE FROM t WHERE id = 5',
      allowWrites: true,
    });
    expect(run.wrote).toBe(true);
    expect(engine.queries.at(-1)?.readOnly).toBe(false);
  });

  it('keeps the shape of a query in history, not its values', async () => {
    const view = await save();
    await browser.query(admin, view.id, {
      sql: "SELECT * FROM users WHERE email = 'a@b.c'",
    });
    expect(browser.history(admin, view.id)[0]?.statement).toBe(
      'SELECT * FROM users WHERE email = ?',
    );
    expect(browser.history(viewer, view.id)).toEqual([]);
  });

  it('scrubs the password from a database error', async () => {
    const view = await save();
    engine.failWith = Object.assign(new Error(), {
      code: '42601',
      message: `syntax error near "${PASSWORD}"`,
    });
    const error = await browser
      .query(admin, view.id, { sql: 'SELEC 1' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    const body = JSON.stringify((error as HttpException).getResponse());
    expect(body).not.toContain(PASSWORD);
    expect(body).toContain(String(ErrorCodes.DATABASE_QUERY_FAILED));
  });

  it('reports a failed test as an answer with a code, without the password', async () => {
    engine.failWith = Object.assign(new Error(), {
      code: '28P01',
      message: `password "${PASSWORD}" authentication failed`,
    });
    const result = await connections.test(admin, {
      name: 'Try',
      engine: 'postgresql',
      host: 'db.example.com',
      username: 'u',
      password: PASSWORD,
    });
    expect(result).toMatchObject({
      ok: false,
      code: ErrorCodes.DATABASE_WRONG_PASSWORD,
    });
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
  });

  it('never writes a saved password to a log line, on connect, test, query, export, audit or close failures', async () => {
    const lines: string[] = [];
    const capture = (...args: unknown[]) => {
      lines.push(
        args
          .map((a) =>
            a instanceof Error
              ? `${a.message} ${a.stack ?? ''}`
              : typeof a === 'string'
                ? a
                : JSON.stringify(a),
          )
          .join(' '),
      );
    };
    const logger: LoggerService = {
      log: capture,
      error: capture,
      warn: capture,
      debug: capture,
      verbose: capture,
      fatal: capture,
    };
    Logger.overrideLogger(logger);
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (method) => jest.spyOn(console, method).mockImplementation(capture),
    );
    // Drivers do echo these: a refused login, or a connection string.
    const leaky = () =>
      Object.assign(
        new Error(
          `password authentication failed for "${PASSWORD}" (postgres://app:${PASSWORD}@db.example.com/app)`,
        ),
        { code: '28P01' },
      );
    try {
      const view = await save({ readOnly: false });
      engine.failWith = leaky();
      await connections
        .test(admin, {
          name: 'Try',
          engine: 'postgresql',
          host: 'db.example.com',
          username: 'u',
          password: PASSWORD,
        })
        .catch(() => undefined);
      await browser
        .query(admin, view.id, { sql: 'SELECT 1' })
        .catch(() => undefined);

      // An export that fails after it started streaming is logged.
      engine.failAfterColumns = true;
      const file = await browser.export(admin, view.id, {
        sql: 'SELECT 1',
        format: 'csv',
      });
      await new Promise<void>((resolve) => {
        const stream = file.getStream();
        stream.on('error', () => resolve());
        stream.on('end', () => resolve());
        stream.resume();
      });

      // A change whose audit record fails is logged with its statement.
      engine.failWith = undefined;
      engine.failAfterColumns = false;
      helper.fail('audit.record', 'internal', 'audit log unavailable');
      await browser.query(admin, view.id, {
        sql: `UPDATE users SET note = '${PASSWORD}' WHERE id = 1`,
        allowWrites: true,
      });

      // A pool that fails to close, with the password in its error.
      engine.closeFailWith = leaky();
      await pools.onModuleDestroy();
      engine.closeFailWith = undefined;
    } finally {
      Logger.overrideLogger(false);
      for (const spy of consoles) spy.mockRestore();
    }
    // The capture saw the export, audit and pool lines: it isn't empty.
    expect(lines.join('\n')).toMatch(/export|audit log|close/i);
    for (const line of lines) expect(line).not.toContain(PASSWORD);
  });

  it("saves the panel's own login from the helper without showing it", async () => {
    const view = await connections.createAccess(admin, {
      engine: 'postgresql',
      mode: 'read',
    });
    expect(view).toMatchObject({
      socket: '/run/mysqld/mysqld.sock',
      username: 'panel_ro',
      readOnly: true,
      local: true,
    });
    expect(JSON.stringify(view)).not.toContain(PASSWORD);
    // Doing it again resets the same connection rather than adding one.
    await connections.createAccess(admin, {
      engine: 'postgresql',
      mode: 'read',
    });
    expect(repo.listConnections('local')).toHaveLength(1);
  });

  it("hides this server's databases from viewers", async () => {
    const overview = await connections.overview(viewer);
    expect(overview.canManage).toBe(false);
    expect(
      helper.calls.some((call) => call.method === 'databases.discover'),
    ).toBe(false);
  });

  it('builds row pages from the table, read-only', async () => {
    const view = await save();
    await browser.rows(viewer, view.id, { schema: 'public', table: 't' });
    expect(engine.queries[0]).toMatchObject({
      sql: 'SELECT * FROM "public"."t" ORDER BY "id" ASC LIMIT 501',
      readOnly: true,
      adHoc: false,
    });
  });

  describe('changes (7.3)', () => {
    const audits = () =>
      helper.calls.filter((call) => call.method === 'audit.record');

    it('asks for the database name before a destructive statement, and audits without values', async () => {
      const writable = await save({ name: 'RW', readOnly: false });
      const refused = await browser
        .query(admin, writable.id, { sql: 'DELETE FROM t', allowWrites: true })
        .catch((error: unknown) => error);
      expect((refused as HttpException).getResponse()).toMatchObject({
        code: ErrorCodes.DATABASE_CONFIRM_REQUIRED,
        details: { confirmName: 'app' },
      });
      expect(engine.queries).toHaveLength(0);

      engine.nextResult = { ...EMPTY, rowsAffected: 3, command: 'UPDATE' };
      await browser.query(admin, writable.id, {
        sql: "UPDATE t SET name = 'Ada' WHERE id = 7",
        allowWrites: true,
      });
      await browser.query(admin, writable.id, {
        sql: 'DELETE FROM t',
        allowWrites: true,
        confirm: 'app',
      });
      const [first, second] = audits();
      expect(first).toMatchObject({
        ticket: 'ticket-admin',
        params: {
          action: 'databases.query',
          detail: 'UPDATE t SET name = ? WHERE id = ?',
          rows: 3,
        },
      });
      expect(JSON.stringify(first)).not.toContain('Ada');
      expect(second?.params).toMatchObject({ detail: 'DELETE FROM t' });
    });

    it('previews and applies a cell edit by primary key, in a guarded transaction', async () => {
      const writable = await save({ name: 'RW', readOnly: false });
      const dto = {
        kind: 'row.update' as const,
        schema: 'public',
        table: 't',
        key: [{ column: 'id', cellValue: 5 }],
        set: [{ column: 'id', cellValue: "O'Brien" }],
      };
      const preview = await changes.preview(admin, writable.id, dto);
      expect(preview).toEqual({
        statement: `UPDATE "public"."t" SET "id" = 'O''Brien' WHERE "id" = 5`,
        destructive: false,
      });
      expect(engine.queries).toHaveLength(0);

      engine.nextResult = { ...EMPTY, rowsAffected: 1, command: 'UPDATE' };
      const applied = await changes.apply(admin, writable.id, dto);
      expect(applied.rowsChanged).toBe(1);
      expect(engine.queries.at(-1)).toMatchObject({
        sql: 'UPDATE "public"."t" SET "id" = $1 WHERE "id" = $2',
        params: ["O'Brien", 5],
        readOnly: false,
        maxRowsAffected: 1,
      });
      expect(audits().at(-1)?.params).toMatchObject({
        action: 'databases.change',
        detail: 'UPDATE "public"."t" SET "id" = $1 WHERE "id" = $2',
        rows: 1,
      });
      expect(JSON.stringify(audits())).not.toContain('Brien');
    });

    it('rolls back a change that touches more rows than it named', async () => {
      const writable = await save({ name: 'RW', readOnly: false });
      engine.nextResult = { ...EMPTY, rowsAffected: 4, command: 'DELETE' };
      const error = await changes
        .apply(admin, writable.id, {
          kind: 'row.delete',
          schema: 'public',
          table: 't',
          rows: [{ key: [{ column: 'id', cellValue: 1 }] }],
        })
        .catch((e: unknown) => e);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: ErrorCodes.DATABASE_CHANGE_GUARD,
      });
      expect(audits()).toHaveLength(0);
      expect(new ChangeGuardError(1, 4).message).toMatch(/nothing was changed/);
    });

    it('refuses changes from viewers, on read-only connections and without a fresh password', async () => {
      const readOnly = await save();
      const writable = await save({ name: 'RW', readOnly: false });
      const dto = {
        kind: 'row.insert' as const,
        schema: 'public',
        table: 't',
        set: [{ column: 'id', cellValue: 1 }],
      };
      await expect(changes.apply(viewer, writable.id, dto)).rejects.toThrow(
        /Only admins/,
      );
      await expect(changes.apply(admin, readOnly.id, dto)).rejects.toThrow(
        /read-only/,
      );
      lastAuthAt = new Date(Date.now() - 10 * 60_000).toISOString();
      const stale = await changes
        .apply(admin, writable.id, dto)
        .catch((e: unknown) => e);
      expect((stale as HttpException).getResponse()).toMatchObject({
        code: ErrorCodes.REAUTH_REQUIRED,
      });
      expect(engine.queries).toHaveLength(0);
    });

    it('refuses an edit that does not name the whole primary key', async () => {
      const writable = await save({ name: 'RW', readOnly: false });
      const error = await changes
        .preview(admin, writable.id, {
          kind: 'row.update',
          schema: 'public',
          table: 't',
          key: [],
          set: [{ column: 'id', cellValue: 2 }],
        })
        .catch((e: unknown) => e);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: ErrorCodes.DATABASE_CHANGE_REFUSED,
      });
    });

    it('refuses a column name that would reach the object prototype', async () => {
      const writable = await save({ name: 'RW', readOnly: false });
      for (const column of ['__proto__', 'constructor', 'prototype']) {
        const error = await changes
          .preview(admin, writable.id, {
            kind: 'row.insert',
            schema: 'public',
            table: 't',
            set: [{ column, cellValue: '1' }],
          })
          .catch((e: unknown) => e);
        expect((error as HttpException).getResponse()).toMatchObject({
          code: ErrorCodes.DATABASE_CHANGE_REFUSED,
        });
      }
    });
  });
});
