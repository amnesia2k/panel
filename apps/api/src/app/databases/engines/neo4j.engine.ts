import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CONNECT_TIMEOUT_MS,
  POOL_MAX_CONNECTIONS,
} from '../databases.constants';
import { CellCollector, toCell, type Cell } from '../domain/cells';
import {
  DRIVER_LOADER,
  type DriverLoader,
} from '../services/driver-packs.service';
import type { CallContext, ConnectionTarget } from './database-engine';
import { plainValue, valueText } from './driver-values';
import type {
  CypherRequest,
  CypherResult,
  GraphCount,
  GraphEngine,
  GraphItems,
  GraphItemsRequest,
  GraphNode,
  GraphRelationship,
  GraphSchema,
  Neighbourhood,
} from './graph-engine';
import type { EngineOverview } from './health';
import { HEALTH_TIMEOUT_MS, num } from './health';

// The few parts of neo4j-driver (the Neo4j driver pack) used here.
interface NeoRecord {
  keys: string[];
  get(key: string | number): unknown;
}
interface NeoStats {
  containsUpdates(): boolean;
  updates(): Record<string, number>;
}
interface NeoResult extends AsyncIterable<NeoRecord> {
  keys(): Promise<string[]>;
  summary(): Promise<{ counters: NeoStats }>;
}
interface NeoTransaction {
  run(query: string, params?: Record<string, unknown>): NeoResult;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  isOpen(): boolean;
}
interface NeoSession {
  beginTransaction(config?: { timeout?: number }): NeoTransaction;
  close(): Promise<void>;
}
interface NeoDriver {
  session(config: { database?: string; defaultAccessMode: string }): NeoSession;
  close(): Promise<void>;
}
interface NeoNode {
  elementId: string;
  labels: string[];
  properties: Record<string, unknown>;
}
interface NeoRelationship {
  elementId: string;
  type: string;
  startNodeElementId: string;
  endNodeElementId: string;
  properties: Record<string, unknown>;
}
interface NeoPath {
  segments: Array<{
    start: NeoNode;
    relationship: NeoRelationship;
    end: NeoNode;
  }>;
}
interface Neo4jModule {
  driver(
    url: string,
    auth: unknown,
    config: Record<string, unknown>,
  ): NeoDriver;
  auth: { basic(user: string, password: string): unknown };
  session: { READ: string; WRITE: string };
  isNode(value: unknown): value is NeoNode;
  isRelationship(value: unknown): value is NeoRelationship;
  isPath(value: unknown): value is NeoPath;
}

/** Labels and types counted on the schema list; a graph with more lists the rest without counts. */
const MAX_COUNTED = 100;
/** Nodes the graph view draws from one query result. */
const MAX_GRAPH_ITEMS = 300;

/** A label, type or property name in Cypher: backticks, doubled inside. */
export function quoteCypher(name: string): string {
  return `\`${name.replace(/`/g, '``')}\``;
}

interface Pooled {
  driver: NeoDriver;
  neo4j: Neo4jModule;
  /** The login's default database when the connection names none. */
  database: string;
  version?: string;
}

function properties(values: Record<string, unknown>): Record<string, Cell> {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      toCell(plainValue(value)).cell,
    ]),
  );
}

/** Collects the nodes and relationships a result holds (in lists and paths too), for the graph view. */
class GraphCollector {
  readonly nodes = new Map<string, GraphNode>();
  readonly relationships = new Map<string, GraphRelationship>();

  constructor(private readonly neo4j: Neo4jModule) {}

  node(value: NeoNode): GraphNode {
    const node = {
      id: value.elementId,
      labels: value.labels,
      properties: properties(value.properties),
    };
    if (this.nodes.size < MAX_GRAPH_ITEMS) this.nodes.set(node.id, node);
    return node;
  }

  relationship(value: NeoRelationship): GraphRelationship {
    const rel = {
      id: value.elementId,
      type: value.type,
      start: value.startNodeElementId,
      end: value.endNodeElementId,
      properties: properties(value.properties),
    };
    if (this.relationships.size < MAX_GRAPH_ITEMS)
      this.relationships.set(rel.id, rel);
    return rel;
  }

  /** A value for the table: nodes and relationships as plain objects, gathered on the way. */
  visit(value: unknown, depth = 0): unknown {
    const { neo4j } = this;
    if (neo4j.isNode(value)) return this.node(value);
    if (neo4j.isRelationship(value)) return this.relationship(value);
    if (neo4j.isPath(value)) {
      return value.segments.map((segment) => ({
        start: this.node(segment.start).id,
        relationship: this.relationship(segment.relationship).type,
        end: this.node(segment.end).id,
      }));
    }
    if (Array.isArray(value) && depth < 4)
      return value.map((v) => this.visit(v, depth + 1));
    return plainValue(value, depth);
  }
}

/**
 * Neo4j 5 (and Aura) through the official driver, from its driver pack: the
 * graph model. Always bolt:// to the checked address, never neo4j://,
 * whose routing table would send the driver on to cluster members the
 * network guard never saw. Read-only runs in READ transactions, which
 * the server itself refuses to write in (Neo.ClientError.Statement.AccessMode).
 */
@Injectable()
export class Neo4jEngine implements GraphEngine<Pooled> {
  readonly id = 'neo4j' as const;
  readonly label = 'Neo4j';
  readonly model = 'graph' as const;
  readonly defaultPort = 7687;
  readonly capabilities = {
    schemas: false,
    poolPerDatabase: false,
    cancel: false,
    explain: false,
    listDatabases: true,
  };

  constructor(@Inject(DRIVER_LOADER) private readonly drivers: DriverLoader) {}

  open(target: ConnectionTarget): Promise<Pooled> {
    // A missing pack must reach the caller as a rejection, not a throw.
    return Promise.resolve().then(() => this.connect(target));
  }

  private connect(target: ConnectionTarget): Pooled {
    const neo4j = this.drivers.load('neo4j') as Neo4jModule;
    const host = target.host.includes(':') ? `[${target.host}]` : target.host;
    const tls: Record<string, unknown> =
      target.tlsMode === 'disable'
        ? { encrypted: 'ENCRYPTION_OFF' }
        : target.tlsMode === 'require'
          ? { encrypted: 'ENCRYPTION_ON', trust: 'TRUST_ALL_CERTIFICATES' }
          : target.caCert !== ''
            ? {
                encrypted: 'ENCRYPTION_ON',
                trust: 'TRUST_CUSTOM_CA_SIGNED_CERTIFICATES',
                trustedCertificates: [caFile(target.caCert)],
              }
            : {
                encrypted: 'ENCRYPTION_ON',
                trust: 'TRUST_SYSTEM_CA_SIGNED_CERTIFICATES',
              };
    const driver = neo4j.driver(
      `bolt://${host}:${target.port || this.defaultPort}`,
      neo4j.auth.basic(target.username, target.password),
      {
        ...tls,
        maxConnectionPoolSize: POOL_MAX_CONNECTIONS,
        connectionTimeout: CONNECT_TIMEOUT_MS,
        connectionAcquisitionTimeout: CONNECT_TIMEOUT_MS,
        // Whole numbers come back exact, shown as text.
        useBigInt: true,
        userAgent: 'panel',
        // The driver's own logging stays off: it can print queries.
        logging: undefined,
      },
    );
    return { driver, neo4j, database: target.database };
  }

  async close(pooled: Pooled): Promise<void> {
    await pooled.driver.close();
  }

  /** Runs `work` in one transaction (READ unless asked), then rolls back or commits. */
  private async tx<T>(
    pooled: Pooled,
    database: string,
    options: { write?: boolean; timeoutMs?: number },
    work: (tx: NeoTransaction) => Promise<T>,
  ): Promise<T> {
    const db = database || pooled.database;
    const session = pooled.driver.session({
      ...(db ? { database: db } : {}),
      defaultAccessMode: options.write
        ? pooled.neo4j.session.WRITE
        : pooled.neo4j.session.READ,
    });
    try {
      const tx = session.beginTransaction({
        timeout: options.timeoutMs ?? HEALTH_TIMEOUT_MS,
      });
      try {
        const result = await work(tx);
        if (options.write) await tx.commit();
        else await tx.rollback();
        return result;
      } catch (error) {
        if (tx.isOpen()) await tx.rollback().catch(() => undefined);
        throw error;
      }
    } finally {
      await session.close();
    }
  }

  private async records(
    tx: NeoTransaction,
    query: string,
    params: Record<string, unknown> = {},
  ): Promise<NeoRecord[]> {
    const rows: NeoRecord[] = [];
    for await (const record of tx.run(query, params)) rows.push(record);
    return rows;
  }

  async version(pooled: Pooled): Promise<string> {
    if (pooled.version) return pooled.version;
    const [row] = await this.tx(pooled, '', {}, (tx) =>
      this.records(
        tx,
        'CALL dbms.components() YIELD name, versions, edition RETURN name, versions[0], edition',
      ),
    );
    pooled.version = `Neo4j ${valueText(row?.get(1) ?? '')} (${valueText(row?.get(2) ?? '')})`;
    return pooled.version;
  }

  private async databases(pooled: Pooled): Promise<string[]> {
    try {
      const rows = await this.tx(pooled, 'system', {}, (tx) =>
        this.records(
          tx,
          "SHOW DATABASES YIELD name, type WHERE type <> 'system' RETURN DISTINCT name",
        ),
      );
      return rows.map((row) => valueText(row.get(0))).sort();
    } catch {
      // Neo4j 4.x Community, or no rights on system: only the current one.
      return [];
    }
  }

  async schema(
    pooled: Pooled,
    _ctx: CallContext,
    database: string,
  ): Promise<GraphSchema> {
    const databases = await this.databases(pooled);
    return this.tx(pooled, database, {}, async (tx) => {
      const [info] = await this.records(
        tx,
        'CALL db.info() YIELD name RETURN name',
      );
      const labels = (
        await this.records(
          tx,
          'CALL db.labels() YIELD label RETURN label ORDER BY label',
        )
      ).map((r) => valueText(r.get(0)));
      const types = (
        await this.records(
          tx,
          'CALL db.relationshipTypes() YIELD relationshipType RETURN relationshipType ORDER BY relationshipType',
        )
      ).map((r) => valueText(r.get(0)));
      const keys = (
        await this.records(
          tx,
          'CALL db.propertyKeys() YIELD propertyKey RETURN propertyKey ORDER BY propertyKey',
        )
      ).map((r) => valueText(r.get(0)));
      // Counts by label or type come from the count store: no scan.
      const count = async (query: string): Promise<number | null> => {
        const [row] = await this.records(tx, query);
        return num(plainValue(row?.get(0)));
      };
      const labelCounts: GraphCount[] = [];
      for (const [i, name] of labels.entries()) {
        labelCounts.push({
          name,
          count:
            i < MAX_COUNTED
              ? await count(`MATCH (n:${quoteCypher(name)}) RETURN count(n)`)
              : null,
        });
      }
      const typeCounts: GraphCount[] = [];
      for (const [i, name] of types.entries()) {
        typeCounts.push({
          name,
          count:
            i < MAX_COUNTED
              ? await count(
                  `MATCH ()-[r:${quoteCypher(name)}]->() RETURN count(r)`,
                )
              : null,
        });
      }
      const current = valueText(info?.get(0) ?? database);
      return {
        databases: databases.length > 0 ? databases : [current],
        current,
        labels: labelCounts,
        relationshipTypes: typeCounts,
        propertyKeys: keys,
      };
    });
  }

  async items(
    pooled: Pooled,
    _ctx: CallContext,
    request: GraphItemsRequest,
  ): Promise<GraphItems> {
    return this.tx(
      pooled,
      request.database,
      { timeoutMs: request.timeoutMs },
      async (tx) => {
        const collect = new GraphCollector(pooled.neo4j);
        const params = {
          skip: BigInt(request.skip),
          limit: BigInt(request.limit + 1),
        };
        if (request.kind === 'nodes') {
          const rows = await this.records(
            tx,
            `MATCH (n:${quoteCypher(request.name)}) RETURN n SKIP $skip LIMIT $limit`,
            params,
          );
          const nodes = rows
            .slice(0, request.limit)
            .map((row) => collect.node(row.get(0) as NeoNode));
          return {
            nodes,
            relationships: [],
            ends: [],
            hasMore: rows.length > request.limit,
          };
        }
        const rows = await this.records(
          tx,
          `MATCH (a)-[r:${quoteCypher(request.name)}]->(b) RETURN r, a, b SKIP $skip LIMIT $limit`,
          params,
        );
        const shown = rows.slice(0, request.limit);
        const relationships = shown.map((row) =>
          collect.relationship(row.get(0) as NeoRelationship),
        );
        const ends = new Map<string, GraphNode>();
        for (const row of shown) {
          for (const index of [1, 2]) {
            const node = collect.node(row.get(index) as NeoNode);
            ends.set(node.id, node);
          }
        }
        return {
          nodes: [],
          relationships,
          ends: [...ends.values()],
          hasMore: rows.length > request.limit,
        };
      },
    );
  }

  async neighbours(
    pooled: Pooled,
    _ctx: CallContext,
    request: { database: string; id: string; limit: number; timeoutMs: number },
  ): Promise<Neighbourhood> {
    return this.tx(
      pooled,
      request.database,
      { timeoutMs: request.timeoutMs },
      async (tx) => {
        const collect = new GraphCollector(pooled.neo4j);
        const [center] = await this.records(
          tx,
          'MATCH (n) WHERE elementId(n) = $id RETURN n',
          { id: request.id },
        );
        if (!center)
          return {
            center: null,
            nodes: [],
            relationships: [],
            truncated: false,
          };
        const centerNode = collect.node(center.get(0) as NeoNode);
        const rows = await this.records(
          tx,
          'MATCH (n)-[r]-(m) WHERE elementId(n) = $id RETURN r, m LIMIT $limit',
          { id: request.id, limit: BigInt(request.limit + 1) },
        );
        const shown = rows.slice(0, request.limit);
        const relationships = shown.map((row) =>
          collect.relationship(row.get(0) as NeoRelationship),
        );
        const nodes = new Map<string, GraphNode>();
        for (const row of shown) {
          const node = collect.node(row.get(1) as NeoNode);
          if (node.id !== centerNode.id) nodes.set(node.id, node);
        }
        return {
          center: centerNode,
          nodes: [...nodes.values()],
          relationships,
          truncated: rows.length > request.limit,
        };
      },
    );
  }

  async cypher(
    pooled: Pooled,
    _ctx: CallContext,
    request: CypherRequest,
  ): Promise<CypherResult> {
    return this.tx(
      pooled,
      request.database,
      { write: !request.readOnly, timeoutMs: request.timeoutMs },
      async (tx) => {
        const collect = new GraphCollector(pooled.neo4j);
        const cells = new CellCollector();
        const result = tx.run(request.query);
        const columns = await result.keys();
        let hasMore = false;
        for await (const record of result) {
          if (cells.rows.length >= request.maxRows) {
            // Leaving the loop discards the rest on the server.
            hasMore = true;
            break;
          }
          cells.add(columns.map((key) => collect.visit(record.get(key))));
        }
        let rowsAffected: number | null = null;
        if (!hasMore) {
          const { counters } = await result.summary();
          if (counters.containsUpdates())
            rowsAffected = Object.values(counters.updates()).reduce(
              (sum, n) => sum + n,
              0,
            );
        }
        return {
          columns,
          rows: cells.rows,
          truncated: cells.truncated,
          hasMore,
          nodes: [...collect.nodes.values()],
          relationships: [...collect.relationships.values()],
          rowsAffected,
          command: columns.length > 0 ? 'RETURN' : 'OK',
        };
      },
    );
  }

  /** Version, databases and the node and relationship counts (from the count store). */
  async overview(pooled: Pooled): Promise<EngineOverview> {
    const version = await this.version(pooled);
    const databases = await this.databases(pooled);
    const [nodes, relationships] = await this.tx(pooled, '', {}, async (tx) => [
      num(
        plainValue(
          (await this.records(tx, 'MATCH (n) RETURN count(n)'))[0]?.get(0),
        ),
      ),
      num(
        plainValue(
          (await this.records(tx, 'MATCH ()-[r]->() RETURN count(r)'))[0]?.get(
            0,
          ),
        ),
      ),
    ]);
    return {
      version,
      uptimeSeconds: null,
      databases: databases.map((name) => ({ name, bytes: null })),
      connections: null,
      health: [
        {
          label: 'Nodes',
          value: nodes,
          unit: 'count',
          hint: 'Nodes in the default database.',
          warn: false,
        },
        {
          label: 'Relationships',
          value: relationships,
          unit: 'count',
          hint: 'Relationships in the default database.',
          warn: false,
        },
      ],
      replication: {
        role: 'unknown',
        detail: 'Cluster roles are not read by the panel yet.',
        replicas: [],
      },
      notes: [],
    };
  }
}

/** The driver reads a CA from a file: one per certificate, in the API's private /tmp. */
function caFile(pem: string): string {
  const path = join(
    tmpdir(),
    `panel-neo4j-ca-${createHash('sha256').update(pem).digest('hex').slice(0, 16)}.pem`,
  );
  writeFileSync(path, pem, { mode: 0o600 });
  return path;
}
