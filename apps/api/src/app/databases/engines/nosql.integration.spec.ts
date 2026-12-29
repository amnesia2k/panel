import type { ConnectionTarget } from './database-engine';
import { MemcachedEngine } from './memcached.engine';
import { MongodbEngine } from './mongodb.engine';
import { RedisEngine, ValkeyEngine } from './redis.engine';

/**
 * The key-value and document adapters against real engines. Skipped
 * unless the URLs are set (CI's database-engines job sets them):
 *   DB_TEST_REDIS_URL=redis://127.0.0.1:6379
 *   DB_TEST_VALKEY_URL=redis://127.0.0.1:6380
 *   DB_TEST_MONGO_URL=mongodb://u:p@127.0.0.1:27017/panel_test?authSource=admin
 *   DB_TEST_MEMCACHED=127.0.0.1:11211
 */

jest.setTimeout(60_000);

const ctx = { ticket: '' };

const doc = (json: string | undefined): Record<string, unknown> =>
  JSON.parse(json ?? '{}') as Record<string, unknown>;

function targetFrom(
  url: string,
  engine: ConnectionTarget['engine'],
): ConnectionTarget {
  const parsed = new URL(url.includes('://') ? url : `tcp://${url}`);
  return {
    engine,
    host: parsed.hostname,
    port: Number(parsed.port),
    socket: '',
    database: parsed.pathname.slice(1),
    username: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    tlsMode: 'disable',
    caCert: '',
    sqlitePath: '',
    authSource: parsed.searchParams.get('authSource') ?? '',
  };
}

const redisCases = [
  {
    name: 'Redis',
    url: process.env.DB_TEST_REDIS_URL,
    engine: () => new RedisEngine(),
  },
  {
    name: 'Valkey',
    url: process.env.DB_TEST_VALKEY_URL,
    engine: () => new ValkeyEngine(),
  },
];

for (const c of redisCases) {
  (c.url ? describe : describe.skip)(`${c.name} adapter (real engine)`, () => {
    const engine = c.engine();
    let pool: Awaited<ReturnType<RedisEngine['open']>>;
    const run = (args: string[], readOnly = false) =>
      engine.command(pool, ctx, {
        database: 3,
        args,
        readOnly,
        timeoutMs: 5000,
      });

    beforeAll(async () => {
      pool = await engine.open({
        ...targetFrom(c.url ?? '', engine.id),
        database: '3',
      });
      await run([
        'DEL',
        'panel:s',
        'panel:h',
        'panel:l',
        'panel:z',
        'panel:x',
        'panel:set',
        'panel:c',
        'panel:c2',
      ]);
      await run(['SET', 'panel:s', 'hello', 'PX', '600000']);
      await run(['HSET', 'panel:h', 'a', '1', 'b', '2']);
      await run(['RPUSH', 'panel:l', 'x', 'y', 'z']);
      await run(['ZADD', 'panel:z', '1', 'one', '2', 'two']);
      await run(['SADD', 'panel:set', 'm1', 'm2']);
      await run(['XADD', 'panel:x', '*', 'f', 'v']);
      for (let i = 0; i < 30; i += 1)
        await run(['SET', `panel:n:${i}`, String(i)]);
    });

    afterAll(() => engine.close(pool));

    it('reports its version', async () => {
      expect(await engine.version(pool)).toMatch(/^(Redis|Valkey) \d/);
    });

    it('lists databases and keys by pattern and type', async () => {
      const dbs = await engine.databases(pool);
      expect(dbs.length).toBeGreaterThanOrEqual(16);
      const all = await engine.scan(pool, ctx, {
        database: 3,
        pattern: 'panel:n:*',
        type: '',
        cursor: '',
      });
      expect(all.keys).toHaveLength(30);
      const hashes = await engine.scan(pool, ctx, {
        database: 3,
        pattern: 'panel:*',
        type: 'hash',
        cursor: '',
      });
      expect(hashes.keys.map((k) => k.name)).toEqual(['panel:h']);
    });

    it('reads each type its own way', async () => {
      const open = async (name: string) => {
        const ref = Buffer.from(name).toString('base64');
        return engine.value(pool, ctx, { database: 3, ref, cursor: '' });
      };
      const s = await open('panel:s');
      expect([s.type, s.text]).toEqual(['string', 'hello']);
      expect(s.ttlMs).toBeGreaterThan(0);
      expect(
        (await open('panel:h')).entries?.map((e) => [e.field, e.value]).sort(),
      ).toEqual([
        ['a', '1'],
        ['b', '2'],
      ]);
      expect((await open('panel:l')).entries?.map((e) => e.value)).toEqual([
        'x',
        'y',
        'z',
      ]);
      expect(
        (await open('panel:z')).entries?.map((e) => [e.value, e.score]),
      ).toEqual([
        ['one', '1'],
        ['two', '2'],
      ]);
      expect((await open('panel:set')).entries).toHaveLength(2);
      expect((await open('panel:x')).entries?.[0]?.fields).toEqual({ f: 'v' });
    });

    it('refuses writes on read-only, and runs reads', async () => {
      await expect(run(['SET', 'panel:s', 'x'], true)).rejects.toMatchObject({
        kind: 'read_only',
      });
      expect(await run(['GET', 'panel:s'], true)).toBe('hello');
      expect(await run(['HGET', 'panel:s', 'a'], true)).toEqual({
        error: expect.stringMatching(/WRONGTYPE/) as unknown,
      });
    });

    it('reports its health and lists clients and the slow log', async () => {
      const overview = await engine.overview(pool);
      expect(overview.version).toMatch(/^(Redis|Valkey) \d/);
      expect(overview.connections?.used).toBeGreaterThan(0);
      expect(overview.databases.map((d) => d.name)).toContain('db3');
      expect(overview.health.map((f) => f.label)).toContain('Evicted keys');
      const activity = await engine.activity(pool);
      expect(activity.slow.available).toBe(true);
      expect(Array.isArray(activity.running)).toBe(true);
    });

    it('applies structured changes and never renames over a key', async () => {
      const ref = (k: string) => Buffer.from(k).toString('base64');
      const apply = (change: Parameters<RedisEngine['applyChange']>[2]) =>
        engine.applyChange(pool, ctx, change, 5000);
      const db = { database: 3 };
      await apply({
        ...db,
        kind: 'key.set',
        ref: ref('panel:c'),
        value: 'v1',
        ttl: 600,
      });
      await apply({
        ...db,
        kind: 'key.set',
        ref: ref('panel:c'),
        value: 'v2',
        ttl: 'keep',
      });
      expect(await run(['GET', 'panel:c'])).toBe('v2');
      expect(await run(['TTL', 'panel:c'])).toBeGreaterThan(500);
      await apply({
        ...db,
        kind: 'key.set',
        ref: ref('panel:c2'),
        value: 'x',
        ttl: 'none',
      });
      await expect(
        apply({
          ...db,
          kind: 'key.rename',
          ref: ref('panel:c'),
          newRef: ref('panel:c2'),
        }),
      ).rejects.toThrow(/already exists/);
      expect(await run(['GET', 'panel:c2'])).toBe('x');
      await apply({
        ...db,
        kind: 'key.hashSet',
        ref: ref('panel:h'),
        field: 'c',
        value: '3',
      });
      expect(
        (
          await apply({
            ...db,
            kind: 'key.hashDelete',
            ref: ref('panel:h'),
            fields: ['a', 'zz'],
          })
        ).rowsChanged,
      ).toBe(1);
      await apply({
        ...db,
        kind: 'key.listSet',
        ref: ref('panel:l'),
        index: 0,
        value: 'X',
      });
      await apply({
        ...db,
        kind: 'key.zsetAdd',
        ref: ref('panel:z'),
        member: 'one',
        score: 9,
      });
      expect(await run(['ZSCORE', 'panel:z', 'one'])).toBe('9');
      await expect(
        apply({
          ...db,
          kind: 'key.hashSet',
          ref: ref('panel:s'),
          field: 'f',
          value: 'v',
        }),
      ).rejects.toThrow(/WRONGTYPE/);
      expect(
        (
          await apply({
            ...db,
            kind: 'key.delete',
            refs: [ref('panel:c'), ref('panel:c2'), ref('panel:none')],
          })
        ).rowsChanged,
      ).toBe(2);
    });
  });
}

(process.env.DB_TEST_MONGO_URL ? describe : describe.skip)(
  'MongoDB adapter (real engine)',
  () => {
    const engine = new MongodbEngine();
    let pool: Awaited<ReturnType<MongodbEngine['open']>>;

    beforeAll(async () => {
      pool = await engine.open(
        targetFrom(process.env.DB_TEST_MONGO_URL ?? '', 'mongodb'),
      );
      const users = pool.client.db('panel_test').collection('users');
      await users.deleteMany({});
      await users.insertMany(
        Array.from({ length: 250 }, (_, i) => ({
          n: i,
          email: `u${i}@example.com`,
          tags: i % 2 ? ['odd'] : [],
        })),
      );
      await users.createIndex({ email: 1 }, { unique: true });
    });

    afterAll(() => engine.close(pool));

    it('lists collections and their indexes', async () => {
      expect(await engine.version(pool)).toMatch(/^MongoDB \d/);
      const tree = await engine.tree(pool, ctx, 'panel_test');
      expect(
        tree.collections.find((c) => c.name === 'users')?.estimatedCount,
      ).toBe(250);
      const info = await engine.collection(pool, ctx, {
        database: 'panel_test',
        collection: 'users',
      });
      expect(info.indexes.map((i) => i.name)).toContain('email_1');
      expect(info.fields).toEqual(['_id', 'email', 'n', 'tags']);
    });

    it('pages by _id, and by skip with a sort', async () => {
      const ref = { database: 'panel_test', collection: 'users' };
      const first = await engine.find(pool, ctx, {
        ref,
        filter: '',
        sort: '',
        projection: '',
        cursor: '',
        limit: 100,
        timeoutMs: 5000,
      });
      expect(first.documents).toHaveLength(100);
      expect(first.nextCursor).toMatch(/^id:/);
      const second = await engine.find(pool, ctx, {
        ref,
        filter: '',
        sort: '',
        projection: '',
        cursor: first.nextCursor ?? '',
        limit: 100,
        timeoutMs: 5000,
      });
      expect(doc(second.documents[0]?.json).n).toBe(100);
      const sorted = await engine.find(pool, ctx, {
        ref,
        filter: '{"n": {"$gte": 200}}',
        sort: '{"n": -1}',
        projection: '{"email": 1}',
        cursor: '',
        limit: 10,
        timeoutMs: 5000,
      });
      expect(doc(sorted.documents[0]?.json)).toEqual({
        _id: expect.anything() as unknown,
        email: 'u249@example.com',
      });
      expect(sorted.nextCursor).toBe('skip:10');
    });

    it('runs find, aggregate and count, and refuses $out when read-only', async () => {
      const ref = { database: 'panel_test', collection: 'users' };
      const count = await engine.query(pool, ctx, {
        ref,
        operation: 'count',
        body: '{"tags": "odd"}',
        readOnly: true,
        timeoutMs: 5000,
        maxDocuments: 100,
      });
      expect(count.count).toBe(125);
      const agg = await engine.query(pool, ctx, {
        ref,
        operation: 'aggregate',
        body: '[{"$group": {"_id": null, "total": {"$sum": "$n"}}}]',
        readOnly: true,
        timeoutMs: 5000,
        maxDocuments: 100,
      });
      expect(doc(agg.documents[0]?.json).total).toBe((249 * 250) / 2);
      await expect(
        engine.query(pool, ctx, {
          ref,
          operation: 'aggregate',
          body: '[{"$out": "copy"}]',
          readOnly: true,
          timeoutMs: 5000,
          maxDocuments: 100,
        }),
      ).rejects.toMatchObject({ kind: 'read_only' });
    });

    it('reports its health and lists running operations', async () => {
      const overview = await engine.overview(pool);
      expect(overview.version).toMatch(/^MongoDB \d/);
      expect(overview.uptimeSeconds).toBeGreaterThan(0);
      expect(overview.connections?.used).toBeGreaterThan(0);
      expect(overview.databases.map((d) => d.name)).toContain('panel_test');
      expect(overview.health.map((f) => f.label)).toContain('Queries');
      const activity = await engine.activity(pool);
      expect(Array.isArray(activity.running)).toBe(true);
      // The profiler is off by default: the page says how to turn it on.
      expect(activity.slow.available || activity.slow.howToEnable !== '').toBe(
        true,
      );
      await expect(
        engine.endQuery(pool, ctx, '999999999', 'cancel'),
      ).resolves.toBe(false);
    });

    it('inserts, replaces by _id and deletes documents', async () => {
      const target = { database: 'panel_test', collection: 'edits' };
      await pool.client.db('panel_test').collection('edits').deleteMany({});
      await engine.applyChange(
        pool,
        ctx,
        {
          ...target,
          kind: 'document.insert',
          document: '{"_id": "a", "n": {"$numberLong": "1"}}',
        },
        5000,
      );
      const replaced = await engine.applyChange(
        pool,
        ctx,
        {
          ...target,
          kind: 'document.replace',
          id: '"a"',
          document: '{"n": 2, "when": {"$date": "2026-01-01T00:00:00Z"}}',
        },
        5000,
      );
      expect(replaced.rowsChanged).toBe(1);
      const stored = await pool.client
        .db('panel_test')
        .collection('edits')
        .findOne({ _id: 'a' as never });
      expect(stored?.when).toBeInstanceOf(Date);
      await expect(
        engine.applyChange(
          pool,
          ctx,
          { ...target, kind: 'document.replace', id: '"gone"', document: '{}' },
          5000,
        ),
      ).rejects.toThrow(/gone/);
      const deleted = await engine.applyChange(
        pool,
        ctx,
        { ...target, kind: 'document.delete', ids: ['"a"', '"missing"'] },
        5000,
      );
      expect(deleted.rowsChanged).toBe(1);
    });
  },
);

(process.env.DB_TEST_MEMCACHED ? describe : describe.skip)(
  'Memcached adapter (real engine)',
  () => {
    const engine = new MemcachedEngine();

    it('stores, lists and reads a key', async () => {
      const pool = await engine.open(
        targetFrom(process.env.DB_TEST_MEMCACHED ?? '', 'memcached'),
      );
      expect(await engine.version(pool)).toMatch(/^Memcached \d/);
      const overview = await engine.overview(pool);
      expect(overview.connections?.max).toBeGreaterThan(0);
      expect(overview.health.map((f) => f.label)).toEqual([
        'Memory used',
        'Hit rate',
        'Evictions',
      ]);
      expect(
        await engine.command(pool, ctx, {
          database: 0,
          args: ['set', 'panel:k', 'hello', '600'],
          readOnly: false,
          timeoutMs: 5000,
        }),
      ).toBe('STORED');
      const value = await engine.value(pool, ctx, {
        database: 0,
        ref: Buffer.from('panel:k').toString('base64'),
        cursor: '',
      });
      expect(value.text).toBe('hello');
      const page = await engine.scan(pool, ctx, {
        database: 0,
        pattern: 'panel:*',
        type: '',
        cursor: '',
      });
      expect(page.unsupported ?? page.keys.map((k) => k.name)).toContain(
        'panel:k',
      );
      const ref = Buffer.from('panel:k').toString('base64');
      await engine.applyChange(
        pool,
        ctx,
        { database: 0, kind: 'key.set', ref, value: 'changed', ttl: 600 },
        5000,
      );
      expect(
        (await engine.value(pool, ctx, { database: 0, ref, cursor: '' })).text,
      ).toBe('changed');
      expect(
        (
          await engine.applyChange(
            pool,
            ctx,
            { database: 0, kind: 'key.delete', refs: [ref] },
            5000,
          )
        ).rowsChanged,
      ).toBe(1);
    });
  },
);
