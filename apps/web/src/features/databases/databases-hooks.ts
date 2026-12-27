import { keepPreviousData, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createAccess,
  createConnection,
  deleteConnection,
  deleteSavedQuery,
  dropAccess,
  getConnection,
  getDatabasesOverview,
  getHistory,
  getRows,
  getSavedQueries,
  getTable,
  getTree,
  openSqliteFile,
  saveQuery,
  updateConnection,
  type RowsRequest,
} from "./databases-api";
import type { ConnectionInput } from "./databases-contracts";
import { databasesKeys } from "./databases-keys";

/** The catalog changes when someone adds a table, rarely while a page is open. */
const CATALOG_STALE_MS = 60_000;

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
    mutationFn: ({ engine, mode }: { engine: string; mode: "read" | "write" }) => createAccess(engine, mode),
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
