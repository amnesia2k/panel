/** Query keys for Databases. */
export const databasesKeys = {
  all: ["databases"] as const,
  overview: () => [...databasesKeys.all, "overview"] as const,
  connection: (id: string) => [...databasesKeys.all, "connection", id] as const,
  tree: (id: string, database: string) => [...databasesKeys.connection(id), "tree", database] as const,
  table: (id: string, database: string, schema: string, table: string) =>
    [...databasesKeys.connection(id), "table", database, schema, table] as const,
  rows: (id: string, request: unknown) => [...databasesKeys.connection(id), "rows", request] as const,
  history: (id: string) => [...databasesKeys.connection(id), "history"] as const,
  saved: (id: string) => [...databasesKeys.connection(id), "saved"] as const,
  kvDatabases: (id: string) => [...databasesKeys.connection(id), "kv-databases"] as const,
  kvKeys: (id: string, request: unknown) => [...databasesKeys.connection(id), "kv-keys", request] as const,
  kvValue: (id: string, database: number, ref: string) => [...databasesKeys.connection(id), "kv-value", database, ref] as const,
  docTree: (id: string, database: string) => [...databasesKeys.connection(id), "doc-tree", database] as const,
  docCollection: (id: string, database: string, collection: string) =>
    [...databasesKeys.connection(id), "doc-collection", database, collection] as const,
  docFind: (id: string, request: unknown) => [...databasesKeys.connection(id), "doc-find", request] as const,
  searchIndices: (id: string) => [...databasesKeys.connection(id), "search-indices"] as const,
  searchIndex: (id: string, index: string) => [...databasesKeys.connection(id), "search-index", index] as const,
  searchPage: (id: string, request: unknown) => [...databasesKeys.connection(id), "search-page", request] as const,
  tsBuckets: (id: string) => [...databasesKeys.connection(id), "ts-buckets"] as const,
  tsMeasurements: (id: string, bucket: string) => [...databasesKeys.connection(id), "ts-measurements", bucket] as const,
  tsMeasurement: (id: string, bucket: string, measurement: string) =>
    [...databasesKeys.connection(id), "ts-measurement", bucket, measurement] as const,
  tsLatest: (id: string, request: unknown) => [...databasesKeys.connection(id), "ts-latest", request] as const,
  driverPacks: () => [...databasesKeys.all, "driver-packs"] as const,
  graphSchema: (id: string, database: string) => [...databasesKeys.connection(id), "graph-schema", database] as const,
  graphItems: (id: string, request: unknown) => [...databasesKeys.connection(id), "graph-items", request] as const,
  neighbours: (id: string, database: string, nodeId: string) => [...databasesKeys.connection(id), "neighbours", database, nodeId] as const,
};
