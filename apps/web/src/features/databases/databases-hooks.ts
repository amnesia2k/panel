import { keepPreviousData, queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createAccess,
  createConnection,
  deleteConnection,
  deleteSavedQuery,
  dropAccess,
  findDocuments,
  getConnection,
  getConnectionFlavour,
  getDatabasesOverview,
  getDocCollection,
  getDocTree,
  getDriverPacks,
  getGraphItems,
  getGraphSchema,
  getNeighbours,
  installDriverPack,
  getHistory,
  getKvDatabases,
  getKvValue,
  getRows,
  getSavedQueries,
  getTable,
  getTree,
  openSqliteFile,
  saveQuery,
  scanKeys,
  updateConnection,
  type DocFindRequest,
  type GraphItemsRequest,
  type KvScanRequest,
  type RowsRequest,
} from "./databases-api";
import type { ConnectionInput, DriverPackName } from "./databases-contracts";
import { databasesKeys } from "./databases-keys";

/** The catalog changes when someone adds a table, rarely while a page is open. */
const CATALOG_STALE_MS = 60_000;

/** The engine behind a connection does not change while a page is open. */
export function useConnectionFlavour(id: string) {
  return useQuery({
    queryKey: [...databasesKeys.connection(id), "flavour"] as const,
    queryFn: ({ signal }) => getConnectionFlavour(id, signal),
    staleTime: Infinity,
    retry: false,
  });
}

export const databasesQueryOptions = () =>
  queryOptions({
    queryKey: databasesKeys.overview(),
    queryFn: ({ signal }) => getDatabasesOverview(signal),
    // Discovery inspects the server (processes, containers, files): not on every focus.
    staleTime: 30_000,
  });

export function useDatabases() {
  return useQuery(databasesQueryOptions());
}

export const connectionQueryOptions = (id: string) =>
  queryOptions({
    queryKey: databasesKeys.connection(id),
    queryFn: ({ signal }) => getConnection(id, signal),
  });

export function useConnection(id: string) {
  return useQuery(connectionQueryOptions(id));
}

export const treeQueryOptions = (id: string, database: string) =>
  queryOptions({
    queryKey: databasesKeys.tree(id, database),
    queryFn: ({ signal }) => getTree(id, database, signal),
    staleTime: CATALOG_STALE_MS,
  });

export function useTree(id: string, database: string) {
  return useQuery(treeQueryOptions(id, database));
}

export function useTable(id: string, ref: { database: string; schema: string; table: string } | undefined) {
  return useQuery({
    queryKey: databasesKeys.table(id, ref?.database ?? "", ref?.schema ?? "", ref?.table ?? ""),
    queryFn: ({ signal }) => getTable(id, ref ?? { database: "", schema: "", table: "" }, signal),
    enabled: ref !== undefined,
    staleTime: CATALOG_STALE_MS,
  });
}

/** One page of a table. Row data is never cached once the grid closes: it may hold anything. */
export function useRows(id: string, request: RowsRequest | undefined, timeoutMs: number) {
  return useQuery({
    queryKey: databasesKeys.rows(id, request),
    queryFn: ({ signal }) => getRows(id, request as RowsRequest, timeoutMs, signal),
    enabled: request !== undefined,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  });
}

export function useHistory(id: string) {
  return useQuery({ queryKey: databasesKeys.history(id), queryFn: ({ signal }) => getHistory(id, signal), gcTime: 0 });
}

export function useSavedQueries(id: string) {
  return useQuery({ queryKey: databasesKeys.saved(id), queryFn: ({ signal }) => getSavedQueries(id, signal) });
}

export function useSaveConnection(id?: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ConnectionInput) => (id ? updateConnection(id, input) : createConnection(input)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: databasesKeys.all }),
  });
}

export function useDeleteConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteConnection(id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: databasesKeys.overview() }),
  });
}

export function useOpenSqlite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (path: string) => openSqliteFile(path),
    onSettled: () => queryClient.invalidateQueries({ queryKey: databasesKeys.overview() }),
  });
}

export function useCreateAccess() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ engine, mode, adminLogin }: { engine: string; mode: "read" | "write"; adminLogin?: { adminUser: string; adminPassword: string } }) =>
      createAccess(engine, mode, adminLogin),
    onSettled: () => queryClient.invalidateQueries({ queryKey: databasesKeys.overview() }),
  });
}

export function useSaveQuery(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ name, statement }: { name: string; statement: string }) => saveQuery(id, name, statement),
    onSettled: () => queryClient.invalidateQueries({ queryKey: databasesKeys.saved(id) }),
  });
}

export function useDeleteSavedQuery(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (savedId: string) => deleteSavedQuery(id, savedId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: databasesKeys.saved(id) }),
  });
}

export function useDropAccess() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ engine, mode }: { engine: string; mode: "read" | "write" }) => dropAccess(engine, mode),
    onSettled: () => queryClient.invalidateQueries({ queryKey: databasesKeys.all }),
  });
}

// Key-value stores. Keys and values are the user's data: never kept once
// the screen closes (gcTime 0), like table rows.

export function useKvDatabases(id: string) {
  return useQuery({ queryKey: databasesKeys.kvDatabases(id), queryFn: ({ signal }) => getKvDatabases(id, signal), staleTime: CATALOG_STALE_MS });
}

/** Keys a SCAN page at a time; "Load more" continues from the server's cursor. */
export function useKvKeys(id: string, request: Omit<KvScanRequest, "cursor">) {
  return useInfiniteQuery({
    queryKey: databasesKeys.kvKeys(id, request),
    queryFn: ({ signal, pageParam }) => scanKeys(id, { ...request, ...(pageParam ? { cursor: pageParam } : {}) }, signal),
    initialPageParam: "",
    getNextPageParam: (last) => (last.cursor === "" || last.unsupported ? undefined : last.cursor),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/** One key's value; long collections continue from the value's own cursor. */
export function useKvValue(id: string, database: number, ref: string | undefined) {
  return useInfiniteQuery({
    queryKey: databasesKeys.kvValue(id, database, ref ?? ""),
    queryFn: ({ signal, pageParam }) => getKvValue(id, { database, ref: ref ?? "", ...(pageParam ? { cursor: pageParam } : {}) }, signal),
    initialPageParam: "",
    getNextPageParam: (last) => last.cursor ?? undefined,
    enabled: ref !== undefined,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

// Document databases.

export const docTreeQueryOptions = (id: string, database: string) =>
  queryOptions({
    queryKey: databasesKeys.docTree(id, database),
    queryFn: ({ signal }) => getDocTree(id, database, signal),
    staleTime: CATALOG_STALE_MS,
  });

export function useDocTree(id: string, database: string) {
  return useQuery(docTreeQueryOptions(id, database));
}

export function useDocCollection(id: string, ref: { database: string; collection: string } | undefined) {
  return useQuery({
    queryKey: databasesKeys.docCollection(id, ref?.database ?? "", ref?.collection ?? ""),
    queryFn: ({ signal }) => getDocCollection(id, ref ?? { database: "", collection: "" }, signal),
    enabled: ref !== undefined,
    staleTime: CATALOG_STALE_MS,
  });
}

/** A collection's documents, a page at a time. */
export function useDocuments(id: string, request: DocFindRequest | undefined, timeoutMs: number) {
  return useInfiniteQuery({
    queryKey: databasesKeys.docFind(id, request),
    queryFn: ({ signal, pageParam }) =>
      findDocuments(id, { ...(request as DocFindRequest), ...(pageParam ? { cursor: pageParam } : {}) }, timeoutMs, signal),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: request !== undefined,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/** Which driver packs are installed. Changes only when an admin installs one. */
export function useDriverPacks(enabled = true) {
  return useQuery({
    queryKey: databasesKeys.driverPacks(),
    queryFn: ({ signal }) => getDriverPacks(signal),
    staleTime: CATALOG_STALE_MS,
    enabled,
  });
}

export function useInstallDriverPack() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: DriverPackName) => installDriverPack(name),
    // Every screen that failed for want of the driver tries again.
    onSettled: () => queryClient.invalidateQueries({ queryKey: databasesKeys.all }),
  });
}

export function useGraphSchema(id: string, database: string) {
  return useQuery({
    queryKey: databasesKeys.graphSchema(id, database),
    queryFn: ({ signal }) => getGraphSchema(id, database, signal),
    staleTime: CATALOG_STALE_MS,
  });
}

export function useGraphItems(id: string, request: GraphItemsRequest | undefined, timeoutMs: number) {
  return useQuery({
    queryKey: databasesKeys.graphItems(id, request),
    queryFn: ({ signal }) => getGraphItems(id, request ?? { database: "", kind: "nodes", name: "", skip: 0 }, timeoutMs, signal),
    enabled: request !== undefined,
    placeholderData: keepPreviousData,
  });
}

export function useNeighbours(id: string, database: string, nodeId: string | undefined, timeoutMs: number) {
  return useQuery({
    queryKey: databasesKeys.neighbours(id, database, nodeId ?? ""),
    queryFn: ({ signal }) => getNeighbours(id, database, nodeId ?? "", timeoutMs, signal),
    enabled: nodeId !== undefined,
  });
}
