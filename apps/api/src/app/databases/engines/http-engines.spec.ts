import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseError, toDatabaseError } from '../domain/database-error';
import { ClickhouseEngine } from './clickhouse.engine';
import { CouchdbEngine } from './couchdb.engine';
import { ChangeRefusedError } from './data-change';
import type { ConnectionTarget } from './database-engine';
import { ElasticsearchEngine, OpensearchEngine } from './elasticsearch.engine';
import { HttpPool } from './http-transport';
import { InfluxdbEngine } from './influxdb.engine';

/**
 * The HTTP adapters against small fake servers on 127.0.0.1: what each
 * sends (paths, settings, logins) and how it reads the answers. The real
 * engines run in CI (http-engines.integration.spec.ts).
 */

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

type Handler = (seen: Seen, res: ServerResponse) => void;

const ctx = { ticket: '' };

async function serve(handler: Handler): Promise<{
  server: Server;
  port: number;
  seen: Seen[];
}> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      const request = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body,
      };
      seen.push(request);
      handler(request, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port, seen };
}

function target(port: number, over: Partial<ConnectionTarget> = {}): ConnectionTarget {
  return {
    engine: 'clickhouse',
    host: '127.0.0.1',
    port,
    socket: '',
    servername: 'db.example.com',
    database: '',
    username: 'panel',
    password: 's3cret-pass',
    tlsMode: 'disable',
    caCert: '',
    sqlitePath: '',
    authSource: '',
    ...over,
  };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const servers: Server[] = [];
afterAll(async () => {
  await Promise.all(
    servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  );
});

async function start(handler: Handler) {
  const started = await serve(handler);
  servers.push(started.server);
  return started;
}

describe('HTTP transport', () => {
  it('goes to the checked address and names the host in the Host header', async () => {
    const { port, seen } = await start((_s, res) => json(res, 200, {}));
    const pool = new HttpPool(target(port), 1, {});
    await pool.send({ method: 'GET', path: '/x', timeoutMs: 2_000 });
    expect(seen[0]?.headers.host).toBe(`db.example.com:${port}`);
    pool.close();
  });

  it('stops at the time limit with a timeout error', async () => {
    const { port } = await start(() => undefined);
    const pool = new HttpPool(target(port), 1, {});
    await expect(
      pool.send({ method: 'GET', path: '/', timeoutMs: 200 }),
    ).rejects.toMatchObject({ kind: 'timeout' });
    pool.close();
  });

  it('a closed port is "unreachable"', async () => {
    const { server, port } = await serve(() => undefined);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const pool = new HttpPool(target(port), 1, {});
    const error = await pool
      .send({ method: 'GET', path: '/', timeoutMs: 2_000 })
      .catch((e: unknown) => e);
    expect(toDatabaseError(error, []).kind).toBe('unreachable');
    pool.close();
  });

  it('streams lines and stops reading when told', async () => {
    const { port } = await start((_s, res) => {
      res.writeHead(200);
      res.end('a\nb\nc\nd\n');
    });
    const pool = new HttpPool(target(port), 1, {});
    const lines: string[] = [];
    const response = await pool.send({
      method: 'GET',
      path: '/',
      timeoutMs: 2_000,
      onLine: (line) => {
        lines.push(line);
        return lines.length < 2;
      },
    });
    expect(lines).toEqual(['a', 'b']);
    expect(response.stopped).toBe(true);
    pool.close();
  });
});

describe('ClickHouse adapter', () => {
  const engine = new ClickhouseEngine();

  it('sends readonly=2, the time limit and the login, and reads rows as cells', async () => {
    const { port, seen } = await start((_s, res) => {
      res.writeHead(200);
      res.end('["n","s"]\n["UInt64","String"]\n["1","a"]\n["2","b"]\n["3","c"]\n');
    });
    const pool = await engine.open(target(port, { database: 'shop' }));
    const result = await engine.query(pool, ctx, {
      database: '',
      sql: 'SELECT n, s FROM t',
      params: ['x'],
      readOnly: true,
      timeoutMs: 30_000,
      maxRows: 2,
      adHoc: true,
    });
    expect(result.columns).toEqual(['n', 's']);
    expect(result.rows).toEqual([
      ['1', 'a'],
      ['2', 'b'],
    ]);
    expect(result.hasMore).toBe(true);
    const url = new URL(seen[0]?.url ?? '', 'http://x');
    expect(url.searchParams.get('readonly')).toBe('2');
    expect(url.searchParams.get('database')).toBe('shop');
    expect(url.searchParams.get('max_execution_time')).toBe('30');
    expect(url.searchParams.get('param_p1')).toBe('x');
    expect(seen[0]?.headers['x-clickhouse-user']).toBe('panel');
    expect(seen[0]?.body).toBe('SELECT n, s FROM t');
    // The password never rides in the URL, where proxies log it.
    expect(seen[0]?.url).not.toContain('s3cret');
    await engine.close(pool);
  });

  it('a read-write run sends no readonly and reports written rows', async () => {
    const { port, seen } = await start((_s, res) => {
      res.writeHead(200, {
        'X-ClickHouse-Summary': '{"written_rows":"2"}',
      });
      res.end('');
    });
    const pool = await engine.open(target(port));
    const result = await engine.query(pool, ctx, {
      database: '',
      sql: 'INSERT INTO t VALUES (1), (2)',
      readOnly: false,
      timeoutMs: 5_000,
      maxRows: 10,
      adHoc: true,
    });
    expect(new URL(seen[0]?.url ?? '', 'http://x').searchParams.has('readonly')).toBe(false);
    expect(result).toMatchObject({ rowsAffected: 2, command: 'INSERT', columns: [] });
    await engine.close(pool);
  });

  it("drops its settings once for a login whose profile is read-only", async () => {
    const { port, seen } = await start((s, res) => {
      if (s.url.includes('max_execution_time')) {
        res.writeHead(500, { 'X-ClickHouse-Exception-Code': '164' });
        res.end("Code: 164. DB::Exception: Cannot modify 'max_execution_time' setting in readonly mode. (READONLY)");
        return;
      }
      res.writeHead(200);
      res.end(s.body.includes('getSetting') ? '1\n' : '["v"]\n["String"]\n["25.8"]\n');
    });
    const pool = await engine.open(target(port));
    expect(await engine.version(pool)).toBe('ClickHouse 25.8');
    // The refused try, the profile check, the resend.
    expect(seen).toHaveLength(3);
    expect(pool.settingsLocked).toBe(true);
    await engine.close(pool);
  });

  it('never resends a read-only write without readonly when the profile allows writes', async () => {
    const { port, seen } = await start((s, res) => {
      if (s.body.includes('getSetting')) {
        res.writeHead(200);
        res.end('0\n');
        return;
      }
      res.writeHead(500, { 'X-ClickHouse-Exception-Code': '164' });
      res.end("Code: 164. DB::Exception: Cannot modify 'mutations_sync' setting in readonly mode. (READONLY)");
    });
    const pool = await engine.open(target(port));
    await expect(
      engine.query(pool, ctx, {
        database: '',
        sql: 'DELETE FROM t',
        readOnly: true,
        timeoutMs: 5_000,
        maxRows: 10,
        adHoc: true,
      }),
    ).rejects.toMatchObject({ kind: 'read_only' });
    const writes = seen.filter((r) => !r.body.includes('getSetting'));
    expect(writes).toHaveLength(1);
    expect(new URL(writes[0]?.url ?? '', 'http://x').searchParams.get('readonly')).toBe('2');
    expect(pool.settingsLocked).toBe(false);
    await engine.close(pool);
  });

  it('maps its errors: a wrong password, a missing table', async () => {
    const { port } = await start((s, res) => {
      const code = s.body.includes('nope') ? '60' : '516';
      res.writeHead(code === '516' ? 403 : 404, { 'X-ClickHouse-Exception-Code': code });
      res.end(
        code === '516'
          ? 'Code: 516. DB::Exception: panel: Authentication failed. (AUTHENTICATION_FAILED)'
          : "Code: 60. DB::Exception: Table default.nope doesn't exist. (UNKNOWN_TABLE)",
      );
    });
    const pool = await engine.open(target(port));
    await expect(engine.version(pool)).rejects.toMatchObject({ kind: 'wrong_password' });
    await expect(
      engine.query(pool, ctx, {
        database: '',
        sql: 'SELECT * FROM nope',
        readOnly: true,
        timeoutMs: 5_000,
        maxRows: 10,
        adHoc: true,
      }),
    ).rejects.toMatchObject({ kind: 'query_failed', message: expect.stringContaining('nope') as unknown });
    await engine.close(pool);
  });

  it('Cancel closes the request and sends KILL QUERY for its id', async () => {
    const { port, seen } = await start((s, res) => {
      if (s.body.startsWith('KILL')) {
        res.writeHead(200);
        res.end('["kill_status"]\n["String"]\n["waiting"]\n');
      }
      // The SELECT never answers: it runs until cancelled.
    });
    const pool = await engine.open(target(port));
    const running = engine.query(pool, ctx, {
      database: '',
      sql: 'SELECT sleep(3)',
      readOnly: true,
      timeoutMs: 10_000,
      maxRows: 10,
      queryId: 'query-123456',
      adHoc: true,
    });
    const outcome = running.catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await engine.cancel(pool, 'query-123456')).toBe(true);
    expect(await outcome).toMatchObject({ kind: 'cancelled' });
    const kill = seen.find((s) => s.body.startsWith('KILL'));
    expect(new URL(kill?.url ?? '', 'http://x').searchParams.get('param_p1')).toBe('query-123456');
    expect(await engine.cancel(pool, 'query-123456')).toBe(false);
    await engine.close(pool);
  });

  it('reports no primary key, so rows are never named by a non-unique one', async () => {
    const { port } = await start((s, res) => {
      res.writeHead(200);
      if (s.body.includes('FROM system.tables'))
        res.end('["engine","sorting_key","primary_key"]\n["String","String","String"]\n["MergeTree","id, ts","id"]\n');
      else if (s.body.includes('FROM system.columns'))
        res.end('["name","type","default_kind","default_expression"]\n["String","String","String","String"]\n["id","UInt64","",""]\n["ts","DateTime","DEFAULT","now()"]\n');
      else if (s.body.startsWith('SHOW CREATE'))
        res.end('["statement"]\n["String"]\n["CREATE TABLE t"]\n');
      else res.end('["name","type","expr"]\n["String","String","String"]\n');
    });
    const pool = await engine.open(target(port));
    const info = await engine.table(pool, ctx, { database: 'default', schema: '', table: 't' });
    expect(info.primaryKey).toEqual([]);
    expect(info.indexes.map((i) => i.definition)).toEqual(['ORDER BY (id, ts)', 'PRIMARY KEY (id)']);
    expect(info.columns[1]).toMatchObject({ name: 'ts', defaultValue: 'DEFAULT now()' });
    expect(info.ddl).toBe('CREATE TABLE t');
    await engine.close(pool);
  });
});

describe('Elasticsearch and OpenSearch adapter', () => {
  const engine = new ElasticsearchEngine();

  it('names the distribution from its version answer', async () => {
    const { port } = await start((_s, res) =>
      json(res, 200, { version: { number: '2.17.0', distribution: 'opensearch' } }),
    );
    const pool = await new OpensearchEngine().open(target(port));
    expect(await engine.version(pool)).toBe('OpenSearch 2.17.0');
    pool.close();
  });

  it('logs in with an API key when there is no user', async () => {
    const { port, seen } = await start((_s, res) => json(res, 200, { version: { number: '8.15.0' } }));
    const pool = await engine.open(target(port, { username: '', password: 'key-abc' }));
    await engine.version(pool);
    expect(seen[0]?.headers.authorization).toBe('ApiKey key-abc');
    pool.close();
  });

  it('pages with the simple search box and keeps each hit\'s version', async () => {
    const { port, seen } = await start((_s, res) =>
      json(res, 200, {
        took: 3,
        hits: {
          total: { value: 250, relation: 'eq' },
          hits: Array.from({ length: 100 }, (_, i) => ({
            _index: 'products',
            _id: `p${i}`,
            _score: 1,
            _seq_no: i,
            _primary_term: 1,
            _source: { name: `item ${i}` },
          })),
        },
      }),
    );
    const pool = await engine.open(target(port));
    const page = await engine.page(pool, ctx, {
      index: 'products',
      text: 'blue shoes',
      cursor: '',
      limit: 100,
      timeoutMs: 30_000,
    });
    expect(page.hits[0]).toMatchObject({ id: 'p0', index: 'products', version: '0:1' });
    expect(page.total).toBe(250);
    expect(page.nextCursor).not.toBeNull();
    expect(seen[0]?.url).toBe('/products/_search?timeout=30s');
    expect(JSON.parse(seen[0]?.body ?? '{}')).toMatchObject({
      from: 0,
      size: 100,
      seq_no_primary_term: true,
      query: { simple_query_string: { query: 'blue shoes' } },
    });
    pool.close();
  });

  it('caps a DSL query at the page size and keeps it a _search', async () => {
    const { port, seen } = await start((_s, res) =>
      json(res, 200, { took: 1, hits: { total: 0, hits: [] }, aggregations: { by: { buckets: [] } } }),
    );
    const pool = await engine.open(target(port));
    const result = await engine.query(pool, ctx, {
      index: 'logs-*',
      body: '{"size": 10000, "aggs": {"by": {"terms": {"field": "level"}}}}',
      timeoutMs: 5_000,
      maxHits: 100,
    });
    expect(result.aggregations).toContain('buckets');
    expect(seen[0]?.url.startsWith('/logs-*/_search')).toBe(true);
    expect((JSON.parse(seen[0]?.body ?? '{}') as { size?: number }).size).toBe(100);
    pool.close();
  });

  it('a replace is checked against the version shown, and a conflict refuses it', async () => {
    const { port, seen } = await start((_s, res) =>
      json(res, 409, { error: { type: 'version_conflict_engine_exception', reason: 'conflict' } }),
    );
    const pool = await engine.open(target(port));
    const change = {
      kind: 'search.replace' as const,
      index: 'products',
      id: 'p/1',
      version: '7:2',
      document: '{"name":"new"}',
    };
    expect(engine.previewChange(change).statement).toContain(
      'PUT /products/_doc/p%2F1?if_seq_no=7&if_primary_term=2',
    );
    await expect(engine.applyChange(pool, ctx, change, 5_000)).rejects.toBeInstanceOf(ChangeRefusedError);
    expect(seen[0]?.method).toBe('PUT');
    pool.close();
  });

  it('refuses a change to a pattern, and an index name that is an API', () => {
    expect(() =>
      engine.previewChange({ kind: 'search.delete', index: 'logs-*', documents: [{ id: 'a', version: '' }] }),
    ).toThrow(ChangeRefusedError);
    expect(() =>
      engine.previewChange({ kind: 'search.insert', index: '_security', id: '', document: '{}' }),
    ).toThrow();
  });

  it('a missing index is "missing", a 401 a wrong login', async () => {
    const { port } = await start((s, res) =>
      s.url.startsWith('/nope')
        ? json(res, 404, { error: { type: 'index_not_found_exception', reason: 'no such index [nope]' } })
        : json(res, 401, { error: { type: 'security_exception', reason: 'unable to authenticate' } }),
    );
    const pool = await engine.open(target(port));
    await expect(engine.index(pool, ctx, 'nope')).rejects.toMatchObject({ kind: 'database_missing' });
    await expect(engine.version(pool)).rejects.toMatchObject({ kind: 'wrong_password' });
    pool.close();
  });
});

describe('CouchDB adapter', () => {
  const engine = new CouchdbEngine();

  it('lists databases as collections, with their counts', async () => {
    const { port } = await start((s, res) => {
      if (s.url === '/_all_dbs') return json(res, 200, ['_users', 'shop']);
      if (s.url === '/_dbs_info')
        return json(res, 200, [
          { key: '_users', info: { doc_count: 1 } },
          { key: 'shop', info: { doc_count: 42 } },
        ]);
      json(res, 404, {});
    });
    const pool = await engine.open(target(port));
    const tree = await engine.tree(pool);
    expect(tree.collections).toEqual([
      { name: 'shop', kind: 'collection', estimatedCount: 42 },
      { name: '_users', kind: 'collection', estimatedCount: 1 },
    ]);
    await engine.close(pool);
  });

  it('falls back to the named database when the login may not list them', async () => {
    const { port } = await start((s, res) =>
      s.url === '/_all_dbs' ? json(res, 403, { error: 'forbidden' }) : json(res, 200, []),
    );
    const pool = await engine.open(target(port, { database: 'shop' }));
    expect((await engine.tree(pool)).collections.map((c) => c.name)).toEqual(['shop']);
    await engine.close(pool);
  });

  it('pages a Mango find with its bookmark', async () => {
    const { port, seen } = await start((_s, res) =>
      json(res, 200, { docs: [{ _id: 'a', _rev: '1-x' }, { _id: 'b', _rev: '1-y' }], bookmark: 'bm2' }),
    );
    const pool = await engine.open(target(port));
    const page = await engine.find(pool, ctx, {
      ref: { database: '', collection: 'shop' },
      filter: '{"type":"order"}',
      sort: '',
      projection: '',
      cursor: 'bm1',
      limit: 2,
      timeoutMs: 5_000,
    });
    expect(page.documents.map((d) => d.id)).toEqual(['"a"', '"b"']);
    expect(page.nextCursor).toBe('bm2');
    expect(JSON.parse(seen[0]?.body ?? '{}')).toEqual({ selector: { type: 'order' }, limit: 2, bookmark: 'bm1' });
    await engine.close(pool);
  });

  it('has no aggregate or count', async () => {
    const pool = await engine.open(target(1));
    await expect(
      engine.query(pool, ctx, {
        ref: { database: '', collection: 'shop' },
        operation: 'aggregate',
        body: '[]',
        readOnly: true,
        timeoutMs: 1_000,
        maxDocuments: 10,
      }),
    ).rejects.toBeInstanceOf(DatabaseError);
    await engine.close(pool);
  });

  it('a replace keeps _rev, and a 409 says the document changed', async () => {
    const { port } = await start((_s, res) => json(res, 409, { error: 'conflict', reason: 'Document update conflict.' }));
    const pool = await engine.open(target(port));
    await expect(
      engine.previewChange({ kind: 'document.replace', database: '', collection: 'shop', id: '"a"', document: '{"x":1}' }),
    ).rejects.toThrow(/_rev/);
    await expect(
      engine.applyChange(pool, ctx, { kind: 'document.replace', database: '', collection: 'shop', id: '"a"', document: '{"_rev":"1-x","x":1}' }, 5_000),
    ).rejects.toBeInstanceOf(ChangeRefusedError);
    await engine.close(pool);
  });

  it('deletes by the current revisions', async () => {
    const { port, seen } = await start((s, res) => {
      if (s.url.endsWith('/_all_docs'))
        return json(res, 200, { rows: [{ id: 'a', value: { rev: '3-z' } }, { key: 'gone', error: 'not_found' }] });
      json(res, 201, [{ ok: true, id: 'a' }]);
    });
    const pool = await engine.open(target(port));
    const result = await engine.applyChange(
      pool,
      ctx,
      { kind: 'document.delete', database: '', collection: 'shop', ids: ['"a"', '"gone"'] },
      5_000,
    );
    expect(result.rowsChanged).toBe(1);
    expect(JSON.parse(seen[1]?.body ?? '{}')).toEqual({ docs: [{ _id: 'a', _rev: '3-z', _deleted: true }] });
    await engine.close(pool);
  });
});

describe('InfluxDB adapter', () => {
  const engine = new InfluxdbEngine();
  const csv = [
    '#datatype,string,long,dateTime:RFC3339,double,string',
    '#group,false,false,false,false,true',
    '#default,_result,,,,',
    ',result,table,_time,_value,_measurement',
    ',,0,2026-01-01T00:00:00Z,1.5,cpu',
    '',
  ].join('\r\n');

  it('signs in with a user and password, and sends the session cookie', async () => {
    const { port, seen } = await start((s, res) => {
      if (s.url === '/api/v2/signin') {
        res.writeHead(204, { 'Set-Cookie': 'influxdb-oss-session=abc123; Path=/; HttpOnly' });
        return res.end();
      }
      if (s.url.startsWith('/api/v2/orgs')) return json(res, 200, { orgs: [{ name: 'panel' }] });
      if (s.url === '/health') return json(res, 200, { status: 'pass', version: '2.7.11' });
      if (s.url.startsWith('/api/v2/query')) {
        res.writeHead(200, { 'Content-Type': 'text/csv' });
        return res.end(csv);
      }
      json(res, 404, {});
    });
    const pool = await engine.open(target(port, { username: 'admin', password: 'pw' }));
    expect(await engine.version(pool)).toBe('InfluxDB 2.7.11');
    const table = await engine.query(pool, ctx, {
      language: 'flux',
      text: 'from(bucket: "default") |> range(start: -1h)',
      bucket: '',
      readOnly: true,
      timeoutMs: 5_000,
      maxRows: 100,
    });
    expect(table.columns).toEqual(['table', '_time', '_value', '_measurement']);
    expect(table.rows).toEqual([[0, '2026-01-01T00:00:00Z', 1.5, 'cpu']]);
    const query = seen.find((s) => s.url.startsWith('/api/v2/query'));
    expect(query?.headers.cookie).toBe('influxdb-oss-session=abc123');
    expect(query?.url).toBe('/api/v2/query?org=panel');
    await engine.close(pool);
  });

  it('uses the password as a token when there is no user', async () => {
    const { port, seen } = await start((_s, res) => json(res, 200, { orgs: [{ name: 'o' }], status: 'pass', version: '2.7' }));
    const pool = await engine.open(target(port, { username: '', password: 'tok' }));
    await engine.version(pool);
    expect(seen.every((s) => s.headers.authorization === 'Token tok')).toBe(true);
    await engine.close(pool);
  });

  it('a read-only connection refuses a query that writes, before sending it', async () => {
    const { port, seen } = await start((_s, res) => json(res, 200, {}));
    const pool = await engine.open(target(port, { username: '', password: 'tok', database: 'o' }));
    await expect(
      engine.query(pool, ctx, {
        language: 'flux',
        text: 'from(bucket: "a") |> range(start: -1h) |> to(bucket: "b")',
        bucket: '',
        readOnly: true,
        timeoutMs: 1_000,
        maxRows: 10,
      }),
    ).rejects.toMatchObject({ kind: 'read_only' });
    await expect(
      engine.query(pool, ctx, {
        language: 'influxql',
        text: 'DROP MEASUREMENT cpu',
        bucket: 'a',
        readOnly: true,
        timeoutMs: 1_000,
        maxRows: 10,
      }),
    ).rejects.toMatchObject({ kind: 'read_only' });
    expect(seen).toHaveLength(0);
    await engine.close(pool);
  });

  it('reads InfluxQL series into one table', async () => {
    const { port } = await start((_s, res) =>
      json(res, 200, {
        results: [
          {
            statement_id: 0,
            series: [{ name: 'cpu', tags: { host: 'a' }, columns: ['time', 'usage'], values: [[1767225600000, 2]] }],
          },
        ],
      }),
    );
    const pool = await engine.open(target(port, { username: '', password: 'tok', database: 'o' }));
    const table = await engine.query(pool, ctx, {
      language: 'influxql',
      text: 'SELECT usage FROM cpu GROUP BY host',
      bucket: 'default',
      readOnly: true,
      timeoutMs: 1_000,
      maxRows: 10,
    });
    expect(table.columns).toEqual(['name', 'host', 'time', 'usage']);
    expect(table.rows).toEqual([['cpu', 'a', '2026-01-01T00:00:00.000Z', 2]]);
    await engine.close(pool);
  });

  it('previews a write and a delete; the delete is destructive', () => {
    const write = engine.previewChange({ kind: 'points.write', bucket: 'b', lines: 'cpu usage=1', precision: 's' });
    expect(write.destructive).toBe(false);
    expect(write.statement).toContain('cpu usage=1');
    const del = engine.previewChange({
      kind: 'points.delete',
      bucket: 'b',
      start: '2026-01-01T00:00:00Z',
      stop: '2026-01-02T00:00:00Z',
      predicate: '_measurement="cpu"',
    });
    expect(del.destructive).toBe(true);
    // The audit log keeps the shape, not the predicate's values.
    expect(del.audited).not.toContain('cpu');
    expect(() =>
      engine.previewChange({ kind: 'points.delete', bucket: 'b', start: '2026-01-02T00:00:00Z', stop: '2026-01-01T00:00:00Z', predicate: '' }),
    ).toThrow(/before/);
  });
});
