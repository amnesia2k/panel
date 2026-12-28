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
import type { DatabaseEngine } from '../engines/database-engine';
import {
  connectionsWarn,
  hitRatio,
  num,
  type EndQueryMode,
  type EngineOverview,
} from '../engines/health';
import { mysqlUser, nameValues } from '../engines/mysql.health';
import { pgDialect } from '../engines/postgresql.engine';
import { pgUser } from '../engines/postgresql.health';
import { SqliteDatabasesRepository } from '../repositories/sqlite-databases.repository';
import type { AnyEngine } from '../engines/engine-models';
import { DatabaseAuditService } from './database-audit.service';
import { DatabaseConnectionsService } from './database-connections.service';
import {
  DatabaseHealthService,
  healthCapabilities,
} from './database-health.service';
import { DatabasePoolsService } from './database-pools.service';
import { DatabaseRunnerService } from './database-runner.service';
import { DatabaseSecretsService } from './database-secrets.service';
import { DatabaseUpdatesService } from './database-updates.service';
import { SavedDatabaseProbe } from './saved-database-probe.service';

const admin: RequestSession = {
  idHash: 'h',
  username: 'ada',
  role: 'admin',
  helperTicket: 'ticket-admin',
  csrfToken: 'c',
  expiresAt: new Date(Date.now() + 60_000),
};
const viewer: RequestSession = { ...admin, username: 'vic', role: 'viewer' };

const OVERVIEW: EngineOverview = {
  version: 'PostgreSQL 17.2',
  uptimeSeconds: 60,
  databases: [{ name: 'app', bytes: 8192 }],
  connections: { used: 3, max: 100 },
  health: [],
  replication: { role: 'standalone', detail: '', replicas: [] },
  notes: [],
};

/**
 * A Redis-shaped adapter: health methods on the key-value model, and only
 * "end the client" to stop work.
 */
class FakeKeyValueEngine {
  readonly id = 'redis' as const;
  readonly label = 'Redis';
  readonly model = 'key-value' as const;
  readonly defaultPort = 6379;
  readonly capabilities = {
    schemas: false,
    poolPerDatabase: true,
    cancel: false,
    explain: false,
    listDatabases: true,
  };
  readonly endModes = ['terminate'] as const;
  ended: string[] = [];
  open() {
    return Promise.resolve({});
  }
  close() {
    return Promise.resolve();
  }
  version() {
    return Promise.resolve('Redis 7.4.1');
  }
  overview() {
    return Promise.resolve({ ...OVERVIEW, version: 'Redis 7.4.1' });
  }
  endQuery(_pool: object, _ctx: unknown, id: string) {
    this.ended.push(id);
    return Promise.resolve(true);
  }
}

class FakeEngine implements DatabaseEngine<object> {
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
  ended: Array<[string, EndQueryMode]> = [];
  down = false;
  open() {
    return this.down
      ? Promise.reject(
          Object.assign(new Error('connect ECONNREFUSED'), {
            code: 'ECONNREFUSED',
          }),
        )
      : Promise.resolve({});
  }
  close() {
    return Promise.resolve();
  }
  version() {
    return Promise.resolve('PostgreSQL 17.2');
  }
  tree() {
    return Promise.resolve({ databases: [], current: '', schemas: [] });
  }
  table(): never {
    throw new Error('unused');
  }
  query(): never {
    throw new Error('unused');
  }
  explain() {
    return Promise.resolve([]);
  }
  cancel() {
    return Promise.resolve(true);
  }
  overview() {
    return Promise.resolve(OVERVIEW);
  }
  activity() {
    return Promise.resolve({
      running: [],
      slow: { available: false, source: '', howToEnable: '', queries: [] },
      notes: [],
    });
  }
  endQuery(_pool: object, _ctx: unknown, id: string, mode: EndQueryMode) {
    this.ended.push([id, mode]);
    return Promise.resolve(true);
  }
}

describe('Database health', () => {
  let dir: string;
  let db: DatabaseSync;
  let engine: FakeEngine;
  let kv: FakeKeyValueEngine;
  let pools: DatabasePoolsService;
  let health: DatabaseHealthService;
  let probe: SavedDatabaseProbe;
  let connections: DatabaseConnectionsService;
  let lastAuthAt: string;
  let helper: FakeHelper;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'panel-dbh-'));
    db = new DatabaseSync(':memory:');
    migrate(db, MIGRATIONS);
    const repo = new SqliteDatabasesRepository(db);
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
      .on('audit.record', () => ({}));
    const secrets = new DatabaseSecretsService({
      storage: { data_dir: dir },
    } as unknown as PanelConfig);
    pools = new DatabasePoolsService();
    kv = new FakeKeyValueEngine();
    const runner = new DatabaseRunnerService(
      [engine, kv as unknown as AnyEngine],
      () => Promise.resolve([{ address: '93.184.216.34' }]),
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
    health = new DatabaseHealthService(
      connections,
      runner,
      new DatabaseAuditService(helper),
      new DatabaseUpdatesService(helper),
    );
    probe = new SavedDatabaseProbe(repo, runner);
  });

  afterEach(async () => {
    await pools.onModuleDestroy();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const save = (readOnly = true) =>
    connections.create(admin, {
      name: 'Shop',
      engine: 'postgresql',
      host: 'db.example.com',
      database: 'app',
      username: 'app',
      password: 'pw-123456',
      readOnly,
    });

  it('says which tabs the engine fills', async () => {
    const { id } = await save();
    expect(health.capabilities(id)).toEqual({
      overview: true,
      activity: true,
      endQuery: true,
      endModes: ['cancel', 'terminate'],
      users: false,
    });
    await expect(health.users(admin, id)).rejects.toThrow(
      'PostgreSQL has no accounts to list.',
    );
  });

  it('shows the overview to viewers, but statements and accounts only to admins', async () => {
    const { id } = await save();
    await expect(health.overview(viewer, id)).resolves.toEqual({
      ...OVERVIEW,
      update: null,
    });
    await expect(health.activity(viewer, id)).rejects.toThrow(/Only admins/);
    await expect(health.users(viewer, id)).rejects.toThrow(/Only admins/);
    await expect(health.endQuery(viewer, id, '42', 'cancel')).rejects.toThrow(
      /Only admins/,
    );
  });

  it('needs a fresh password to stop a query, even on a read-only connection', async () => {
    const { id } = await save(true);
    lastAuthAt = new Date(Date.now() - 10 * 60_000).toISOString();
    const refused = await health
      .endQuery(admin, id, '42', 'terminate')
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HttpException);
    expect((refused as HttpException).getResponse()).toMatchObject({
      code: ErrorCodes.REAUTH_REQUIRED,
    });
    expect(engine.ended).toEqual([]);

    lastAuthAt = new Date().toISOString();
    await expect(
      health.endQuery(admin, id, '42', 'terminate'),
    ).resolves.toEqual({ ended: true });
    expect(engine.ended).toEqual([['42', 'terminate']]);
    const audit = helper.calls.find((c) => c.method === 'audit.record');
    expect(audit).toMatchObject({
      params: {
        action: 'databases.queryEnd',
        target: 'Shop (postgresql)',
        detail: 'end session 42',
      },
      ticket: 'ticket-admin',
    });
  });

  it('offers no health tabs for adapters that lack them', () => {
    expect(
      healthCapabilities({ model: 'key-value' } as unknown as AnyEngine),
    ).toEqual({
      overview: false,
      activity: false,
      endQuery: false,
      endModes: [],
      users: false,
    });
  });

  it('fills the tabs for a key-value engine, and only offers how it can stop work', async () => {
    const { id } = await connections.create(admin, {
      name: 'Cache',
      engine: 'redis',
      host: 'cache.example.com',
      database: '0',
      password: 'pw-123456',
    });
    expect(health.capabilities(id)).toMatchObject({
      overview: true,
      activity: false,
      endQuery: true,
      endModes: ['terminate'],
    });
    await expect(health.overview(viewer, id)).resolves.toMatchObject({
      version: 'Redis 7.4.1',
    });
    await expect(health.endQuery(admin, id, '7', 'cancel')).rejects.toThrow(
      /end the session instead/,
    );
    await expect(health.endQuery(admin, id, '7', 'terminate')).resolves.toEqual(
      { ended: true },
    );
    expect(kv.ended).toEqual(['7']);
    // Redis joins the "database unreachable" alert with its overview.
    expect(probe.list().map((c) => c.name)).toContain('Cache');
  });

  it('says when apt has a newer package, only for this server and the engine it names', async () => {
    let asked = 0;
    helper.on('databases.updates', () => {
      asked += 1;
      return {
        updates: [
          {
            engine: 'postgresql',
            package: 'postgresql-16',
            installed: '16.3-1',
            candidate: '16.4-1',
            sameMajor: true,
          },
        ],
      };
    });
    const local = await connections.create(admin, {
      name: 'Local',
      engine: 'postgresql',
      host: '127.0.0.1',
      allowPrivate: true,
      database: 'app',
      username: 'app',
      password: 'pw-123456',
    });
    await expect(health.overview(viewer, local.id)).resolves.toMatchObject({
      update: {
        package: 'postgresql-16',
        candidate: '16.4-1',
        sameMajor: true,
      },
    });
    // Asked once, then kept: apt's lists change on apt update, not every 30 s.
    await health.overview(viewer, local.id);
    expect(asked).toBe(1);
    const { id: remote } = await save();
    await expect(health.overview(viewer, remote)).resolves.toMatchObject({
      update: null,
    });
  });

  it('probes saved connections for the alert, without a session', async () => {
    const { id } = await save();
    expect(probe.list()).toEqual([{ id, name: 'Shop' }]);
    await expect(probe.isUp(id, 1_000)).resolves.toBe(true);
    engine.down = true;
    await expect(probe.isUp(id, 1_000)).resolves.toBe(false);
    await expect(probe.isUp('gone-connection', 1_000)).resolves.toBe(false);
  });
});

describe('health figures', () => {
  it('reads driver numbers and hit rates', () => {
    expect(num('42')).toBe(42);
    expect(num(null)).toBeNull();
    expect(num('x')).toBeNull();
    expect(hitRatio(990, 10)).toBe(99);
    expect(hitRatio(0, 0)).toBeNull();
    expect(connectionsWarn(80, 100)).toBe(true);
    expect(connectionsWarn(10, 100)).toBe(false);
    expect(connectionsWarn(10, null)).toBe(false);
  });

  it('describes a PostgreSQL role in words', () => {
    expect(
      pgUser({
        name: 'app',
        login: true,
        super: false,
        createdb: true,
        createrole: false,
        replication: false,
        bypassrls: false,
        connlimit: -1,
        valid: null,
        member_of: 'app_rw, readers',
      }),
    ).toEqual({
      name: 'app',
      host: '',
      canLogin: true,
      superuser: false,
      attributes: ['create databases', 'member of app_rw, readers'],
    });
  });

  it('describes a MySQL account and reads SHOW STATUS rows', () => {
    expect(
      mysqlUser({
        name: 'app',
        host: 'localhost',
        super: 'N',
        create_db: 'N',
        can_grant: 'Y',
        replication: 'N',
        locked: 'Y',
      }),
    ).toEqual({
      name: 'app',
      host: 'localhost',
      canLogin: false,
      superuser: false,
      attributes: ['grant rights', 'locked'],
    });
    const status = nameValues([
      { Variable_name: 'Uptime', Value: '3600' },
      { Variable_name: 'Threads_connected', Value: '4' },
    ]);
    expect(status.get('uptime')).toBe('3600');
    expect(status.get('threads_connected')).toBe('4');
  });
});
