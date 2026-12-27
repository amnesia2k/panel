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
};
