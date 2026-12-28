import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import { appliedChangeSchema, changePreviewSchema, type AppliedChange, type ChangePreview } from "./databases-contracts";
import {
  searchIndexInfoSchema,
  searchPageSchema,
  searchQueryRunSchema,
  searchTreeSchema,
  tsMeasurementSchema,
  tsMeasurementsSchema,
  tsQueryRunSchema,
  tsTableSchema,
  tsTreeSchema,
  type SearchChangeRequest,
  type SearchIndexInfo,
  type SearchPage,
  type SearchQueryRun,
  type SearchTree,
  type TsChangeRequest,
  type TsLanguage,
  type TsMeasurementInfo,
  type TsQueryRun,
  type TsTable,
  type TsTree,
} from "./models-contracts";

/** Calls for the search (Elasticsearch, OpenSearch) and time-series (InfluxDB) screens, 7.5. */

const searchPath = (id: string) => `/databases/connections/${encodeURIComponent(id)}/search`;
const tsPath = (id: string) => `/databases/connections/${encodeURIComponent(id)}/time-series`;

/** Past the connection's own limit, so the database's timeout answers first, not the browser's. */
const QUERY_GRACE_MS = 15_000;
/** Catalog reads (indices, buckets) ask the engine a few things in a row. */
const CATALOG_TIMEOUT_MS = 45_000;

export function getSearchIndices(id: string, signal?: AbortSignal): Promise<SearchTree> {
  return requestData(api.get<unknown>(`${searchPath(id)}/indices`, { signal, timeout: CATALOG_TIMEOUT_MS }), searchTreeSchema);
}

export function getSearchIndex(id: string, index: string, signal?: AbortSignal): Promise<SearchIndexInfo> {
  return requestData(api.get<unknown>(`${searchPath(id)}/index`, { params: { index }, signal, timeout: CATALOG_TIMEOUT_MS }), searchIndexInfoSchema);
}

/** filterText: the search box's words (a field the API lets hold < and >). */
export interface SearchPageRequest {
  index: string;
  filterText?: string;
}

export function getSearchPage(id: string, request: SearchPageRequest & { cursor?: string }, timeoutMs: number, signal?: AbortSignal): Promise<SearchPage> {
  return requestData(api.post<unknown>(`${searchPath(id)}/page`, request, { signal, timeout: timeoutMs + QUERY_GRACE_MS }), searchPageSchema);
}

export function runSearchQuery(id: string, body: { index: string; searchBody: string }, timeoutMs: number): Promise<SearchQueryRun> {
  return requestData(api.post<unknown>(`${searchPath(id)}/query`, body, { timeout: timeoutMs + QUERY_GRACE_MS }), searchQueryRunSchema);
}

export function previewSearchChange(id: string, change: SearchChangeRequest, timeoutMs: number): Promise<ChangePreview> {
  return requestData(api.post<unknown>(`${searchPath(id)}/changes/preview`, change, { timeout: timeoutMs + QUERY_GRACE_MS }), changePreviewSchema);
}

export function applySearchChange(id: string, change: SearchChangeRequest & { confirm?: string }, timeoutMs: number): Promise<AppliedChange> {
  return requestData(api.post<unknown>(`${searchPath(id)}/changes`, change, { timeout: timeoutMs + QUERY_GRACE_MS }), appliedChangeSchema);
}

export function getTsBuckets(id: string, signal?: AbortSignal): Promise<TsTree> {
  return requestData(api.get<unknown>(`${tsPath(id)}/buckets`, { signal, timeout: CATALOG_TIMEOUT_MS }), tsTreeSchema);
}

export function getTsMeasurements(id: string, bucket: string, signal?: AbortSignal): Promise<string[]> {
  return requestData(api.get<unknown>(`${tsPath(id)}/measurements`, { params: { bucket }, signal, timeout: CATALOG_TIMEOUT_MS }), tsMeasurementsSchema);
}

export function getTsMeasurement(id: string, bucket: string, measurement: string, signal?: AbortSignal): Promise<TsMeasurementInfo> {
  return requestData(
    api.get<unknown>(`${tsPath(id)}/measurement`, { params: { bucket, measurement }, signal, timeout: CATALOG_TIMEOUT_MS }),
    tsMeasurementSchema,
  );
}

export function getTsLatest(
  id: string,
  request: { bucket: string; measurement: string; rangeSeconds: number },
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<TsTable> {
  return requestData(api.post<unknown>(`${tsPath(id)}/latest`, request, { signal, timeout: timeoutMs + QUERY_GRACE_MS }), tsTableSchema);
}

/** statement: Flux or InfluxQL (the API lets that field hold < and >). */
export interface TsQueryRequest {
  language: TsLanguage;
  statement: string;
  bucket?: string;
  allowWrites?: boolean;
  confirm?: string;
  queryId?: string;
}

export function runTsQuery(id: string, body: TsQueryRequest, timeoutMs: number): Promise<TsQueryRun> {
  return requestData(api.post<unknown>(`${tsPath(id)}/query`, body, { timeout: timeoutMs + QUERY_GRACE_MS }), tsQueryRunSchema);
}

export async function cancelTsQuery(id: string, queryId: string): Promise<void> {
  await api.post(`${tsPath(id)}/query/${encodeURIComponent(queryId)}/cancel`);
}

export function previewTsChange(id: string, change: TsChangeRequest, timeoutMs: number): Promise<ChangePreview> {
  return requestData(api.post<unknown>(`${tsPath(id)}/changes/preview`, change, { timeout: timeoutMs + QUERY_GRACE_MS }), changePreviewSchema);
}

export function applyTsChange(id: string, change: TsChangeRequest & { confirm?: string }, timeoutMs: number): Promise<AppliedChange> {
  return requestData(api.post<unknown>(`${tsPath(id)}/changes`, change, { timeout: timeoutMs + QUERY_GRACE_MS }), appliedChangeSchema);
}
