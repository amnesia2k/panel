import { HttpException } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
import { DatabaseBrowserService } from './database-browser.service';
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

  open(target: { password: string; host: string }) {
    this.openedHosts.push(target.host);
    return Promise.resolve({ password: target.password });
  }
  readonly openedHosts: string[] = [];
  close() {
    return Promise.resolve();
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
    if (this.failWith) return Promise.reject(this.failWith);
    return Promise.resolve(EMPTY);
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
    browser = new DatabaseBrowserService(repo, connections, runner);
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
});
