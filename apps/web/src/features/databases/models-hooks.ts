import { queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { databasesKeys } from "./databases-keys";
import {
  getSearchIndex,
  getSearchIndices,
  getSearchPage,
  getTsBuckets,
  getTsLatest,
  getTsMeasurement,
  getTsMeasurements,
  type SearchPageRequest,
} from "./models-api";

/** Indices and buckets change when someone adds one, rarely while a page is open. */
const CATALOG_STALE_MS = 60_000;

export const searchIndicesQueryOptions = (id: string) =>
  queryOptions({ queryKey: databasesKeys.searchIndices(id), queryFn: ({ signal }) => getSearchIndices(id, signal), staleTime: CATALOG_STALE_MS });

export function useSearchIndices(id: string) {
  return useQuery(searchIndicesQueryOptions(id));
}

export function useSearchIndex(id: string, index: string | undefined) {
  return useQuery({
    queryKey: databasesKeys.searchIndex(id, index ?? ""),
    queryFn: ({ signal }) => getSearchIndex(id, index ?? "", signal),
    enabled: index !== undefined,
    staleTime: CATALOG_STALE_MS,
  });
}

/** An index's documents, a page at a time. Never cached once the view closes: they may hold anything. */
export function useSearchPage(id: string, request: SearchPageRequest | undefined, timeoutMs: number) {
  return useInfiniteQuery({
    queryKey: databasesKeys.searchPage(id, request),
    queryFn: ({ signal, pageParam }) =>
      getSearchPage(id, { ...(request as SearchPageRequest), ...(pageParam ? { cursor: pageParam } : {}) }, timeoutMs, signal),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: request !== undefined,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export const tsBucketsQueryOptions = (id: string) =>
  queryOptions({ queryKey: databasesKeys.tsBuckets(id), queryFn: ({ signal }) => getTsBuckets(id, signal), staleTime: CATALOG_STALE_MS });

export function useTsBuckets(id: string) {
  return useQuery(tsBucketsQueryOptions(id));
}

export function useTsMeasurements(id: string, bucket: string | undefined) {
  return useQuery({
    queryKey: databasesKeys.tsMeasurements(id, bucket ?? ""),
    queryFn: ({ signal }) => getTsMeasurements(id, bucket ?? "", signal),
    enabled: bucket !== undefined && bucket !== "",
    staleTime: CATALOG_STALE_MS,
  });
}

export function useTsMeasurement(id: string, bucket: string, measurement: string | undefined) {
  return useQuery({
    queryKey: databasesKeys.tsMeasurement(id, bucket, measurement ?? ""),
    queryFn: ({ signal }) => getTsMeasurement(id, bucket, measurement ?? "", signal),
    enabled: measurement !== undefined,
    staleTime: CATALOG_STALE_MS,
  });
}

/** The newest points of one measurement. Not kept once the view closes. */
export function useTsLatest(id: string, request: { bucket: string; measurement: string; rangeSeconds: number } | undefined, timeoutMs: number) {
  return useQuery({
    queryKey: databasesKeys.tsLatest(id, request),
    queryFn: ({ signal }) => getTsLatest(id, request ?? { bucket: "", measurement: "", rangeSeconds: 0 }, timeoutMs, signal),
    enabled: request !== undefined,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
