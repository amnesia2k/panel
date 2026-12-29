import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import type { Cell, CellValueInput, Connection, Discovered, Engine } from "./databases-contracts";

export const ENGINE_LABEL: Record<string, string> = {
  postgresql: "PostgreSQL",
  mysql: "MySQL",
  mariadb: "MariaDB",
  sqlite: "SQLite",
  redis: "Redis",
  valkey: "Valkey",
  mongodb: "MongoDB",
  memcached: "Memcached",
  clickhouse: "ClickHouse",
  elasticsearch: "Elasticsearch",
  opensearch: "OpenSearch",
  couchdb: "CouchDB",
  influxdb: "InfluxDB",
  neo4j: "Neo4j",
  cassandra: "Cassandra",
  mssql: "SQL Server",
  oracle: "Oracle",
};

export interface AccountRecipe {
  recipeId: string;
  /** The button: a database and its account, or (key-value) an account alone. */
  label: string;
}

/**
 * The recipe that gives one app its own database and account on an engine
 * of this server. These were steps of Server setup; they are actions on an
 * engine that is already there, so they live here now.
 */
const ACCOUNT_RECIPES: Readonly<Record<string, AccountRecipe>> = {
  postgresql: { recipeId: "postgres-database", label: "New database" },
  mysql: { recipeId: "mysql-database", label: "New database" },
  mariadb: { recipeId: "mariadb-database", label: "New database" },
  mongodb: { recipeId: "mongodb-database", label: "New database" },
  redis: { recipeId: "redis-user", label: "New account" },
  valkey: { recipeId: "redis-user", label: "New account" },
};

/** The account recipe for an engine running on this server, outside a container. */
export function accountRecipeFor(engine: string, local: boolean): AccountRecipe | undefined {
  return local ? ACCOUNT_RECIPES[engine] : undefined;
}

export const DEFAULT_PORT: Record<Engine, number> = {
  postgresql: 5432,
  mysql: 3306,
  mariadb: 3306,
  sqlite: 0,
  redis: 6379,
  valkey: 6379,
  mongodb: 27017,
  memcached: 11211,
  clickhouse: 8123,
  elasticsearch: 9200,
  opensearch: 9200,
  couchdb: 5984,
  influxdb: 8086,
  mssql: 1433,
  oracle: 1521,
  cassandra: 9042,
  neo4j: 7687,
};

/** Engines spoken to over HTTP: an http(s):// string fits any of them, so the one picked is kept. */
export const HTTP_ENGINES: readonly Engine[] = ["clickhouse", "elasticsearch", "opensearch", "couchdb", "influxdb"];

/** Engines whose rows Browse can change one by one (the API builds the statement); the rest change from Query. */
export const ROW_CHANGE_ENGINES: ReadonlySet<string> = new Set(["postgresql", "mysql", "mariadb", "sqlite"]);

export function engineLabel(engine: string): string {
  return ENGINE_LABEL[engine] ?? engine;
}

/** Where a connection points, in one line: "app@db.example.com:5432/shop". */
export function connectionWhere(c: Pick<Connection, "engine" | "host" | "port" | "socket" | "database" | "username" | "sqlitePath">): string {
  if (c.engine === "sqlite") return c.sqlitePath;
  const user = c.username ? `${c.username}@` : "";
  const place = c.socket !== "" ? c.socket : `${c.host}${c.port ? `:${c.port}` : ""}`;
  return `${user}${place}${c.database ? `/${c.database}` : ""}`;
}

/** Where a database found on this server listens. */
export function discoveredWhere(d: Discovered): string {
  if (d.source === "file") return d.path;
  const where = d.port ? `${d.host || "127.0.0.1"}:${d.port}` : d.socket;
  return d.container ? `${where} (container ${d.container})` : where;
}

/**
 * The connection form, filled in for an HTTP engine found on this server.
 * A container the panel installed has the admin login its recipe made
 * (and InfluxDB the "panel" organisation); only the password is left to
 * type. undefined for engines the panel makes its own account on, or opens
 * another way.
 */
export function discoveredPrefill(
  d: Pick<Discovered, "engine" | "host" | "port" | "installedByPanel" | "source">,
): { engine: Engine; host: string; port: number; username?: string; database?: string } | undefined {
  const engine = HTTP_ENGINES.find((e) => e === d.engine);
  if (!engine || d.source === "file" || d.port === 0) return undefined;
  // Listening on every address still means this server: dial loopback.
  const host = d.host === "" || d.host === "0.0.0.0" || d.host === "::" ? "127.0.0.1" : d.host;
  const base = { engine, host, port: d.port };
  if (!d.installedByPanel || !PANEL_RECIPE_ADMIN.has(engine)) return base;
  return { ...base, username: "admin", ...(engine === "influxdb" ? { database: "panel" } : {}) };
}

/** The HTTP engines Tools › Databases installs, each with an "admin" login (database_images.go). */
const PANEL_RECIPE_ADMIN: ReadonlySet<Engine> = new Set(["clickhouse", "couchdb", "influxdb"]);

/**
 * A pasted connection string with its password hidden, to show back
 * what the panel read: postgres://app:••••••@host/db.
 */
export function maskConnectionString(text: string): string {
  return text.replace(/^([a-z][a-z0-9+.-]*:\/\/[^:@/?]*):([^@/?]*)@/i, (_m, head: string, pass: string) =>
    pass === "" ? `${head}:@` : `${head}:••••••@`,
  );
}

/**
 * The engine a connection string names, if the panel can open it here.
 * http(s):// names no engine of its own: it fits the HTTP engine picked
 * (`picked`), and nothing else.
 */
export function engineFromConnectionString(text: string, picked?: Engine): Engine | undefined {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text.trim())?.[1]?.toLowerCase();
  if (scheme === "http" || scheme === "https") return picked && HTTP_ENGINES.includes(picked) ? picked : undefined;
  if (scheme === "postgres" || scheme === "postgresql") return "postgresql";
  if (scheme === "mysql") return "mysql";
  if (scheme === "mariadb") return "mariadb";
  if (scheme === "redis" || scheme === "rediss") return "redis";
  // mongodb+srv too: the API answers it with what to paste instead.
  if (scheme === "mongodb" || scheme === "mongodb+srv") return "mongodb";
  if (scheme === "sqlserver" || scheme === "mssql") return "mssql";
  if (scheme === "oracle") return "oracle";
  if (scheme === "cassandra" || scheme === "scylla" || scheme === "scylladb") return "cassandra";
  if (scheme === "neo4j" || scheme === "bolt" || scheme?.startsWith("neo4j+") || scheme?.startsWith("bolt+")) return "neo4j";
  return undefined;
}

/** "about 1.2M rows", from the engine's own estimate. */
export function formatEstimate(rows: number | null): string {
  if (rows === null) return "";
  if (rows < 1000) return `~${rows}`;
  if (rows < 1_000_000) return `~${(rows / 1000).toFixed(rows < 10_000 ? 1 : 0)}k`;
  return `~${(rows / 1_000_000).toFixed(1)}M`;
}

/** How a cell reads in the grid: NULL is shown as such, not as an empty string. */
export function cellText(value: Cell): string {
  if (value === null) return "NULL";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/** CSV of what is on screen, for copying (RFC 4180; formula-looking cells defused). */
export function resultToCsv(columns: readonly string[], rows: readonly (readonly Cell[])[]): string {
  const cell = (value: Cell | string) => {
    if (value === null) return "";
    let text = String(value);
    if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [columns, ...rows].map((row) => row.map(cell).join(",")).join("\r\n");
}

/** An id the API uses to find a running query when Cancel is pressed. */
export function newQueryId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** "12 rows in 34 ms", or "3 rows changed". */
export function resultSummary(result: { rows: readonly unknown[]; rowsAffected: number | null; hasMore: boolean; durationMs: number }): string {
  const time = result.durationMs < 1000 ? `${result.durationMs} ms` : `${(result.durationMs / 1000).toFixed(1)} s`;
  if (result.rowsAffected !== null && result.rows.length === 0) {
    return `${result.rowsAffected} ${result.rowsAffected === 1 ? "row" : "rows"} changed in ${time}`;
  }
  const count = `${result.rows.length}${result.hasMore ? "+" : ""}`;
  return `${count} ${result.rows.length === 1 && !result.hasMore ? "row" : "rows"} in ${time}`;
}

/**
 * The primary key of one row on screen, to pick it out in a change. None
 * when the table has no key, or a key value was cut for display (it
 * wouldn't match the row any more).
 */
export function rowKeyFor(
  columns: readonly string[],
  row: readonly Cell[],
  primaryKey: readonly string[],
  cutColumns: ReadonlySet<number> = new Set(),
): CellValueInput[] | undefined {
  if (primaryKey.length === 0) return undefined;
  const key: CellValueInput[] = [];
  for (const column of primaryKey) {
    const index = columns.indexOf(column);
    if (index === -1 || cutColumns.has(index)) return undefined;
    const value = row[index];
    if (value === undefined || value === null) return undefined;
    key.push({ column, cellValue: value });
  }
  return key;
}

/** The [row, column] pairs cut for display, as the columns cut in each row. */
export function cutColumnsByRow(truncated: readonly (readonly [number, number])[]): Map<number, Set<number>> {
  const byRow = new Map<number, Set<number>>();
  for (const [row, column] of truncated) {
    const set = byRow.get(row) ?? new Set<number>();
    set.add(column);
    byRow.set(row, set);
  }
  return byRow;
}

/** What the API needs typed to run a destructive statement, from its 4111 error. */
export function confirmFromError(error: unknown): { reason: string; confirmName: string } | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== API_ERROR_CODES.databaseConfirmRequired) return undefined;
  const details = error.body?.data.details ?? {};
  const confirmName = typeof details.confirmName === "string" ? details.confirmName : "";
  if (confirmName === "") return undefined;
  return { reason: typeof details.reason === "string" ? details.reason : "", confirmName };
}

/** "1 row changed", "3 rows changed". */
export function rowsChangedText(count: number): string {
  return `${count} ${count === 1 ? "row" : "rows"} changed`;
}
