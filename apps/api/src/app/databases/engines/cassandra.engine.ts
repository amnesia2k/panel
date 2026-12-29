import { Inject, Injectable } from '@nestjs/common';
import { CONNECT_TIMEOUT_MS } from '../databases.constants';
import { CellCollector } from '../domain/cells';
import { DatabaseError } from '../domain/database-error';
import { sqlTokens } from '../domain/destructive';
import { RowsQueryError } from '../domain/rows-query';
import {
  buildWideColumnRows,
  decodePageState,
  encodePageState,
  quoteCql,
  type WideColumnParam,
} from '../domain/wide-column-rows';
import {
  DRIVER_LOADER,
  type DriverLoader,
} from '../services/driver-packs.service';
import type {
  CallContext,
  ConnectionTarget,
  DatabaseEngine,
  DatabaseTree,
  EngineRowsRequest,
  ExplainNode,
  QueryRequest,
  QueryResult,
  SqlDialect,
  TableInfo,
  TableRef,
} from './database-engine';
import { plainValue, valueText } from './driver-values';
import type { EngineOverview } from './health';
import { HEALTH_TIMEOUT_MS } from './health';

// The few parts of cassandra-driver (the Cassandra/ScyllaDB driver pack) used here.
interface CqlRow {
  [column: string]: unknown;
}
interface CqlResult {
  // DDL and writes come back with no rows and no page state at all.
  rows?: CqlRow[];
  columns: Array<{ name: string }> | null;
  pageState?: string | null;
}
interface CqlClient {
  connect(): Promise<void>;
  execute(
    query: string,
    params: unknown[],
    options: Record<string, unknown>,
  ): Promise<CqlResult>;
  shutdown(): Promise<void>;
}
interface ValueClass {
  fromString(text: string): unknown;
}
interface CassandraDriver {
  Client: new (options: Record<string, unknown>) => CqlClient;
  auth: { PlainTextAuthProvider: new (user: string, password: string) => unknown };
  policies: {
    loadBalancing: {
      AllowListPolicy: new (child: unknown, hosts: string[]) => unknown;
      RoundRobinPolicy: new () => unknown;
    };
  };
  types: Record<
    'Uuid' | 'TimeUuid' | 'BigDecimal' | 'LocalDate' | 'LocalTime' | 'InetAddress',
    ValueClass
  >;
}

/** Keyspaces the database keeps for itself (Cassandra's system_*, DataStax's dse_*). */
function isSystemKeyspace(name: string): boolean {
  return name.startsWith('system') || name.startsWith('dse_');
}

/** Rows read per page when exporting. */
const EXPORT_FETCH = 1_000;

export const cqlDialect: SqlDialect = {
  quoteIdent: quoteCql,
  placeholder: () => '?',
  textMatch: () => {
    throw new RowsQueryError('Cassandra has no text search over columns.');
  },
  // A keyspace is the "database" (capabilities.schemas is false).
  qualify: (ref) => `${quoteCql(ref.database)}.${quoteCql(ref.table)}`,
};

/**
 * CQL runs one statement per request and nothing but SELECT reads, so a
 * read-only connection runs SELECT only. Cassandra has no read-only
 * session or transaction, so this is the check; a login granted SELECT
 * only is the boundary on a shared cluster.
 */
export function cqlIsRead(cql: string): boolean {
  const first = sqlTokens(cql, 'cql').find((token) => token.word);
  return first?.text === 'SELECT';
}

interface Pooled {
  client: CqlClient;
  driver: CassandraDriver;
  version?: string;
}

const text = valueText;

/**
 * Apache Cassandra 3.11+ and ScyllaDB through the DataStax driver, from
 * its driver pack: the wide-column model on the relational screens, with
 * the partition-key rules in domain/wide-column-rows.ts. Keyspaces are the
 * "databases". The driver only ever talks to the checked address: an
 * allow-list keeps it from following the cluster's peers to addresses the
 * network guard never saw.
 */
@Injectable()
export class CassandraEngine implements DatabaseEngine<Pooled> {
  readonly id = 'cassandra' as const;
  readonly label = 'Cassandra / ScyllaDB';
  readonly model = 'relational' as const;
  readonly defaultPort = 9042;
  readonly dialect = cqlDialect;
  readonly capabilities = {
    schemas: false,
    poolPerDatabase: true,
    cancel: false,
    explain: false,
    listDatabases: true,
    partitionKeyFilters: true,
  };

  constructor(@Inject(DRIVER_LOADER) private readonly drivers: DriverLoader) {}

  async open(target: ConnectionTarget): Promise<Pooled> {
    const driver = this.drivers.load('cassandra') as CassandraDriver;
    const port = target.port || this.defaultPort;
    const address = target.host.includes(':') ? `[${target.host}]:${port}` : `${target.host}:${port}`;
    const { AllowListPolicy, RoundRobinPolicy } = driver.policies.loadBalancing;
    const client = new driver.Client({
      contactPoints: [address],
      keyspace: target.database || undefined,
      policies: {
        loadBalancing: new AllowListPolicy(new RoundRobinPolicy(), [address]),
      },
      ...(target.username !== ''
        ? {
            authProvider: new driver.auth.PlainTextAuthProvider(
              target.username,
              target.password,
            ),
          }
        : {}),
      ...(target.tlsMode === 'disable'
        ? {}
        : {
            sslOptions: {
              rejectUnauthorized: target.tlsMode === 'verify',
              ...(target.caCert !== '' ? { ca: [target.caCert] } : {}),
              ...(target.servername ? { servername: target.servername } : {}),
            },
          }),
      socketOptions: { connectTimeout: CONNECT_TIMEOUT_MS, readTimeout: HEALTH_TIMEOUT_MS },
      pooling: { coreConnectionsPerHost: { 0: 1, 1: 1, 2: 0 } },
      // Whole numbers come back exact (bigint, varint), as text on screen.
      encoding: { useBigIntAsLong: true, useBigIntAsVarint: true },
      // Nothing about this server goes into the cluster's client list.
      applicationName: 'panel',
    });
    await client.connect();
    return { client, driver };
  }

  async close(pooled: Pooled): Promise<void> {
    await pooled.client.shutdown();
  }

  private async rows(
    pooled: Pooled,
    cql: string,
    params: unknown[] = [],
  ): Promise<CqlRow[]> {
    const result = await pooled.client.execute(cql, params, {
      prepare: params.length > 0,
      readTimeout: HEALTH_TIMEOUT_MS,
    });
    return result.rows ?? [];
  }

  async version(pooled: Pooled): Promise<string> {
    if (pooled.version) return pooled.version;
    const [local] = await this.rows(pooled, 'SELECT release_version FROM system.local');
    let scylla: CqlRow | undefined;
    try {
      [scylla] = await this.rows(pooled, 'SELECT version FROM system.versions');
    } catch {
      // Not ScyllaDB: Cassandra has no system.versions.
    }
    pooled.version = scylla
      ? `ScyllaDB ${text(scylla.version)}`
      : `Cassandra ${text(local?.release_version)}`;
    return pooled.version;
  }

  async tree(
    pooled: Pooled,
    _ctx: CallContext,
    database: string,
  ): Promise<DatabaseTree> {
    const databases = (
      await this.rows(pooled, 'SELECT keyspace_name FROM system_schema.keyspaces')
    )
      .map((row) => text(row.keyspace_name))
      .filter((name) => !isSystemKeyspace(name))
      .sort();
    const current = database || databases[0] || '';
    if (current === '') return { databases, current, schemas: [] };
    const tables = await this.rows(
      pooled,
      'SELECT table_name FROM system_schema.tables WHERE keyspace_name = ?',
      [current],
    );
    const views = await this.rows(
      pooled,
      'SELECT view_name FROM system_schema.views WHERE keyspace_name = ?',
      [current],
    );
    return {
      databases,
      current,
      schemas: [
        {
          name: current,
          tables: [
            ...tables.map((row) => ({
              name: text(row.table_name),
              kind: 'table' as const,
              estimatedRows: null,
            })),
            ...views.map((row) => ({
              name: text(row.view_name),
              kind: 'materialized-view' as const,
              estimatedRows: null,
            })),
          ].sort((a, b) => a.name.localeCompare(b.name)),
        },
      ],
    };
  }

  async table(
    pooled: Pooled,
    _ctx: CallContext,
    ref: TableRef,
  ): Promise<TableInfo> {
    const keyspace = ref.database || ref.schema;
    const columns = await this.rows(
      pooled,
      'SELECT column_name, kind, position, type, clustering_order FROM system_schema.columns WHERE keyspace_name = ? AND table_name = ?',
      [keyspace, ref.table],
    );
    if (columns.length === 0)
      throw new DatabaseError('query_failed', `Table ${keyspace}.${ref.table} doesn't exist.`);
    const [view] = await this.rows(
      pooled,
      'SELECT view_name FROM system_schema.views WHERE keyspace_name = ? AND view_name = ?',
      [keyspace, ref.table],
    );
    const indexes = await this.rows(
      pooled,
      'SELECT index_name, options FROM system_schema.indexes WHERE keyspace_name = ? AND table_name = ?',
      [keyspace, ref.table],
    ).catch(() => []);

    const byPosition = (kind: string) =>
      columns
        .filter((c) => c.kind === kind)
        .sort((a, b) => Number(a.position) - Number(b.position));
    const partitionKey = byPosition('partition_key').map((c) => text(c.column_name));
    const clusteringRows = byPosition('clustering');
    const clustering = clusteringRows.map((c) => text(c.column_name));
    const rest = columns
      .filter((c) => c.kind !== 'partition_key' && c.kind !== 'clustering')
      .sort((a, b) => text(a.column_name).localeCompare(text(b.column_name)));
    const ordered = [...byPosition('partition_key'), ...clusteringRows, ...rest];

    const primary = `PRIMARY KEY (${partitionKey.length > 1 ? `(${partitionKey.map(quoteCql).join(', ')})` : quoteCql(partitionKey[0] ?? '')}${clustering.map((c) => `, ${quoteCql(c)}`).join('')})`;
    const lines = ordered.map(
      (c) => `  ${quoteCql(text(c.column_name))} ${text(c.type)}${c.kind === 'static' ? ' STATIC' : ''}`,
    );
    lines.push(`  ${primary}`);
    const order = clusteringRows
      .map((c) => `${quoteCql(text(c.column_name))} ${text(c.clustering_order).toUpperCase() || 'ASC'}`)
      .join(', ');
    const table = `${quoteCql(keyspace)}.${quoteCql(ref.table)}`;
    const ddl = `CREATE TABLE ${table} (\n${lines.join(',\n')}\n)${order ? ` WITH CLUSTERING ORDER BY (${order})` : ''};`;

    return {
      ref: { database: keyspace, schema: keyspace, table: ref.table },
      kind: view ? 'materialized-view' : 'table',
      columns: ordered.map((c) => ({
        name: text(c.column_name),
        type: text(c.type),
        nullable: c.kind !== 'partition_key' && c.kind !== 'clustering',
        defaultValue: null,
      })),
      primaryKey: [...partitionKey, ...clustering],
      indexes: [
        {
          name: 'PRIMARY KEY',
          columns: [...partitionKey, ...clustering],
          unique: true,
          primary: true,
          definition: primary,
        },
        ...indexes.map((row) => {
          const options = plainValue(row.options) as Record<string, string> | null;
          const target = options?.target ?? '';
          return {
            name: text(row.index_name),
            columns: target ? [target] : [],
            unique: false,
            primary: false,
            definition: `CREATE INDEX ${quoteCql(text(row.index_name))} ON ${table} (${target})`,
          };
        }),
      ],
      foreignKeys: [],
      ddl,
      wideColumn: { partitionKey, clustering },
    };
  }

  /** A CQL value from Browse's filter text, by the column's type. */
  private value(driver: CassandraDriver, param: WideColumnParam): unknown {
    const raw = param.text.trim();
    const type = param.type.toLowerCase();
    const bad = () =>
      new RowsQueryError(`"${param.text}" isn't a valid ${type} for ${param.column}.`);
    switch (type) {
      case 'int':
      case 'smallint':
      case 'tinyint':
      case 'float':
      case 'double': {
        const n = Number(raw);
        if (raw === '' || !Number.isFinite(n)) throw bad();
        return n;
      }
      case 'bigint':
      case 'counter':
      case 'varint':
        if (!/^-?\d+$/.test(raw)) throw bad();
        return BigInt(raw);
      case 'boolean':
        if (raw !== 'true' && raw !== 'false') throw bad();
        return raw === 'true';
      case 'timestamp': {
        const date = new Date(raw);
        if (Number.isNaN(date.getTime())) throw bad();
        return date;
      }
      case 'blob':
        if (!/^(0x)?([0-9a-f]{2})*$/i.test(raw)) throw bad();
        return Buffer.from(raw.replace(/^0x/i, ''), 'hex');
      case 'text':
      case 'varchar':
      case 'ascii':
        return param.text;
      default: {
        const classes: Record<string, keyof CassandraDriver['types']> = {
          uuid: 'Uuid',
          timeuuid: 'TimeUuid',
          decimal: 'BigDecimal',
          date: 'LocalDate',
          time: 'LocalTime',
          inet: 'InetAddress',
        };
        const name = classes[type];
        if (!name)
          throw new RowsQueryError(
            `Browse can't filter on a ${param.type} column; use the Query tab.`,
          );
        try {
          return driver.types[name].fromString(raw);
        } catch {
          throw bad();
        }
      }
    }
  }

  async rowsPage(
    pooled: Pooled,
    _ctx: CallContext,
    info: TableInfo,
    request: EngineRowsRequest,
  ): Promise<QueryResult & { nextCursor: string | null }> {
    const built = buildWideColumnRows(info, request);
    const params = built.params.map((param) => this.value(pooled.driver, param));
    const result = await pooled.client.execute(built.cql, params, {
      prepare: true,
      fetchSize: request.limit,
      readTimeout: request.timeoutMs,
      pageState: decodePageState(request.cursor),
    });
    const columns = info.columns.map((c) => c.name);
    const collector = new CellCollector();
    for (const row of result.rows ?? []) collector.add(columns.map((c) => plainValue(row[c])));
    return {
      columns,
      rows: collector.rows,
      truncated: collector.truncated,
      hasMore: Boolean(result.pageState),
      rowsAffected: null,
      command: 'SELECT',
      nextCursor: encodePageState(result.pageState ?? null),
    };
  }

  async query(
    pooled: Pooled,
    _ctx: CallContext,
    request: QueryRequest,
  ): Promise<QueryResult> {
    const cql = request.sql.trim().replace(/;\s*$/, '');
    if (request.readOnly && !cqlIsRead(cql)) {
      throw new DatabaseError(
        'read_only',
        'This connection is read-only, so it runs SELECT statements only. Cassandra has no read-only session to fall back on.',
      );
    }
    const collector = new CellCollector();
    let columns: string[] = [];
    let hasMore = false;
    let pageState: string | undefined;
    let first = true;
    // Exports page through everything (onRow); the editor reads one page.
    for (;;) {
      const result = await pooled.client.execute(cql, request.params ?? [], {
        prepare: (request.params ?? []).length > 0,
        fetchSize: request.onRow ? EXPORT_FETCH : request.maxRows,
        readTimeout: request.timeoutMs,
        pageState,
      });
      if (first) {
        columns = (result.columns ?? []).map((c) => c.name);
        request.onColumns?.(columns);
        first = false;
      }
      const values = (result.rows ?? []).map((row) => columns.map((c) => plainValue(row[c])));
      if (request.onRow) {
        let stop = false;
        for (const row of values) {
          if (!request.onRow(row)) {
            stop = true;
            break;
          }
        }
        if (stop || !result.pageState) break;
        pageState = result.pageState;
        continue;
      }
      for (const row of values.slice(0, request.maxRows)) collector.add(row);
      hasMore = Boolean(result.pageState) || values.length > request.maxRows;
      break;
    }
    return {
      columns,
      rows: collector.rows,
      truncated: collector.truncated,
      hasMore,
      rowsAffected: null,
      command: columns.length > 0 ? 'SELECT' : 'OK',
    };
  }

  explain(): Promise<ExplainNode[]> {
    return Promise.reject(
      new DatabaseError(
        'query_failed',
        'Cassandra has no EXPLAIN. TRACING ON in cqlsh shows where a query went.',
      ),
    );
  }

  cancel(): Promise<boolean> {
    return Promise.resolve(false);
  }

  /** Cheap reads only: version, keyspaces and the cluster's other nodes. Sizes need nodetool. */
  async overview(pooled: Pooled): Promise<EngineOverview> {
    const version = await this.version(pooled);
    const tree = await this.tree(pooled, { ticket: '' }, '');
    const peers = await this.rows(pooled, 'SELECT peer, data_center FROM system.peers').catch(
      () => null,
    );
    const [local] = await this.rows(pooled, 'SELECT data_center FROM system.local').catch(() => []);
    return {
      version,
      uptimeSeconds: null,
      databases: tree.databases.map((name) => ({ name, bytes: null })),
      connections: null,
      health: [],
      replication: {
        role: 'unknown',
        detail:
          peers === null
            ? "The cluster's peers couldn't be read."
            : `This node is in data center ${text(local?.data_center) || 'unknown'}; the cluster has ${peers.length} other node${peers.length === 1 ? '' : 's'}. The panel only talks to this one.`,
        replicas: (peers ?? []).map((row) => ({
          name: text(row.peer),
          state: text(row.data_center),
          lagSeconds: null,
        })),
      },
      notes: ['Sizes, uptime and load come from nodetool status on the node itself.'],
    };
  }
}
