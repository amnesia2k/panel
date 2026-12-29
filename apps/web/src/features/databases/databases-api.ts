import { isAxiosError } from "axios";
import { z } from "zod";
import { api } from "@/lib/api/clients";
import { basePath } from "@/lib/base-path";
import { apiErrorSchema } from "@/lib/api/contracts";
import { ApiRequestError, requestData } from "@/lib/api/request";
import {
  accessPreviewSchema,
  appliedChangeSchema,
  changePreviewSchema,
  connectionSchema,
  cypherRunSchema,
  driverPacksSchema,
  graphItemsSchema,
  graphSchemaSchema,
  neighbourhoodSchema,
  docCollectionSchema,
  docPageSchema,
  docQueryRunSchema,
  docTreeSchema,
  dumpStartedSchema,
  explainNodeSchema,
  flavourSchema,
  kvCommandRunSchema,
  kvDatabasesSchema,
  kvScanSchema,
  kvValueSchema,
  historySchema,
  overviewSchema,
  queryRunSchema,
  rowsPageSchema,
  savedQuerySchema,
  tableInfoSchema,
  testResultSchema,
  treeSchema,
  type AccessPreview,
  type AppliedChange,
  type ChangePreview,
  type ChangeRequest,
  type Connection,
  type CypherRun,
  type DriverPackName,
  type DriverPacks,
  type GraphItems,
  type GraphSchema,
  type Neighbourhood,
  type DocChangeRequest,
  type KeyChangeRequest,
  type DumpStarted,
  type ConnectionInput,
  type DatabasesOverview,
  type DatabaseTree,
  type DocCollectionInfo,
  type DocOperation,
  type DocPage,
  type DocQueryRun,
  type DocTree,
  type KvCommandRun,
  type KvDatabase,
  type KvScan,
  type KvValue,
  type ExplainNode,
  type Flavour,
  type HistoryEntry,
  type QueryRun,
  type RowFilter,
  type RowsPage,
  type SavedQuery,
  type TableInfo,
  type TestResult,
} from "./databases-contracts";

const connectionPath = (id: string) => `/databases/connections/${encodeURIComponent(id)}`;

/** Past the connection's own limit, so the database's timeout answers first, not the browser's. */
const QUERY_GRACE_MS = 15_000;

export function getDatabasesOverview(signal?: AbortSignal): Promise<DatabasesOverview> {
  return requestData(api.get<unknown>("/databases", { signal }), overviewSchema);
}

export function getConnection(id: string, signal?: AbortSignal): Promise<Connection> {
  return requestData(api.get<unknown>(connectionPath(id), { signal }), connectionSchema);
}

export function createConnection(input: ConnectionInput): Promise<Connection> {
  return requestData(api.post<unknown>("/databases/connections", input), connectionSchema);
}

export function updateConnection(id: string, input: ConnectionInput): Promise<Connection> {
  return requestData(api.put<unknown>(connectionPath(id), input), connectionSchema);
}

export async function deleteConnection(id: string): Promise<void> {
  await requestData(api.delete<unknown>(connectionPath(id)), z.unknown());
}

export function testConnection(input: ConnectionInput): Promise<TestResult> {
  return requestData(api.post<unknown>("/databases/connections/test", input, { timeout: 30_000 }), testResultSchema);
}

/** Which engine answered (CockroachDB, TiDB…): connects, so it has the health reads' longer limit. */
export function getConnectionFlavour(id: string, signal?: AbortSignal): Promise<Flavour> {
  return requestData(api.get<unknown>(`${connectionPath(id)}/flavour`, { signal, timeout: 30_000 }), flavourSchema);
}

export function testSavedConnection(id: string): Promise<TestResult> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/test`, {}, { timeout: 30_000 }), testResultSchema);
}

export function openSqliteFile(path: string): Promise<Connection> {
  return requestData(api.post<unknown>("/databases/sqlite", { path }), connectionSchema);
}

export function getAccessPreview(engine: string, mode: "read" | "write"): Promise<AccessPreview> {
  return requestData(api.get<unknown>("/databases/access/preview", { params: { engine, mode } }), accessPreviewSchema);
}

/** adminLogin: a MongoDB/Redis administrator typed for this one call; the API passes it on and keeps nothing. */
export function createAccess(engine: string, mode: "read" | "write", adminLogin?: { adminUser: string; adminPassword: string }): Promise<Connection> {
  return requestData(api.post<unknown>("/databases/access", { engine, mode, ...adminLogin }, { timeout: 30_000 }), connectionSchema);
}

/** Removes the panel's own login from this server's engine (and its saved connection). */
export async function dropAccess(engine: string, mode: "read" | "write"): Promise<void> {
  await requestData(api.delete<unknown>("/databases/access", { params: { engine, mode }, timeout: 30_000 }), z.unknown());
}

export function getTree(id: string, database: string, signal?: AbortSignal): Promise<DatabaseTree> {
  return requestData(
    api.get<unknown>(`${connectionPath(id)}/tree`, { params: database ? { database } : {}, signal, timeout: 45_000 }),
    treeSchema,
  );
}

export function getTable(id: string, ref: { database: string; schema: string; table: string }, signal?: AbortSignal): Promise<TableInfo> {
  return requestData(
    api.get<unknown>(`${connectionPath(id)}/table`, {
      params: { ...(ref.database ? { database: ref.database } : {}), schema: ref.schema, table: ref.table },
      signal,
      timeout: 45_000,
    }),
    tableInfoSchema,
  );
}

export interface RowsRequest {
  database: string;
  schema: string;
  table: string;
  sort?: string;
  dir: "asc" | "desc";
  filters: RowFilter[];
  cursor?: string;
}

export function getRows(id: string, request: RowsRequest, timeoutMs: number, signal?: AbortSignal): Promise<RowsPage> {
  const { database, ...rest } = request;
  return requestData(
    api.post<unknown>(`${connectionPath(id)}/rows`, { ...rest, ...(database ? { database } : {}) }, { signal, timeout: timeoutMs + QUERY_GRACE_MS }),
    rowsPageSchema,
  );
}

export function runQuery(
  id: string,
  body: { database?: string; sql: string; queryId: string; allowWrites?: boolean; confirm?: string },
  timeoutMs: number,
): Promise<QueryRun> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/query`, body, { timeout: timeoutMs + QUERY_GRACE_MS }), queryRunSchema);
}

export function explainQuery(id: string, body: { database?: string; sql: string }, timeoutMs: number): Promise<ExplainNode[]> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/explain`, body, { timeout: timeoutMs + QUERY_GRACE_MS }), z.array(explainNodeSchema));
}

export async function cancelQuery(id: string, queryId: string): Promise<void> {
  await requestData(api.post<unknown>(`${connectionPath(id)}/queries/${encodeURIComponent(queryId)}/cancel`, {}), z.unknown());
}

export function getHistory(id: string, signal?: AbortSignal): Promise<HistoryEntry[]> {
  return requestData(api.get<unknown>(`${connectionPath(id)}/history`, { signal }), historySchema);
}

export function getSavedQueries(id: string, signal?: AbortSignal): Promise<SavedQuery[]> {
  return requestData(api.get<unknown>(`${connectionPath(id)}/saved-queries`, { signal }), z.array(savedQuerySchema));
}

export function saveQuery(id: string, name: string, statement: string): Promise<SavedQuery> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/saved-queries`, { name, statement }), savedQuerySchema);
}

export async function deleteSavedQuery(id: string, savedId: string): Promise<void> {
  await requestData(api.delete<unknown>(`${connectionPath(id)}/saved-queries/${encodeURIComponent(savedId)}`), z.unknown());
}

export interface ExportRequest {
  format: "csv" | "json";
  database?: string;
  sql?: string;
  schema?: string;
  table?: string;
}

/** Downloads a statement's result or a table; the file name comes from the API. */
export async function exportResult(id: string, request: ExportRequest, timeoutMs: number): Promise<void> {
  try {
    const response = await api.post<Blob>(`${connectionPath(id)}/export`, request, {
      responseType: "blob",
      // An export reads up to 100 MB; give it the limit plus time to send.
      timeout: timeoutMs + 5 * 60_000,
    });
    const disposition = String(response.headers["content-disposition"] ?? "");
    const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `export.${request.format}`;
    const url = URL.createObjectURL(response.data);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
  } catch (error: unknown) {
    // An error comes back as a Blob too: read its envelope for the message.
    if (isAxiosError(error) && error.response?.data instanceof Blob) {
      try {
        const body = apiErrorSchema.safeParse(JSON.parse(await error.response.data.text()));
        if (body.success) throw new ApiRequestError(error.response.status, body.data.message, body.data);
      } catch (inner: unknown) {
        if (inner instanceof ApiRequestError) throw inner;
      }
      throw new ApiRequestError(error.response.status, "The export failed. Try again.");
    }
    throw new ApiRequestError(0, "The export failed. Check your connection.");
  }
}

// Key-value stores.

export function getKvDatabases(id: string, signal?: AbortSignal): Promise<KvDatabase[]> {
  return requestData(api.get<unknown>(`${connectionPath(id)}/kv/databases`, { signal, timeout: 45_000 }), kvDatabasesSchema);
}

export interface KvScanRequest {
  database: number;
  pattern?: string;
  type?: string;
  cursor?: string;
}

export function scanKeys(id: string, request: KvScanRequest, signal?: AbortSignal): Promise<KvScan> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/kv/scan`, request, { signal, timeout: 45_000 }), kvScanSchema);
}

export function getKvValue(id: string, request: { database: number; ref: string; cursor?: string }, signal?: AbortSignal): Promise<KvValue> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/kv/value`, request, { signal, timeout: 45_000 }), kvValueSchema);
}

export function runKvCommand(
  id: string,
  body: { database: number; command: string; allowWrites?: boolean; confirm?: string },
  timeoutMs: number,
): Promise<KvCommandRun> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/kv/command`, body, { timeout: timeoutMs + QUERY_GRACE_MS }), kvCommandRunSchema);
}

// Document databases.

export function getDocTree(id: string, database: string, signal?: AbortSignal): Promise<DocTree> {
  return requestData(
    api.get<unknown>(`${connectionPath(id)}/documents/tree`, { params: database ? { database } : {}, signal, timeout: 45_000 }),
    docTreeSchema,
  );
}

export function getDocCollection(id: string, ref: { database: string; collection: string }, signal?: AbortSignal): Promise<DocCollectionInfo> {
  return requestData(
    api.get<unknown>(`${connectionPath(id)}/documents/collection`, {
      params: { ...(ref.database ? { database: ref.database } : {}), collection: ref.collection },
      signal,
      timeout: 45_000,
    }),
    docCollectionSchema,
  );
}

export interface DocFindRequest {
  database: string;
  collection: string;
  filter?: string;
  sort?: string;
  projection?: string;
  cursor?: string;
}

export function findDocuments(id: string, request: DocFindRequest, timeoutMs: number, signal?: AbortSignal): Promise<DocPage> {
  const { database, ...rest } = request;
  return requestData(
    api.post<unknown>(`${connectionPath(id)}/documents/find`, { ...rest, ...(database ? { database } : {}) }, { signal, timeout: timeoutMs + QUERY_GRACE_MS }),
    docPageSchema,
  );
}

export function runDocQuery(
  id: string,
  body: { database?: string; collection: string; operation: DocOperation; body: string; allowWrites?: boolean; confirm?: string },
  timeoutMs: number,
): Promise<DocQueryRun> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/documents/query`, body, { timeout: timeoutMs + QUERY_GRACE_MS }), docQueryRunSchema);
}

/** The exact statement a change would run. */
export function previewChange(id: string, change: ChangeRequest, timeoutMs: number): Promise<ChangePreview> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/changes/preview`, change, { timeout: timeoutMs + QUERY_GRACE_MS }), changePreviewSchema);
}

/** Runs a change (read-write connection, admin, password within 5 minutes). */
export function applyChange(id: string, change: ChangeRequest & { confirm?: string }, timeoutMs: number): Promise<AppliedChange> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/changes`, change, { timeout: timeoutMs + QUERY_GRACE_MS }), appliedChangeSchema);
}

/** Starts a dump of this server's database (asks for the password: 1006). */
export function startDump(id: string, database?: string): Promise<DumpStarted> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/dumps`, database ? { database } : {}, { timeout: 30_000 }), dumpStartedSchema);
}

/**
 * The dump's download address. A plain link, so the browser streams the
 * file to disk; a fetch would hold the whole dump in memory first.
 */
export function dumpDownloadUrl(dumpId: string): string {
  return `${basePath()}/api/v1/databases/dumps/${encodeURIComponent(dumpId)}`;
}

// Changes to keys and documents (7.3).

export function previewKvChange(id: string, change: KeyChangeRequest, timeoutMs: number): Promise<ChangePreview> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/kv/changes/preview`, change, { timeout: timeoutMs + QUERY_GRACE_MS }), changePreviewSchema);
}

export function applyKvChange(id: string, change: KeyChangeRequest & { confirm?: string }, timeoutMs: number): Promise<AppliedChange> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/kv/changes`, change, { timeout: timeoutMs + QUERY_GRACE_MS }), appliedChangeSchema);
}

export function previewDocChange(id: string, change: DocChangeRequest, timeoutMs: number): Promise<ChangePreview> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/documents/changes/preview`, change, { timeout: timeoutMs + QUERY_GRACE_MS }), changePreviewSchema);
}

export function applyDocChange(id: string, change: DocChangeRequest & { confirm?: string }, timeoutMs: number): Promise<AppliedChange> {
  return requestData(api.post<unknown>(`${connectionPath(id)}/documents/changes`, change, { timeout: timeoutMs + QUERY_GRACE_MS }), appliedChangeSchema);
}

/** Which driver packs are installed, and each one's download size. */
export function getDriverPacks(signal?: AbortSignal): Promise<DriverPacks> {
  return requestData(api.get<unknown>("/databases/driver-packs", { signal, timeout: 30_000 }), driverPacksSchema);
}

/** Downloads, checks and unpacks one pack (admins; a few MB from the release). */
export async function installDriverPack(name: DriverPackName): Promise<void> {
  await requestData(api.post<unknown>(`/databases/driver-packs/${encodeURIComponent(name)}/install`, {}, { timeout: 180_000 }), z.unknown());
}

const graphPath = (id: string) => `${connectionPath(id)}/graph`;

export function getGraphSchema(id: string, database: string, signal?: AbortSignal): Promise<GraphSchema> {
  return requestData(api.get<unknown>(`${graphPath(id)}/schema`, { params: database ? { database } : {}, signal, timeout: 45_000 }), graphSchemaSchema);
}

export interface GraphItemsRequest {
  database: string;
  kind: "nodes" | "relationships";
  name: string;
  skip: number;
}

export function getGraphItems(id: string, request: GraphItemsRequest, timeoutMs: number, signal?: AbortSignal): Promise<GraphItems> {
  const { database, ...rest } = request;
  return requestData(
    api.post<unknown>(`${graphPath(id)}/items`, { ...(database ? { database } : {}), ...rest }, { signal, timeout: timeoutMs + QUERY_GRACE_MS }),
    graphItemsSchema,
  );
}

export function getNeighbours(id: string, database: string, nodeId: string, timeoutMs: number, signal?: AbortSignal): Promise<Neighbourhood> {
  return requestData(
    api.post<unknown>(`${graphPath(id)}/neighbours`, { ...(database ? { database } : {}), nodeId }, { signal, timeout: timeoutMs + QUERY_GRACE_MS }),
    neighbourhoodSchema,
  );
}

export function runCypher(
  id: string,
  body: { database?: string; query: string; allowWrites?: boolean; confirm?: string },
  timeoutMs: number,
): Promise<CypherRun> {
  return requestData(api.post<unknown>(`${graphPath(id)}/query`, body, { timeout: timeoutMs + QUERY_GRACE_MS }), cypherRunSchema);
}
