import type { Cell, Connection, Discovered, Engine } from "./databases-contracts";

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
};

export const DEFAULT_PORT: Record<Engine, number> = {
  postgresql: 5432,
  mysql: 3306,
  mariadb: 3306,
  sqlite: 0,
  redis: 6379,
  valkey: 6379,
  mongodb: 27017,
  memcached: 11211,
};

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
 * A pasted connection string with its password hidden, to show back
 * what the panel read: postgres://app:••••••@host/db.
 */
export function maskConnectionString(text: string): string {
  return text.replace(/^([a-z][a-z0-9+.-]*:\/\/[^:@/?]*):([^@/?]*)@/i, (_m, head: string, pass: string) =>
    pass === "" ? `${head}:@` : `${head}:••••••@`,
  );
}

/** The engine a connection string names, if the panel can open it here. */
export function engineFromConnectionString(text: string): Engine | undefined {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text.trim())?.[1]?.toLowerCase();
  if (scheme === "postgres" || scheme === "postgresql") return "postgresql";
  if (scheme === "mysql") return "mysql";
  if (scheme === "mariadb") return "mariadb";
  if (scheme === "redis" || scheme === "rediss") return "redis";
  // mongodb+srv too: the API answers it with what to paste instead.
  if (scheme === "mongodb" || scheme === "mongodb+srv") return "mongodb";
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
