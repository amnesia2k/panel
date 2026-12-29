import { z } from "zod";

/** Engines the API can open (7.1 SQL, 7.2 key-value and document, 7.5 the HTTP and driver-pack engines). */
export const ENGINES = [
  "postgresql",
  "mysql",
  "mariadb",
  "sqlite",
  "redis",
  "valkey",
  "mongodb",
  "memcached",
  "clickhouse",
  "elasticsearch",
  "opensearch",
  "couchdb",
  "influxdb",
  "mssql",
  "oracle",
  "cassandra",
  "neo4j",
] as const;
export type Engine = (typeof ENGINES)[number];

/** How an engine stores data: the connection page picks its screens by this, never by engine name. */
export const DATA_MODELS = ["relational", "key-value", "document", "search", "time-series", "graph"] as const;
export type DataModel = (typeof DATA_MODELS)[number];

export const TLS_MODES = ["disable", "require", "verify"] as const;
export type TlsMode = (typeof TLS_MODES)[number];

const capabilitiesSchema = z.object({
  schemas: z.boolean(),
  poolPerDatabase: z.boolean(),
  cancel: z.boolean(),
  explain: z.boolean(),
  listDatabases: z.boolean(),
  /** The query languages an engine takes when it has more than one way in (CouchDB: mango; InfluxDB: flux, influxql). */
  languages: z.array(z.string()).optional(),
  /** Wide-column stores (Cassandra): Browse filters must name the whole partition key. */
  partitionKeyFilters: z.boolean().optional(),
});

export const connectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  engine: z.enum(ENGINES),
  engineLabel: z.string(),
  model: z.enum(DATA_MODELS),
  host: z.string(),
  port: z.number(),
  socket: z.string(),
  database: z.string(),
  username: z.string(),
  tlsMode: z.enum(TLS_MODES),
  hasCaCert: z.boolean(),
  hasPassword: z.boolean(),
  readOnly: z.boolean(),
  allowPrivate: z.boolean(),
  sqlitePath: z.string(),
  /** MongoDB: the database that holds the login ('' means the default). */
  authSource: z.string(),
  statementTimeoutMs: z.number(),
  local: z.boolean(),
  /** Through a jump host (SSH tunnel); null for a direct connection. The key itself never comes back. */
  ssh: z
    .object({ host: z.string(), port: z.number(), user: z.string(), hasKey: z.boolean(), hasPassphrase: z.boolean(), hostKey: z.string() })
    .nullable()
    .default(null),
  capabilities: capabilitiesSchema,
  createdBy: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Connection = z.infer<typeof connectionSchema>;

export const discoveredSchema = z.object({
  engine: z.string(),
  version: z.string(),
  host: z.string(),
  port: z.number(),
  socket: z.string(),
  path: z.string(),
  owner: z.string(),
  source: z.enum(["process", "docker", "file"]),
  container: z.string(),
  installedByPanel: z.boolean(),
  connectionIds: z.array(z.string()),
  supported: z.boolean(),
  canCreateAccess: z.boolean(),
});
export type Discovered = z.infer<typeof discoveredSchema>;

export const overviewSchema = z.object({
  canManage: z.boolean(),
  engines: z.array(z.object({ id: z.enum(ENGINES), label: z.string(), model: z.enum(DATA_MODELS), defaultPort: z.number(), capabilities: capabilitiesSchema })),
  connections: z.array(connectionSchema),
  discovered: z.array(discoveredSchema),
  discoverError: z.string().nullable(),
});
export type DatabasesOverview = z.infer<typeof overviewSchema>;

export const testResultSchema = z.object({
  ok: z.boolean(),
  version: z.string(),
  durationMs: z.number(),
  message: z.string(),
  code: z.number().nullable(),
  /** The jump host's key fingerprint seen by this test ('' without a tunnel). */
  sshHostKey: z.string().default(""),
});
export type TestResult = z.infer<typeof testResultSchema>;

/** adminLogin: the engine asks for a login, so creating the account needs the administrator's (MongoDB, Redis). */
export const accessPreviewSchema = z.object({ user: z.string(), statements: z.array(z.string()), adminLogin: z.boolean().default(false) });
export type AccessPreview = z.infer<typeof accessPreviewSchema>;

const tableKindSchema = z.enum(["table", "view", "materialized-view", "foreign-table"]);
export const treeSchema = z.object({
  databases: z.array(z.string()),
  current: z.string(),
  schemas: z.array(
    z.object({
      name: z.string(),
      tables: z.array(z.object({ name: z.string(), kind: tableKindSchema, estimatedRows: z.number().nullable() })),
    }),
  ),
});
export type DatabaseTree = z.infer<typeof treeSchema>;

export const tableInfoSchema = z.object({
  ref: z.object({ database: z.string(), schema: z.string(), table: z.string() }),
  kind: tableKindSchema,
  columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean(), defaultValue: z.string().nullable() })),
  primaryKey: z.array(z.string()),
  indexes: z.array(z.object({ name: z.string(), columns: z.array(z.string()), unique: z.boolean(), primary: z.boolean(), definition: z.string() })),
  foreignKeys: z.array(
    z.object({ name: z.string(), columns: z.array(z.string()), refSchema: z.string(), refTable: z.string(), refColumns: z.array(z.string()) }),
  ),
  ddl: z.string(),
  /** Wide-column tables: which columns a filter must give, and in what order the rest narrow. */
  wideColumn: z.object({ partitionKey: z.array(z.string()), clustering: z.array(z.string()) }).optional(),
});
export type TableInfo = z.infer<typeof tableInfoSchema>;

export const cellSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type Cell = z.infer<typeof cellSchema>;

const queryResultShape = {
  columns: z.array(z.string()),
  rows: z.array(z.array(cellSchema)),
  truncated: z.array(z.tuple([z.number(), z.number()])),
  hasMore: z.boolean(),
  rowsAffected: z.number().nullable(),
  command: z.string(),
};

export const rowsPageSchema = z.object({ ...queryResultShape, nextCursor: z.string().nullable(), durationMs: z.number() });
export type RowsPage = z.infer<typeof rowsPageSchema>;

export const queryRunSchema = z.object({ ...queryResultShape, durationMs: z.number(), wrote: z.boolean() });
export type QueryRun = z.infer<typeof queryRunSchema>;

export interface ExplainNode {
  label: string;
  detail: string;
  children: ExplainNode[];
}
export const explainNodeSchema: z.ZodType<ExplainNode> = z.lazy(() =>
  z.object({ label: z.string(), detail: z.string(), children: z.array(explainNodeSchema) }),
);

export const historySchema = z.array(
  z.object({ id: z.number(), statement: z.string(), durationMs: z.number(), rowCount: z.number(), createdAt: z.number() }),
);
export type HistoryEntry = z.infer<typeof historySchema>[number];

export const savedQuerySchema = z.object({ id: z.string(), name: z.string(), statement: z.string(), createdAt: z.number() });
export type SavedQuery = z.infer<typeof savedQuerySchema>;

export const FILTER_OPS = ["eq", "ne", "lt", "le", "gt", "ge", "contains", "null", "notnull"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export interface RowFilter {
  column: string;
  op: FilterOp;
  filterText?: string;
}

/** The connection form, as the API takes it (POST/PUT /databases/connections). */
export interface ConnectionInput {
  name: string;
  engine: Engine;
  connectionString?: string;
  host?: string;
  port?: number;
  socket?: string;
  database?: string;
  username?: string;
  password?: string;
  clearPassword?: boolean;
  tlsMode?: TlsMode;
  caCert?: string;
  readOnly?: boolean;
  allowPrivate?: boolean;
  sqlitePath?: string;
  authSource?: string;
  statementTimeoutMs?: number;
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshPrivateKey?: string;
  sshPassphrase?: string;
  /** The fingerprint the admin checked, from Test. */
  sshHostKey?: string;
  clearSsh?: boolean;
}

/** Which engine answered a connection: CockroachDB through the PostgreSQL adapter, TiDB through MySQL's… */
export const flavourSchema = z.object({
  id: z.string(),
  label: z.string(),
  name: z.string(),
  speaks: z.string(),
  compatible: z.boolean(),
  unsupported: z.array(z.object({ feature: z.string(), reason: z.string() })),
  notes: z.array(z.string()),
});
export type Flavour = z.infer<typeof flavourSchema>;

// Key-value stores (Redis, Valkey, Memcached). Keys are bytes: `ref` is the
// key in base64 (what the page sends back), `name` only its display form.

export const kvDatabasesSchema = z.array(z.object({ index: z.number(), keys: z.number().nullable() }));
export type KvDatabase = z.infer<typeof kvDatabasesSchema>[number];

const kvKeySchema = z.object({ name: z.string(), ref: z.string(), binary: z.boolean(), type: z.string(), ttlMs: z.number().nullable() });
export type KvKey = z.infer<typeof kvKeySchema>;

export const kvScanSchema = z.object({
  keys: z.array(kvKeySchema),
  /** Empty when the scan has gone all the way round. */
  cursor: z.string(),
  scanned: z.number(),
  /** Why this server can't list keys (Memcached without metadump), or null. */
  unsupported: z.string().nullable(),
});
export type KvScan = z.infer<typeof kvScanSchema>;

const kvEntrySchema = z.object({
  field: z.string().nullable(),
  /** The field or value isn't UTF-8: shown approximately, so it isn't offered for editing. */
  binary: z.boolean().optional(),
  value: z.string(),
  score: z.string().nullable(),
  fields: z.record(z.string(), z.string()).nullable(),
});
export type KvEntry = z.infer<typeof kvEntrySchema>;

export const kvValueSchema = z.object({
  name: z.string(),
  ref: z.string(),
  type: z.string(),
  ttlMs: z.number().nullable(),
  memoryBytes: z.number().nullable(),
  length: z.number().nullable(),
  text: z.string().nullable(),
  binary: z.boolean(),
  truncated: z.boolean(),
  entries: z.array(kvEntrySchema).nullable(),
  cursor: z.string().nullable(),
});
export type KvValue = z.infer<typeof kvValueSchema>;

export type KvReply = string | number | null | KvReply[] | { error: string };
export const kvReplySchema: z.ZodType<KvReply> = z.lazy(() =>
  z.union([z.string(), z.number(), z.null(), z.array(kvReplySchema), z.object({ error: z.string() })]),
);

export const kvCommandRunSchema = z.object({ reply: kvReplySchema, durationMs: z.number(), wrote: z.boolean() });
export type KvCommandRun = z.infer<typeof kvCommandRunSchema>;

// Document databases (MongoDB). Documents arrive as Extended JSON text.

const collectionKindSchema = z.enum(["collection", "view", "timeseries"]);
export const docTreeSchema = z.object({
  databases: z.array(z.string()),
  current: z.string(),
  collections: z.array(z.object({ name: z.string(), kind: collectionKindSchema, estimatedCount: z.number().nullable() })),
});
export type DocTree = z.infer<typeof docTreeSchema>;

export const docCollectionSchema = z.object({
  ref: z.object({ database: z.string(), collection: z.string() }),
  kind: collectionKindSchema,
  estimatedCount: z.number().nullable(),
  indexes: z.array(
    z.object({ name: z.string(), keys: z.string(), unique: z.boolean(), sparse: z.boolean(), expireAfterSeconds: z.number().nullable() }),
  ),
  fields: z.array(z.string()),
  options: z.string(),
});
export type DocCollectionInfo = z.infer<typeof docCollectionSchema>;

const docItemSchema = z.object({ id: z.string(), json: z.string(), truncated: z.boolean() });
export type DocItem = z.infer<typeof docItemSchema>;

export const docPageSchema = z.object({ documents: z.array(docItemSchema), nextCursor: z.string().nullable() });
export type DocPage = z.infer<typeof docPageSchema>;

export const DOC_OPERATIONS = ["find", "aggregate", "count"] as const;
export type DocOperation = (typeof DOC_OPERATIONS)[number];

export const docQueryRunSchema = z.object({
  documents: z.array(docItemSchema),
  hasMore: z.boolean(),
  count: z.number().nullable(),
  durationMs: z.number(),
  wrote: z.boolean(),
});
export type DocQueryRun = z.infer<typeof docQueryRunSchema>;

/** A change's statement, shown before it runs (POST .../changes/preview). */
export const changePreviewSchema = z.object({ statement: z.string(), destructive: z.boolean(), reason: z.string().optional() });
export type ChangePreview = z.infer<typeof changePreviewSchema>;

export const appliedChangeSchema = z.object({ rowsChanged: z.number(), statement: z.string() });
export type AppliedChange = z.infer<typeof appliedChangeSchema>;

export const dumpStartedSchema = z.object({ dumpId: z.string(), filename: z.string() });
export type DumpStarted = z.infer<typeof dumpStartedSchema>;

/** One column's value in a change. Named cellValue: the API lets that field hold HTML. */
export interface CellValueInput {
  column: string;
  cellValue: Cell;
}

interface ChangeTarget {
  database?: string;
  schema: string;
  table: string;
}

/** A change to rows, as the API takes it (POST .../changes). */
export type ChangeRequest = ChangeTarget &
  (
    | { kind: "row.update"; key: CellValueInput[]; set: CellValueInput[] }
    | { kind: "row.insert"; set: CellValueInput[] }
    | { kind: "row.delete"; rows: { key: CellValueInput[] }[] }
  );

/** A key's expiry after a change: kept, removed, or seconds from now. */
export type KeyTtl = "keep" | "none" | number;

/** A change to a key, as the API takes it (POST .../kv/changes). Keys are base64 refs; values are cellValue(s). */
export type KeyChangeRequest = { database: number } & (
  | { kind: "key.set"; ref: string; cellValue: string; ttl: KeyTtl }
  | { kind: "key.expire"; ref: string; ttl: "none" | number }
  | { kind: "key.rename"; ref: string; newRef: string }
  | { kind: "key.delete"; refs: string[] }
  | { kind: "key.hashSet"; ref: string; field: string; cellValue: string }
  | { kind: "key.hashDelete"; ref: string; fields: string[] }
  | { kind: "key.listPush"; ref: string; cellValue: string; end: "head" | "tail" }
  | { kind: "key.listSet"; ref: string; index: number; cellValue: string }
  | { kind: "key.setAdd" | "key.setRemove" | "key.zsetRemove"; ref: string; cellValues: string[] }
  | { kind: "key.zsetAdd"; ref: string; cellValue: string; score: number }
);

/** A change to documents, as the API takes it (POST .../documents/changes). Documents and ids are Extended JSON. */
export type DocChangeRequest = { database?: string; collection: string } & (
  | { kind: "document.replace"; documentId: string; documentJson: string }
  | { kind: "document.insert"; documentJson: string }
  | { kind: "document.delete"; documentIds: string[] }
);

// Driver packs (Phase 7.5): drivers fetched from the release on first use.

export const DRIVER_PACK_NAMES = ["sqlserver", "oracle", "cassandra", "neo4j"] as const;
export type DriverPackName = (typeof DRIVER_PACK_NAMES)[number];

const driverPackSchema = z.object({
  name: z.enum(DRIVER_PACK_NAMES),
  label: z.string(),
  driver: z.string(),
  installed: z.boolean(),
  /** The download's size, once the release's list has been read. */
  bytes: z.number().nullable(),
  driverVersion: z.string().nullable(),
});
export type DriverPack = z.infer<typeof driverPackSchema>;

export const driverPacksSchema = z.object({ version: z.string(), available: z.boolean(), packs: z.array(driverPackSchema) });
export type DriverPacks = z.infer<typeof driverPacksSchema>;

// Graph databases (Neo4j). Properties are cells, like a row's values.

const graphCountSchema = z.object({ name: z.string(), count: z.number().nullable() });
export const graphSchemaSchema = z.object({
  databases: z.array(z.string()),
  current: z.string(),
  labels: z.array(graphCountSchema),
  relationshipTypes: z.array(graphCountSchema),
  propertyKeys: z.array(z.string()),
});
export type GraphSchema = z.infer<typeof graphSchemaSchema>;

const graphNodeSchema = z.object({ id: z.string(), labels: z.array(z.string()), properties: z.record(z.string(), cellSchema) });
export type GraphNode = z.infer<typeof graphNodeSchema>;

const graphRelationshipSchema = z.object({
  id: z.string(),
  type: z.string(),
  start: z.string(),
  end: z.string(),
  properties: z.record(z.string(), cellSchema),
});
export type GraphRelationship = z.infer<typeof graphRelationshipSchema>;

export const graphItemsSchema = z.object({
  nodes: z.array(graphNodeSchema),
  relationships: z.array(graphRelationshipSchema),
  /** The nodes at either end of the relationships listed. */
  ends: z.array(graphNodeSchema),
  hasMore: z.boolean(),
});
export type GraphItems = z.infer<typeof graphItemsSchema>;

export const neighbourhoodSchema = z.object({
  center: graphNodeSchema.nullable(),
  nodes: z.array(graphNodeSchema),
  relationships: z.array(graphRelationshipSchema),
  truncated: z.boolean(),
});
export type Neighbourhood = z.infer<typeof neighbourhoodSchema>;

export const cypherRunSchema = z.object({
  ...queryResultShape,
  nodes: z.array(graphNodeSchema),
  relationships: z.array(graphRelationshipSchema),
  durationMs: z.number(),
  wrote: z.boolean(),
});
export type CypherRun = z.infer<typeof cypherRunSchema>;
