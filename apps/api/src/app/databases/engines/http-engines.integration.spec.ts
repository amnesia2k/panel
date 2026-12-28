import { buildRowsQuery } from '../domain/rows-query';
import { ClickhouseEngine, type ClickhousePool } from './clickhouse.engine';
import { CouchdbEngine, type CouchPool } from './couchdb.engine';
import { ChangeRefusedError } from './data-change';
import type { ConnectionTarget } from './database-engine';
import { ElasticsearchEngine } from './elasticsearch.engine';
import { HttpPool } from './http-transport';
import { InfluxdbEngine, type InfluxPool } from './influxdb.engine';

/**
 * The HTTP adapters (7.5) against real engines. Skipped unless the URLs
 * are set (CI's database-engines job sets them):
 *   DB_TEST_CLICKHOUSE_URL=http://panel:panel-test@127.0.0.1:8123/default
 *   DB_TEST_ELASTIC_URL=http://elastic:panel-test@127.0.0.1:9200
 *   DB_TEST_COUCHDB_URL=http://panel:panel-test@127.0.0.1:5984
 *   DB_TEST_INFLUX_URL=http://admin:panel-test-pw@127.0.0.1:8086/panel (the path is the organisation)
 *   DB_TEST_INFLUX_TOKEN=panel-test-token
 *
 * Each engine's block covers the contract the shared suite will hold
 * (connect, browse, page, query, a change, read-only refusal, timeout,
 * error mapping), so it can move onto that suite as it is.
 */

jest.setTimeout(120_000);

const ctx = { ticket: '' };

function targetFrom(
  url: string,
  engine: ConnectionTarget['engine'],
): ConnectionTarget {
  const parsed = new URL(url);
  return {
    engine,
    host: parsed.hostname,
    port: Number(parsed.port),
    socket: '',
    database: decodeURIComponent(parsed.pathname.slice(1)),
    username: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    tlsMode: 'disable',
    caCert: '',
    sqlitePath: '',
    authSource: '',
  };
}

const CLICKHOUSE_URL = process.env.DB_TEST_CLICKHOUSE_URL;
const ELASTIC_URL = process.env.DB_TEST_ELASTIC_URL;
const COUCHDB_URL = process.env.DB_TEST_COUCHDB_URL;
const INFLUX_URL = process.env.DB_TEST_INFLUX_URL;
const INFLUX_TOKEN = process.env.DB_TEST_INFLUX_TOKEN ?? '';

(CLICKHOUSE_URL ? describe : describe.skip)('ClickHouse adapter (real engine)', () => {
  const engine = new ClickhouseEngine();
  let pool: ClickhousePool;
  const base = () => targetFrom(CLICKHOUSE_URL ?? '', 'clickhouse');
  const run = (sql: string, readOnly = false, timeoutMs = 30_000) =>
    engine.query(pool, ctx, {
      database: '',
      sql,
      readOnly,
      timeoutMs,
      maxRows: 500,
      adHoc: true,
    });

  beforeAll(async () => {
    pool = await engine.open(base());
    await run('DROP TABLE IF EXISTS panel_events');
    await run(
      'CREATE TABLE panel_events (id UInt64, name String, ts DateTime DEFAULT now()) ENGINE = MergeTree ORDER BY id',
    );
    await run(
      "INSERT INTO panel_events (id, name) SELECT number, concat('event ', toString(number)) FROM numbers(1200)",
    );
  });

  afterAll(async () => {
    await run('DROP TABLE IF EXISTS panel_events').catch(() => undefined);
    await engine.close(pool);
  });

  it('connects and reports its version', async () => {
    expect(await engine.version(pool)).toMatch(/^ClickHouse \d+\.\d+/);
  });

  it('lists databases and tables with row estimates', async () => {
    const tree = await engine.tree(pool, ctx, '');
    expect(tree.databases).toContain('default');
    const table = tree.schemas[0]?.tables.find((t) => t.name === 'panel_events');
    expect(table).toMatchObject({ kind: 'table', estimatedRows: 1200 });
  });

  it('describes a table without a primary key to edit by', async () => {
    const info = await engine.table(pool, ctx, {
      database: 'default',
      schema: 'default',
      table: 'panel_events',
    });
    expect(info.columns.map((c) => c.name)).toEqual(['id', 'name', 'ts']);
    expect(info.primaryKey).toEqual([]);
    expect(info.indexes[0]?.definition).toBe('ORDER BY (id)');
    expect(info.ddl).toContain('CREATE TABLE');
  });

  it('pages and filters rows the way the browser builds them', async () => {
    const info = await engine.table(pool, ctx, {
      database: 'default',
      schema: 'default',
      table: 'panel_events',
    });
    const built = buildRowsQuery(engine.dialect, info, {
      sort: 'id',
      dir: 'asc',
      filters: [
        { column: 'name', op: 'contains', filterText: 'EVENT 11' },
        { column: 'name', op: 'ne', filterText: 'event 11' },
      ],
      limit: 5,
    });
    const page = await engine.query(pool, ctx, {
      database: 'default',
      sql: built.sql,
      params: built.params,
      readOnly: true,
      timeoutMs: 30_000,
      maxRows: 5,
      adHoc: false,
    });
    expect(page.rows.map((row) => row[1])).toEqual([
      'event 110',
      'event 111',
      'event 112',
      'event 113',
      'event 114',
    ]);
    expect(page.hasMore).toBe(true);
  });

  it('runs a query, and explains it', async () => {
    const result = await run('SELECT count() FROM panel_events', true);
    // UInt64 comes back quoted in ClickHouse's JSON formats.
    expect(String(result.rows[0]?.[0])).toBe('1200');
    const plan = await engine.explain(pool, ctx, {
      database: 'default',
      sql: 'SELECT name FROM panel_events WHERE id < 10',
      timeoutMs: 10_000,
    });
    expect(plan.length).toBeGreaterThan(0);
  });

  it('a read-only run is refused a change by ClickHouse itself', async () => {
    await expect(
      run("INSERT INTO panel_events (id, name) VALUES (9999, 'x')", true),
    ).rejects.toMatchObject({ kind: 'read_only' });
  });

  it('stops a query at the time limit', async () => {
    await expect(
      run('SELECT count() FROM numbers_mt(1000000000000)', true, 1_000),
    ).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('reports a wrong password as such', async () => {
    const wrong = await engine.open({ ...base(), password: 'not-it' });
    await expect(engine.version(wrong)).rejects.toMatchObject({
      kind: 'wrong_password',
    });
    await engine.close(wrong);
  });

  it('has an overview and lists running queries', async () => {
    const overview = await engine.overview(pool);
    expect(overview.version).toMatch(/^ClickHouse/);
    expect(overview.uptimeSeconds).toBeGreaterThan(0);
    const activity = await engine.activity(pool);
    expect(Array.isArray(activity.running)).toBe(true);
  });
});

(ELASTIC_URL ? describe : describe.skip)('Elasticsearch adapter (real engine)', () => {
  const engine = new ElasticsearchEngine();
  let pool: HttpPool;
  const base = () => targetFrom(ELASTIC_URL ?? '', 'elasticsearch');
  const INDEX = 'panel_test';

  beforeAll(async () => {
    pool = await engine.open(base());
    // Setup only: the adapter never deletes an index.
    await pool.send({ method: 'DELETE', path: `/${INDEX}`, timeoutMs: 30_000 });
    await pool.send({
      method: 'GET',
      path: '/_cluster/health?wait_for_status=yellow&timeout=60s',
      timeoutMs: 70_000,
    });
    for (const [id, name] of [
      ['1', 'blue shoes'],
      ['2', 'red shoes'],
      ['3', 'green hat'],
    ]) {
      await engine.applyChange(
        pool,
        ctx,
        {
          kind: 'search.insert',
          index: INDEX,
          id: id ?? '',
          document: JSON.stringify({ name, kind: 'item' }),
        },
        30_000,
      );
    }
  });

  afterAll(async () => {
    await pool
      .send({ method: 'DELETE', path: `/${INDEX}`, timeoutMs: 30_000 })
      .catch(() => undefined);
    await engine.close(pool);
  });

  it('connects and reports its version', async () => {
    expect(await engine.version(pool)).toMatch(/^(Elasticsearch|OpenSearch) \d/);
  });

  it('lists indices with counts, and shows a mapping', async () => {
    const tree = await engine.indices(pool);
    expect(tree.indices.find((i) => i.name === INDEX)).toMatchObject({ docs: 3 });
    const info = await engine.index(pool, ctx, INDEX);
    expect(info.fields).toEqual(expect.arrayContaining(['kind', 'name']));
  });

  it('pages documents with the search box', async () => {
    const page = await engine.page(pool, ctx, {
      index: INDEX,
      text: 'shoes',
      cursor: '',
      limit: 10,
      timeoutMs: 30_000,
    });
    expect(page.hits.map((h) => h.id).sort()).toEqual(['1', '2']);
    expect(page.hits[0]?.version).toMatch(/^\d+:\d+$/);
  });

  it('runs a query DSL body with aggregations', async () => {
    const result = await engine.query(pool, ctx, {
      index: INDEX,
      body: '{"size": 0, "aggs": {"kinds": {"terms": {"field": "kind.keyword"}}}}',
      timeoutMs: 30_000,
      maxHits: 100,
    });
    expect(result.aggregations).toContain('"item"');
  });

  it('a change is checked against the version shown', async () => {
    const page = await engine.page(pool, ctx, {
      index: INDEX,
      text: 'hat',
      cursor: '',
      limit: 10,
      timeoutMs: 30_000,
    });
    const hit = page.hits[0];
    const change = {
      kind: 'search.replace' as const,
      index: INDEX,
      id: hit?.id ?? '',
      version: hit?.version ?? '',
      document: '{"name": "green cap", "kind": "item"}',
    };
    await engine.applyChange(pool, ctx, change, 30_000);
    // The same, stale version again: refused, not overwritten.
    await expect(engine.applyChange(pool, ctx, change, 30_000)).rejects.toBeInstanceOf(
      ChangeRefusedError,
    );
    const deleted = await engine.applyChange(
      pool,
      ctx,
      { kind: 'search.delete', index: INDEX, documents: [{ id: '2', version: '' }] },
      30_000,
    );
    expect(deleted.rowsChanged).toBe(1);
  });

  it('a missing index and a wrong password map to their errors', async () => {
    await expect(engine.index(pool, ctx, 'panel_nope')).rejects.toMatchObject({
      kind: 'database_missing',
    });
    const wrong = await engine.open({ ...base(), password: 'not-it' });
    await expect(engine.version(wrong)).rejects.toMatchObject({
      kind: 'wrong_password',
    });
    await engine.close(wrong);
  });

  it('has an overview', async () => {
    const overview = await engine.overview(pool);
    expect(overview.health[0]?.value).toMatch(/green|yellow/);
  });
});

(COUCHDB_URL ? describe : describe.skip)('CouchDB adapter (real engine)', () => {
  const engine = new CouchdbEngine();
  let pool: CouchPool;
  const base = () => targetFrom(COUCHDB_URL ?? '', 'couchdb');
  const DB = 'panel_test';

  beforeAll(async () => {
    pool = await engine.open(base());
    // Setup only: the adapter never drops a database.
    await pool.http.send({ method: 'DELETE', path: `/${DB}`, timeoutMs: 30_000 });
    await pool.http.send({ method: 'PUT', path: `/${DB}`, timeoutMs: 30_000 });
    for (let i = 0; i < 5; i += 1) {
      await engine.applyChange(
        pool,
        ctx,
        {
          kind: 'document.insert',
          database: '',
          collection: DB,
          document: JSON.stringify({ _id: `doc${i}`, n: i, type: i % 2 === 0 ? 'even' : 'odd' }),
        },
        30_000,
      );
    }
  });

  afterAll(async () => {
    await pool.http
      .send({ method: 'DELETE', path: `/${DB}`, timeoutMs: 30_000 })
      .catch(() => undefined);
    await engine.close(pool);
  });

  it('connects and lists its databases as collections', async () => {
    expect(await engine.version(pool)).toMatch(/^CouchDB \d/);
    const tree = await engine.tree(pool);
    expect(tree.collections.find((c) => c.name === DB)).toMatchObject({ estimatedCount: 5 });
  });

  it('pages a Mango find by its bookmark', async () => {
    const request = {
      ref: { database: '', collection: DB },
      filter: '',
      sort: '',
      projection: '',
      limit: 3,
      timeoutMs: 30_000,
    };
    const first = await engine.find(pool, ctx, { ...request, cursor: '' });
    expect(first.documents).toHaveLength(3);
    const second = await engine.find(pool, ctx, { ...request, cursor: first.nextCursor ?? '' });
    expect(second.documents).toHaveLength(2);
  });

  it('runs a Mango query from the editor', async () => {
    const result = await engine.query(pool, ctx, {
      ref: { database: '', collection: DB },
      operation: 'find',
      body: '{"selector": {"type": "even"}}',
      readOnly: true,
      timeoutMs: 30_000,
      maxDocuments: 100,
    });
    expect(result.documents).toHaveLength(3);
  });

  it('edits with _rev, refuses a stale one, and deletes', async () => {
    const page = await engine.find(pool, ctx, {
      ref: { database: '', collection: DB },
      filter: '{"_id": "doc1"}',
      sort: '',
      projection: '',
      cursor: '',
      limit: 1,
      timeoutMs: 30_000,
    });
    const doc = page.documents[0];
    const edited = { ...(JSON.parse(doc?.json ?? '{}') as object), n: 100 };
    const change = {
      kind: 'document.replace' as const,
      database: '',
      collection: DB,
      id: doc?.id ?? '',
      document: JSON.stringify(edited),
    };
    await engine.applyChange(pool, ctx, change, 30_000);
    await expect(engine.applyChange(pool, ctx, change, 30_000)).rejects.toBeInstanceOf(
      ChangeRefusedError,
    );
    const deleted = await engine.applyChange(
      pool,
      ctx,
      { kind: 'document.delete', database: '', collection: DB, ids: ['"doc0"', '"doc1"'] },
      30_000,
    );
    expect(deleted.rowsChanged).toBe(2);
  });

  it('a wrong password maps to its error', async () => {
    const wrong = await engine.open({ ...base(), password: 'not-it' });
    // Not tree(): it falls back to the connection's own database on a 401.
    await expect(
      engine.find(wrong, ctx, {
        ref: { database: '', collection: DB },
        filter: '',
        sort: '',
        projection: '',
        cursor: '',
        limit: 1,
        timeoutMs: 10_000,
      }),
    ).rejects.toMatchObject({ kind: 'wrong_password' });
    await engine.close(wrong);
  });

  it('has an overview', async () => {
    const overview = await engine.overview(pool);
    expect(overview.health[0]?.value).toBe('ok');
  });
});

(INFLUX_URL ? describe : describe.skip)('InfluxDB 2 adapter (real engine)', () => {
  const engine = new InfluxdbEngine();
  let pool: InfluxPool;
  let tokenPool: InfluxPool;
  const base = () => targetFrom(INFLUX_URL ?? '', 'influxdb');
  const BUCKET = 'default';
  const now = Math.floor(Date.now() / 1000);

  beforeAll(async () => {
    pool = await engine.open(base());
    tokenPool = await engine.open({ ...base(), username: '', password: INFLUX_TOKEN });
    const lines = Array.from(
      { length: 10 },
      (_, i) => `panel_cpu,host=web${i % 2} usage=${i}.5 ${now - 60 * i}`,
    ).join('\n');
    await engine.applyChange(
      pool,
      ctx,
      { kind: 'points.write', bucket: BUCKET, lines, precision: 's' },
      30_000,
    );
  });

  afterAll(async () => {
    await engine.close(pool);
    await engine.close(tokenPool);
  });

  it('connects with a password and with a token', async () => {
    expect(await engine.version(pool)).toMatch(/^InfluxDB v?2/);
    expect(await engine.version(tokenPool)).toMatch(/^InfluxDB/);
  });

  it('lists buckets, measurements, fields and tags', async () => {
    const tree = await engine.tree(pool);
    expect(tree.buckets.map((b) => b.name)).toContain(BUCKET);
    expect(await engine.measurements(pool, ctx, BUCKET)).toContain('panel_cpu');
    const info = await engine.measurement(pool, ctx, BUCKET, 'panel_cpu');
    expect(info).toMatchObject({ fields: ['usage'], tags: ['host'] });
  });

  it('shows the latest points, newest first', async () => {
    const table = await engine.latest(pool, ctx, {
      bucket: BUCKET,
      measurement: 'panel_cpu',
      rangeSeconds: 3600,
      limit: 5,
      timeoutMs: 30_000,
    });
    expect(table.rows).toHaveLength(5);
    expect(table.columns).toEqual(expect.arrayContaining(['_time', '_value', 'host']));
  });

  it('runs Flux and InfluxQL', async () => {
    const flux = await engine.query(pool, ctx, {
      language: 'flux',
      text: `from(bucket: "${BUCKET}") |> range(start: -1h) |> filter(fn: (r) => r._measurement == "panel_cpu")`,
      bucket: '',
      readOnly: true,
      timeoutMs: 30_000,
      maxRows: 100,
    });
    expect(flux.rows).toHaveLength(10);
    const influxql = await engine.query(tokenPool, ctx, {
      language: 'influxql',
      text: 'SELECT usage FROM panel_cpu',
      bucket: BUCKET,
      readOnly: true,
      timeoutMs: 30_000,
      maxRows: 100,
    });
    expect(influxql.columns).toEqual(expect.arrayContaining(['time', 'usage']));
  });

  it('a read-only connection refuses Flux that writes', async () => {
    await expect(
      engine.query(pool, ctx, {
        language: 'flux',
        text: `from(bucket: "${BUCKET}") |> range(start: -1h) |> to(bucket: "${BUCKET}")`,
        bucket: '',
        readOnly: true,
        timeoutMs: 30_000,
        maxRows: 10,
      }),
    ).rejects.toMatchObject({ kind: 'read_only' });
  });

  it('deletes a time range', async () => {
    await engine.applyChange(
      pool,
      ctx,
      {
        kind: 'points.delete',
        bucket: BUCKET,
        start: new Date((now - 7200) * 1000).toISOString().replace(/\.\d+Z$/, 'Z'),
        stop: new Date((now + 60) * 1000).toISOString().replace(/\.\d+Z$/, 'Z'),
        predicate: '_measurement="panel_cpu"',
      },
      30_000,
    );
    const table = await engine.latest(pool, ctx, {
      bucket: BUCKET,
      measurement: 'panel_cpu',
      rangeSeconds: 3600,
      limit: 5,
      timeoutMs: 30_000,
    });
    expect(table.rows).toHaveLength(0);
  });

  it('a wrong password maps to its error', async () => {
    const wrong = await engine.open({ ...base(), password: 'not-it-at-all' });
    await expect(engine.tree(wrong)).rejects.toMatchObject({ kind: 'wrong_password' });
    await engine.close(wrong);
  });

  it('has an overview', async () => {
    const overview = await engine.overview(pool);
    expect(overview.health[0]?.value).toBe('pass');
  });
});
