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
import type { DocumentChange, KeyChange } from '../engines/data-change';
import type { KvCommandRequest } from '../engines/key-value-engine';
import { MongodbEngine, type MongoPool } from '../engines/mongodb.engine';
import { RedisEngine, type RedisPool } from '../engines/redis.engine';
import { SqliteDatabasesRepository } from '../repositories/sqlite-databases.repository';
import { DatabaseAuditService } from './database-audit.service';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseDocumentsService } from './database-documents.service';
import { DatabaseKeyValueService } from './database-key-value.service';
import { DatabasePoolsService } from './database-pools.service';
import { DatabaseRunnerService } from './database-runner.service';
import { DatabaseSecretsService } from './database-secrets.service';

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
  role: 'viewer',
  helperTicket: 't-v',
};

/** The real command building, with the server replaced by a record. */
class FakeRedis extends RedisEngine {
  readonly applied: KeyChange[] = [];
  readonly commands: string[][] = [];
  override open(): Promise<RedisPool> {
    return Promise.resolve({} as RedisPool);
  }
  override close(): Promise<void> {
    return Promise.resolve();
  }
  override applyChange(_pool: RedisPool, _ctx: unknown, change: KeyChange) {
    this.applied.push(change);
    return Promise.resolve({ rowsChanged: 1 });
  }
  override command(_pool: RedisPool, _ctx: unknown, request: KvCommandRequest) {
    this.commands.push(request.args);
    return Promise.resolve('OK');
  }
}

/** The real Extended JSON checks, with the server replaced by a record. */
class FakeMongo extends MongodbEngine {
  readonly applied: DocumentChange[] = [];
  override open(): Promise<MongoPool> {
    return Promise.resolve({ database: 'shop' } as MongoPool);
  }
  override close(): Promise<void> {
    return Promise.resolve();
  }
  override applyChange(
    _pool: MongoPool,
    _ctx: unknown,
    change: DocumentChange,
  ) {
    this.applied.push(change);
    return Promise.resolve({ rowsChanged: 1 });
  }
  override query() {
    return Promise.resolve({ documents: [], hasMore: false, count: null });
  }
}

describe('NoSQL changes (7.3)', () => {
  let dir: string;
  let db: DatabaseSync;
  let helper: FakeHelper;
  let pools: DatabasePoolsService;
  let connections: DatabaseConnectionsService;
  let keyValue: DatabaseKeyValueService;
  let documents: DatabaseDocumentsService;
  let redis: FakeRedis;
  let mongo: FakeMongo;
  let lastAuthAt: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'panel-nosql-'));
    db = new DatabaseSync(':memory:');
    migrate(db, MIGRATIONS);
    const repo = new SqliteDatabasesRepository(db);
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
    redis = new FakeRedis();
    mongo = new FakeMongo();
    const runner = new DatabaseRunnerService(
      [redis, mongo],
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
    const audit = new DatabaseAuditService(helper);
    keyValue = new DatabaseKeyValueService(repo, connections, runner, audit);
    documents = new DatabaseDocumentsService(repo, connections, runner, audit);
  });

  afterEach(async () => {
    await pools.onModuleDestroy();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const audits = () =>
    helper.calls.filter((call) => call.method === 'audit.record');
  const code = (error: unknown) =>
    ((error as HttpException).getResponse() as { code?: number }).code;
  const saveRedis = (readOnly = false) =>
    connections.create(admin, {
      name: 'Cache',
      engine: 'redis',
      host: 'cache.example.com',
      database: '0',
      readOnly,
    });
  const saveMongo = () =>
    connections.create(admin, {
      name: 'Docs',
      engine: 'mongodb',
      host: 'mongo.example.com',
      database: 'shop',
      readOnly: false,
    });
  const ref = Buffer.from('user:1').toString('base64');

  it('previews a key change as the exact command, and applies it with an audit entry free of values', async () => {
    const cache = await saveRedis();
    const dto = {
      database: 0,
      kind: 'key.set' as const,
      ref,
      cellValue: 'Ada',
      ttl: 60,
    };
    expect(keyValue.previewChange(admin, cache.id, dto)).toEqual({
      statement: 'SET user:1 Ada EX 60',
      destructive: false,
    });
    await expect(keyValue.applyChange(admin, cache.id, dto)).resolves.toEqual({
      rowsChanged: 1,
      statement: 'SET user:1 Ada EX 60',
    });
    expect(redis.applied).toHaveLength(1);
    const [entry] = audits();
    expect(entry?.params).toMatchObject({
      action: 'databases.change',
      target: 'Cache (redis) › db0',
      detail: 'SET ? ? ? ?',
      rows: 1,
    });
    expect(JSON.stringify(entry)).not.toContain('Ada');
  });

  it('refuses a key change for a viewer, a read-only connection or a stale password', async () => {
    const dto = { database: 0, kind: 'key.delete' as const, refs: [ref] };
    const writable = await saveRedis();
    const readOnly = await saveRedis(true);
    await expect(
      keyValue.applyChange(viewer, writable.id, dto),
    ).rejects.toThrow(HttpException);
    await expect(keyValue.applyChange(admin, readOnly.id, dto)).rejects.toThrow(
      HttpException,
    );
    lastAuthAt = new Date(Date.now() - 10 * 60_000).toISOString();
    const stale = await keyValue
      .applyChange(admin, writable.id, dto)
      .catch((e: unknown) => e);
    expect(code(stale)).toBe(ErrorCodes.REAUTH_REQUIRED);
    expect(redis.applied).toHaveLength(0);
  });

  it('says what a key change is missing', async () => {
    const cache = await saveRedis();
    const missing = (() => {
      try {
        return keyValue.previewChange(admin, cache.id, {
          database: 0,
          kind: 'key.hashSet',
          ref,
          cellValue: 'v',
        });
      } catch (error) {
        return error;
      }
    })();
    expect(code(missing)).toBe(ErrorCodes.DATABASE_CHANGE_REFUSED);
  });

  it("asks for the connection's name before FLUSHALL from the console, and audits console writes", async () => {
    const cache = await saveRedis();
    const refused = await keyValue
      .command(admin, cache.id, {
        database: 0,
        command: 'FLUSHALL',
        allowWrites: true,
      })
      .catch((e: unknown) => e);
    expect((refused as HttpException).getResponse()).toMatchObject({
      code: ErrorCodes.DATABASE_CONFIRM_REQUIRED,
      details: { confirmName: 'Cache' },
    });
    expect(redis.commands).toHaveLength(0);
    await keyValue.command(admin, cache.id, {
      database: 0,
      command: 'FLUSHALL',
      allowWrites: true,
      confirm: 'Cache',
    });
    await keyValue.command(admin, cache.id, {
      database: 0,
      command: 'SET secret hunter2',
      allowWrites: true,
    });
    expect(
      audits().map((a) => (a.params as { detail: string }).detail),
    ).toEqual(['FLUSHALL', 'SET ? ?']);
    expect(JSON.stringify(audits())).not.toContain('hunter2');
  });

  it('checks a document as Extended JSON and keeps its _id', async () => {
    const docs = await saveMongo();
    const id = '{"$oid":"65a1b2c3d4e5f60718293a4b"}';
    const preview = await documents.previewChange(admin, docs.id, {
      collection: 'users',
      kind: 'document.replace',
      documentId: id,
      documentJson: '{"name": "Ada", "visits": {"$numberLong": "5"}}',
    });
    expect(preview.statement).toContain(
      'db.getCollection("users").replaceOne({"_id":{"$oid":"65a1b2c3d4e5f60718293a4b"}}',
    );
    expect(preview.statement).toContain('"name": "Ada"');
    for (const documentJson of [
      '{"_id": {"$oid": "000000000000000000000000"}, "name": "Ada"}',
      '{"name": ',
      '[1, 2]',
    ]) {
      const refused = await documents
        .previewChange(admin, docs.id, {
          collection: 'users',
          kind: 'document.replace',
          documentId: id,
          documentJson,
        })
        .catch((e: unknown) => e);
      expect(code(refused)).toBe(ErrorCodes.DATABASE_CHANGE_REFUSED);
    }
  });

  it('deletes documents by _id with an audit entry, and asks before a pipeline with $out', async () => {
    const docs = await saveMongo();
    const result = await documents.applyChange(admin, docs.id, {
      collection: 'users',
      kind: 'document.delete',
      documentIds: ['{"$oid":"65a1b2c3d4e5f60718293a4b"}', '"plain-string-id"'],
    });
    expect(result.statement).toContain('.deleteMany({"_id":{"$in":[');
    expect(audits()[0]?.params).toMatchObject({
      action: 'databases.change',
      target: 'Docs (mongodb) › users',
      detail: 'deleteMany users {"_id":{"$in":[{"$oid":"?"},"?"]}}',
    });

    const pipeline = '[{"$match": {}}, {"$out": "archive"}]';
    const refused = await documents
      .query(admin, docs.id, {
        collection: 'users',
        operation: 'aggregate',
        body: pipeline,
        allowWrites: true,
      })
      .catch((e: unknown) => e);
    expect((refused as HttpException).getResponse()).toMatchObject({
      code: ErrorCodes.DATABASE_CONFIRM_REQUIRED,
      details: { confirmName: 'shop' },
    });
    await documents.query(admin, docs.id, {
      collection: 'users',
      operation: 'aggregate',
      body: pipeline,
      allowWrites: true,
      confirm: 'shop',
    });
    expect(audits()[1]?.params).toMatchObject({ action: 'databases.query' });
  });
});
