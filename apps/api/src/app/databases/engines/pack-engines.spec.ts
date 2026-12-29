import { parseConnectionString } from '../domain/connection-string';
import { ORACLE_TABLE_TOO_NEW, toDatabaseError } from '../domain/database-error';
import { classifyCypher, classifySql } from '../domain/destructive';
import { DriverPackMissingError } from '../domain/driver-packs';
import { buildRowsQuery } from '../domain/rows-query';
import type { DriverLoader } from '../services/driver-packs.service';
import { CassandraEngine, cqlIsRead } from './cassandra.engine';
import type { ConnectionTarget, TableInfo } from './database-engine';
import { mssqlDialect, MssqlEngine, mssqlEndsTransaction } from './mssql.engine';
import { Neo4jEngine } from './neo4j.engine';
import { oracleDialect, OracleEngine, oracleIsQuery, stripTerminator } from './oracle.engine';

/**
 * The driver-pack engines (Phase 7.5) against fake drivers: what they
 * send, how they keep read-only read-only, and how their errors read.
 * The real engines run in CI (pack-engines.integration.spec.ts).
 */

const target = (over: Partial<ConnectionTarget> = {}): ConnectionTarget => ({
  engine: 'mssql',
  host: '203.0.113.7',
  port: 0,
  socket: '',
  servername: 'db.example.com',
  database: 'app',
  username: 'panel_ro',
  password: 'hunter22',
  tlsMode: 'verify',
  caCert: '',
  sqlitePath: '',
  authSource: '',
  ...over,
});

const loader = (module: unknown): DriverLoader => ({ load: () => module });
const ctx = { ticket: '' };

describe('driver pack engines', () => {
  it('ask for their pack when it is not installed', async () => {
    const missing: DriverLoader = {
      load: (pack) => {
        throw new DriverPackMissingError(pack);
      },
    };
    await expect(new MssqlEngine(missing).open(target())).rejects.toBeInstanceOf(DriverPackMissingError);
    await expect(new Neo4jEngine(missing).open(target())).rejects.toBeInstanceOf(DriverPackMissingError);
  });
});

describe('SQL Server', () => {
  /** A fake tedious: records every batch, answers SELECT @@TRANCOUNT with 1. */
  function fakeTedious(trancount = 1) {
    const sent: string[] = [];
    let config: Record<string, unknown> = {};
    class Request {
      private listeners: Record<string, (arg: unknown) => void> = {};
      constructor(
        readonly sql: string,
        readonly done: (error: Error | null, rowCount?: number) => void,
      ) {}
      addParameter() {}
      setTimeout() {}
      on(event: string, listener: (arg: unknown) => void) {
        this.listeners[event] = listener;
        return this;
      }
      emit(event: string, arg: unknown) {
        this.listeners[event]?.(arg);
      }
    }
    class Connection {
      constructor(c: Record<string, unknown>) {
        config = c;
      }
      connect(cb: (e?: Error) => void) {
        cb();
      }
      on() {
        return this;
      }
      close() {}
      cancel() {
        return true;
      }
      execSqlBatch(request: Request) {
        sent.push(request.sql);
        if (request.sql === 'SELECT @@TRANCOUNT AS n') {
          request.emit('columnMetadata', [{ colName: 'n' }]);
          request.emit('row', [{ value: trancount }]);
        }
        request.done(null, 0);
      }
      execSql(request: Request) {
        this.execSqlBatch(request);
      }
    }
    return {
      module: { Connection, Request, TYPES: { NVarChar: 'n', BigInt: 'b', Float: 'f', Bit: 'bit' } },
      sent,
      config: () => config,
    };
  }

  it('checks the certificate against the host name while connecting to the checked address', async () => {
    const fake = fakeTedious();
    const engine = new MssqlEngine(loader(fake.module));
    const pool = await engine.open(target());
    await engine.query(pool, ctx, { database: '', sql: 'SELECT 1', readOnly: true, timeoutMs: 1000, maxRows: 10, adHoc: true });
    expect(fake.config()).toMatchObject({
      server: '203.0.113.7',
      options: { encrypt: true, trustServerCertificate: false, serverName: 'db.example.com', port: 1433 },
    });
  });

  it('runs read-only batches in a transaction it rolls back', async () => {
    const fake = fakeTedious();
    const engine = new MssqlEngine(loader(fake.module));
    const pool = await engine.open(target());
    await engine.query(pool, ctx, { database: '', sql: 'SELECT 1', readOnly: true, timeoutMs: 1000, maxRows: 10, adHoc: true });
    expect(fake.sent).toEqual(['BEGIN TRANSACTION', 'SELECT 1', 'SELECT @@TRANCOUNT AS n', 'ROLLBACK']);
  });

  it('refuses read-only batches that would end the transaction', async () => {
    const fake = fakeTedious();
    const engine = new MssqlEngine(loader(fake.module));
    const pool = await engine.open(target());
    await expect(
      engine.query(pool, ctx, { database: '', sql: 'DELETE FROM t; COMMIT', readOnly: true, timeoutMs: 1000, maxRows: 10, adHoc: true }),
    ).rejects.toMatchObject({ kind: 'read_only' });
    expect(fake.sent).toEqual([]);
    expect(mssqlEndsTransaction("SELECT 'COMMIT' AS x")).toBe(false);
    expect(mssqlEndsTransaction('begin tran; update t set a = 1')).toBe(true);
  });

  it('says so when the batch ended the read-only transaction itself', async () => {
    const fake = fakeTedious(0);
    const engine = new MssqlEngine(loader(fake.module));
    const pool = await engine.open(target());
    await expect(
      engine.query(pool, ctx, { database: '', sql: 'EXEC dbo.commits_inside', readOnly: true, timeoutMs: 1000, maxRows: 10, adHoc: true }),
    ).rejects.toMatchObject({ kind: 'read_only' });
  });

  it('pages with OFFSET … FETCH, ordered even without a sort', () => {
    const info: TableInfo = {
      ref: { database: 'app', schema: 'dbo', table: 'users' },
      kind: 'table',
      columns: [{ name: 'email', type: 'nvarchar(200)', nullable: false, defaultValue: null }],
      primaryKey: [],
      indexes: [],
      foreignKeys: [],
      ddl: '',
    };
    const built = buildRowsQuery(mssqlDialect, info, {
      dir: 'asc',
      filters: [{ column: 'email', op: 'contains', filterText: '50%' }],
      cursor: Buffer.from('{"o":500}').toString('base64url'),
      limit: 500,
    });
    expect(built.sql).toBe(
      "SELECT * FROM [dbo].[users] WHERE CAST([email] AS NVARCHAR(MAX)) LIKE @p1 ESCAPE '\\' ORDER BY (SELECT NULL) OFFSET 500 ROWS FETCH NEXT 501 ROWS ONLY",
    );
    expect(buildRowsQuery(oracleDialect, info, { dir: 'asc', filters: [], limit: 500 }).sql).toBe(
      'SELECT * FROM "dbo"."users" OFFSET 0 ROWS FETCH NEXT 501 ROWS ONLY',
    );
  });

  it('reads JDBC-style connection strings', () => {
    const parsed = parseConnectionString(
      'sqlserver://db.example.com:1433;databaseName=shop;user=app;password=s3cret;encrypt=true;trustServerCertificate=true',
    );
    expect(parsed).toMatchObject({
      engine: 'mssql',
      host: 'db.example.com',
      port: 1433,
      database: 'shop',
      username: 'app',
      password: 's3cret',
      tls: 'require',
    });
    expect(parsed.options.password).toBeUndefined();
  });

  it('maps tedious errors to plain words', () => {
    const kind = (error: object) => toDatabaseError(error, ['hunter22']).kind;
    expect(kind({ code: 'ELOGIN', message: "Login failed for user 'panel_ro'." })).toBe('wrong_password');
    expect(kind({ code: 'ELOGIN', message: 'Cannot open database "x" requested by the login.' })).toBe('database_missing');
    expect(kind({ code: 'ETIMEOUT', message: 'Failed to connect to 10.0.0.5:1433 in 10000ms' })).toBe('unreachable');
    expect(kind({ code: 'ETIMEOUT', message: 'Timeout: Request failed to complete in 30000ms' })).toBe('timeout');
    expect(kind({ code: 'ECANCEL', message: 'Canceled.' })).toBe('cancelled');
    expect(kind({ code: 'ESOCKET', message: 'self-signed certificate in certificate chain' })).toBe('tls_unverified');
  });

  it('flags destructive T-SQL, with [bracketed] names skipped', () => {
    expect(classifySql('DELETE FROM [dbo].[orders]', 'mssql').destructive).toBe(true);
    expect(classifySql('SELECT * FROM [drop table]', 'mssql').destructive).toBe(false);
  });
});

describe('Oracle', () => {
  function fakeOracledb() {
    const sent: string[] = [];
    let attributes: Record<string, unknown> = {};
    const conn = {
      callTimeout: 0,
      execute: (sql: string) => {
        sent.push(sql);
        return Promise.resolve(
          sql.startsWith('SELECT')
            ? { metaData: [{ name: 'X' }], resultSet: { getRows: (() => { let done = false; return () => { const rows = done ? [] : [[1]]; done = true; return Promise.resolve(rows); }; })(), close: () => Promise.resolve() } }
            : {},
        );
      },
      commit: () => {
        sent.push('COMMIT');
        return Promise.resolve();
      },
      rollback: () => {
        sent.push('ROLLBACK');
        return Promise.resolve();
      },
      break: () => Promise.resolve(),
      close: () => Promise.resolve(),
    };
    return {
      module: {
        createPool: (a: Record<string, unknown>) => {
          attributes = a;
          return Promise.resolve({ getConnection: () => Promise.resolve(conn), close: () => Promise.resolve() });
        },
        OUT_FORMAT_ARRAY: 4001,
        NUMBER: 2010,
        CLOB: 2017,
        NCLOB: 2019,
        BLOB: 2019,
        fetchAsString: [],
        fetchAsBuffer: [],
      },
      sent,
      attributes: () => attributes,
    };
  }

  it('connects to the checked address and the service, with TLS when asked', async () => {
    const fake = fakeOracledb();
    await new OracleEngine(loader(fake.module)).open(target({ engine: 'oracle', database: 'FREEPDB1' }));
    expect(fake.attributes()).toMatchObject({ connectString: 'tcps://203.0.113.7:1521/FREEPDB1', poolMax: 3 });
  });

  it('runs read-only queries in a READ ONLY transaction, then rolls back', async () => {
    const fake = fakeOracledb();
    const engine = new OracleEngine(loader(fake.module));
    const pool = await engine.open(target({ engine: 'oracle', tlsMode: 'disable' }));
    const result = await engine.query(pool, ctx, { database: '', sql: 'SELECT 1 FROM dual;', readOnly: true, timeoutMs: 1000, maxRows: 10, adHoc: true });
    expect(result.rows).toEqual([[1]]);
    expect(fake.sent).toEqual(['SET TRANSACTION READ ONLY', 'SELECT 1 FROM dual', 'ROLLBACK']);
  });

  it('runs only SELECT or WITH on read-only connections (DDL commits by itself in Oracle)', async () => {
    expect(oracleIsQuery('WITH a AS (SELECT 1 FROM dual) SELECT * FROM a')).toBe(true);
    expect(oracleIsQuery('DROP TABLE t')).toBe(false);
    expect(oracleIsQuery('SELECT 1 FROM dual; DROP TABLE t')).toBe(false);
    expect(oracleIsQuery("BEGIN EXECUTE IMMEDIATE 'DROP TABLE t'; END;")).toBe(false);
    expect(stripTerminator('SELECT 1 FROM dual ;')).toBe('SELECT 1 FROM dual');
    expect(stripTerminator('BEGIN NULL; END;')).toBe('BEGIN NULL; END;');
    const fake = fakeOracledb();
    const engine = new OracleEngine(loader(fake.module));
    const pool = await engine.open(target({ engine: 'oracle' }));
    await expect(
      engine.query(pool, ctx, { database: '', sql: 'TRUNCATE TABLE t', readOnly: true, timeoutMs: 1000, maxRows: 10, adHoc: true }),
    ).rejects.toMatchObject({ kind: 'read_only' });
  });

  it('maps oracledb errors to plain words', () => {
    const kind = (error: object) => toDatabaseError(error, []).kind;
    expect(kind({ code: 'ORA-01017', errorNum: 1017, message: 'ORA-01017: invalid credential' })).toBe('wrong_password');
    expect(kind({ code: 'ORA-12514', errorNum: 12514, message: 'ORA-12514: listener does not know of service' })).toBe('database_missing');
    expect(kind({ code: 'NJS-511', message: 'NJS-511: connection to listener at host 10.0.0.5 port 1521 was refused' })).toBe('unreachable');
    expect(kind({ code: 'NJS-123', message: 'NJS-123: call timeout of 1000 ms exceeded' })).toBe('timeout');
    expect(kind({ code: 'ORA-01456', errorNum: 1456, message: 'ORA-01456: may not perform insert/delete/update operation inside a READ ONLY transaction' })).toBe('read_only');
  });

  it('explains ORA-01466: a table too new for the read-only snapshot', () => {
    const error = toDatabaseError(
      { code: 'ORA-01466', errorNum: 1466, message: 'ORA-01466: unable to read data - table definition has changed' },
      [],
    );
    expect(error.kind).toBe('query_failed');
    expect(error.message).toBe(ORACLE_TABLE_TOO_NEW);
    expect(error.message).toMatch(/Try again in a few seconds/);
  });
});

describe('Cassandra / ScyllaDB', () => {
  function fakeCassandra(rows: Record<string, unknown>[] = [], pageState: string | null = null) {
    const executed: Array<{ query: string; params: unknown[]; options: Record<string, unknown> }> = [];
    let options: Record<string, unknown> = {};
    class Client {
      constructor(o: Record<string, unknown>) {
        options = o;
      }
      connect() {
        return Promise.resolve();
      }
      execute(query: string, params: unknown[], opts: Record<string, unknown>) {
        executed.push({ query, params, options: opts });
        return Promise.resolve({ rows, columns: [{ name: 'tenant' }], pageState });
      }
      shutdown() {
        return Promise.resolve();
      }
    }
    class AllowListPolicy {
      constructor(
        readonly child: unknown,
        readonly hosts: string[],
      ) {}
    }
    return {
      module: {
        Client,
        auth: { PlainTextAuthProvider: class {} },
        policies: { loadBalancing: { AllowListPolicy, RoundRobinPolicy: class {} } },
        types: {},
      },
      executed,
      options: () => options,
    };
  }

  it('only ever talks to the checked address, never the cluster peers it learns about', async () => {
    const fake = fakeCassandra();
    await new CassandraEngine(loader(fake.module)).open(target({ engine: 'cassandra', port: 9042 }));
    const options = fake.options();
    expect(options.contactPoints).toEqual(['203.0.113.7:9042']);
    expect((options.policies as { loadBalancing: { hosts: string[] } }).loadBalancing.hosts).toEqual(['203.0.113.7:9042']);
    expect(options.sslOptions).toMatchObject({ rejectUnauthorized: true, servername: 'db.example.com' });
  });

  it('runs SELECT only on read-only connections', async () => {
    expect(cqlIsRead('select * from ks.t')).toBe(true);
    expect(cqlIsRead("INSERT INTO ks.t (a) VALUES ('SELECT')")).toBe(false);
    expect(cqlIsRead('BEGIN BATCH DELETE FROM t WHERE a = 1; APPLY BATCH')).toBe(false);
    const fake = fakeCassandra();
    const engine = new CassandraEngine(loader(fake.module));
    const pool = await engine.open(target({ engine: 'cassandra' }));
    await expect(
      engine.query(pool, ctx, { database: '', sql: 'TRUNCATE ks.t', readOnly: true, timeoutMs: 1000, maxRows: 10, adHoc: true }),
    ).rejects.toMatchObject({ kind: 'read_only' });
    expect(fake.executed).toEqual([]);
  });

  it('pages Browse with the driver paging state and binds typed key values', async () => {
    const fake = fakeCassandra([{ tenant: 'acme' }], 'beef');
    const engine = new CassandraEngine(loader(fake.module));
    const pool = await engine.open(target({ engine: 'cassandra' }));
    const info: TableInfo = {
      ref: { database: 'shop', schema: 'shop', table: 'events' },
      kind: 'table',
      columns: [
        { name: 'tenant', type: 'text', nullable: false, defaultValue: null },
        { name: 'n', type: 'bigint', nullable: false, defaultValue: null },
      ],
      primaryKey: ['tenant', 'n'],
      indexes: [],
      foreignKeys: [],
      ddl: '',
      wideColumn: { partitionKey: ['tenant'], clustering: ['n'] },
    };
    const page = await engine.rowsPage(pool, ctx, info, {
      dir: 'asc',
      filters: [
        { column: 'tenant', op: 'eq', filterText: 'acme' },
        { column: 'n', op: 'gt', filterText: '9007199254740993' },
      ],
      limit: 500,
      timeoutMs: 1000,
    });
    expect(fake.executed[0]?.params).toEqual(['acme', 9007199254740993n]);
    expect(fake.executed[0]?.options).toMatchObject({ prepare: true, fetchSize: 500 });
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).not.toBeNull();
  });

  it('maps driver errors to plain words', () => {
    const kind = (error: object) => toDatabaseError(error, []).kind;
    expect(kind({ name: 'NoHostAvailableError', message: 'All host(s) tried', innerErrors: { a: { name: 'AuthenticationError' } } })).toBe('wrong_password');
    expect(kind({ name: 'NoHostAvailableError', message: 'All host(s) tried', innerErrors: {} })).toBe('unreachable');
    expect(kind({ name: 'OperationTimedOutError', message: 'timed out' })).toBe('timeout');
    expect(kind({ name: 'ResponseError', code: 0x2200, message: "Keyspace 'nope' does not exist" })).toBe('database_missing');
  });
});

describe('Neo4j', () => {
  function fakeNeo4j() {
    const sessions: Array<Record<string, unknown>> = [];
    const ran: string[] = [];
    let url = '';
    let config: Record<string, unknown> = {};
    const result = (rows: unknown[][], keys: string[]) => ({
      keys: () => Promise.resolve(keys),
      summary: () => Promise.resolve({ counters: { containsUpdates: () => false, updates: () => ({}) } }),
      async *[Symbol.asyncIterator]() {
        await Promise.resolve();
        for (const row of rows) yield { keys, get: (k: string | number) => row[typeof k === 'number' ? k : keys.indexOf(k)] };
      },
    });
    const module = {
      driver: (u: string, _auth: unknown, c: Record<string, unknown>) => {
        url = u;
        config = c;
        return {
          session: (s: Record<string, unknown>) => {
            sessions.push(s);
            return {
              beginTransaction: () => ({
                run: (q: string) => {
                  ran.push(q);
                  return result([[{ elementId: '4:a:1', labels: ['Person'], properties: { name: 'Ada', born: 1815n } }]], ['n']);
                },
                commit: () => Promise.resolve(),
                rollback: () => Promise.resolve(),
                isOpen: () => true,
              }),
              close: () => Promise.resolve(),
            };
          },
          close: () => Promise.resolve(),
        };
      },
      auth: { basic: () => ({}) },
      session: { READ: 'READ', WRITE: 'WRITE' },
      isNode: (v: unknown) => typeof v === 'object' && v !== null && 'labels' in v,
      isRelationship: () => false,
      isPath: () => false,
    };
    return { module, sessions, ran, url: () => url, config: () => config };
  }

  it('connects with bolt:// to the checked address, never neo4j:// routing', async () => {
    const fake = fakeNeo4j();
    await new Neo4jEngine(loader(fake.module)).open(target({ engine: 'neo4j', tlsMode: 'require' }));
    expect(fake.url()).toBe('bolt://203.0.113.7:7687');
    expect(fake.config()).toMatchObject({ encrypted: 'ENCRYPTION_ON', trust: 'TRUST_ALL_CERTIFICATES', maxConnectionPoolSize: 3 });
  });

  it('runs read-only Cypher in a READ session and returns nodes for the graph view', async () => {
    const fake = fakeNeo4j();
    const engine = new Neo4jEngine(loader(fake.module));
    const pool = await engine.open(target({ engine: 'neo4j', database: '' }));
    const result = await engine.cypher(pool, ctx, { database: '', query: 'MATCH (n) RETURN n', readOnly: true, timeoutMs: 1000, maxRows: 10 });
    expect(fake.sessions[0]).toEqual({ defaultAccessMode: 'READ' });
    expect(result.nodes).toEqual([{ id: '4:a:1', labels: ['Person'], properties: { name: 'Ada', born: '1815' } }]);
    expect(result.columns).toEqual(['n']);
  });

  it('confirms Cypher that deletes everything it matches', () => {
    expect(classifyCypher('MATCH (n) DETACH DELETE n').destructive).toBe(true);
    expect(classifyCypher('MATCH (n:Person) DELETE n').destructive).toBe(true);
    expect(classifyCypher("MATCH (n:Person {name: 'Ada'}) DELETE n").destructive).toBe(false);
    expect(classifyCypher('MATCH (n) WHERE n.temp = true DETACH DELETE n').destructive).toBe(false);
    expect(classifyCypher('DROP INDEX person_name').destructive).toBe(true);
    expect(classifyCypher("RETURN 'DELETE everything'").destructive).toBe(false);
  });

  it('maps driver errors to plain words', () => {
    const kind = (error: object) => toDatabaseError(error, []).kind;
    expect(kind({ code: 'Neo.ClientError.Security.Unauthorized', name: 'Neo4jError', message: 'The client is unauthorized' })).toBe('wrong_password');
    expect(kind({ code: 'Neo.ClientError.Statement.AccessMode', name: 'Neo4jError', message: 'Writing in read access mode not allowed' })).toBe('read_only');
    expect(kind({ code: 'ServiceUnavailable', name: 'Neo4jError', message: 'Could not perform discovery' })).toBe('unreachable');
    expect(kind({ code: 'Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration', name: 'Neo4jError', message: 'timed out' })).toBe('timeout');
  });

  it('reads neo4j+ssc:// strings as "encrypt, accept a self-signed certificate"', () => {
    expect(parseConnectionString('neo4j+ssc://neo4j:pw@graph.example.com:7687').tls).toBe('require');
  });
});
