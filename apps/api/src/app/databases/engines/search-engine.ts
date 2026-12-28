import type { BuiltPreview, ChangeResult } from './data-change';
import type { CallContext, EngineBase } from './database-engine';

/**
 * The search model (Elasticsearch, OpenSearch; later Meilisearch and
 * friends): indices with their health and size, a page of documents with
 * the mapping beside it, the query DSL as JSON, and one document at a time
 * changed. Mappings and index settings are never changed from here in
 * Phase 7 (PLAN.md 5.9.2): a wrong mapping change can need a full reindex.
 */

export type IndexHealth = 'green' | 'yellow' | 'red' | 'unknown';

export interface SearchIndex {
  name: string;
  health: IndexHealth;
  /** open or close. */
  status: string;
  docs: number | null;
  /** On disk, all copies. */
  bytes: number | null;
  primaries: number | null;
  replicas: number | null;
  /** Aliases pointing at it. */
  aliases: string[];
  /** A dot-name kept by the engine or a plugin (.kibana, .security). */
  hidden: boolean;
}

export interface SearchTree {
  indices: SearchIndex[];
  /** The cluster's own word for its health: green, yellow, red. */
  clusterHealth: IndexHealth;
}

export interface SearchIndexInfo {
  name: string;
  docs: number | null;
  /** The mapping, indented JSON. */
  mapping: string;
  /** The index settings, indented JSON (read-only here). */
  settings: string;
  /** Field paths from the mapping, for the table view and the field list. */
  fields: string[];
}

export interface SearchHit {
  /** The document's _id. */
  id: string;
  /** The index it lives in (a pattern or alias can span several). */
  index: string;
  score: number | null;
  /** _source as indented JSON. */
  json: string;
  truncated: boolean;
  /**
   * `<seq_no>:<primary_term>`: sent back with a change so it applies only
   * to the version the page showed (if_seq_no / if_primary_term).
   */
  version: string;
}

export interface SearchPageRequest {
  /** An index, alias or pattern (logs-*). */
  index: string;
  /** Words for the simple search box; '' for every document. */
  text: string;
  /** '' for the first page. */
  cursor: string;
  limit: number;
  timeoutMs: number;
}

export interface SearchPage {
  hits: SearchHit[];
  /** How many match; at least this many when totalExact is false. */
  total: number | null;
  totalExact: boolean;
  nextCursor: string | null;
}

export interface SearchQueryRequest {
  index: string;
  /** A _search body as JSON (query, size, sort, aggs...). */
  body: string;
  timeoutMs: number;
  maxHits: number;
}

export interface SearchQueryResult {
  hits: SearchHit[];
  total: number | null;
  totalExact: boolean;
  /** The aggregations, indented JSON, or null when the body asked for none. */
  aggregations: string | null;
  /** The engine's own timing. */
  tookMs: number | null;
}

/** One document by id, changed or removed; mappings are left alone. */
export type SearchChange =
  | {
      kind: 'search.replace';
      index: string;
      id: string;
      /** SearchHit.version: the change fails if the document changed since. */
      version: string;
      document: string;
    }
  | {
      kind: 'search.insert';
      index: string;
      /** '' to let the engine pick one. */
      id: string;
      document: string;
    }
  | {
      kind: 'search.delete';
      index: string;
      documents: Array<{ id: string; version: string }>;
    };

export interface SearchEngine<Pool = unknown> extends EngineBase<Pool> {
  readonly model: 'search';
  indices(pool: Pool, ctx: CallContext): Promise<SearchTree>;
  index(pool: Pool, ctx: CallContext, name: string): Promise<SearchIndexInfo>;
  page(
    pool: Pool,
    ctx: CallContext,
    request: SearchPageRequest,
  ): Promise<SearchPage>;
  /** A _search: reads only, whatever the body says. */
  query(
    pool: Pool,
    ctx: CallContext,
    request: SearchQueryRequest,
  ): Promise<SearchQueryResult>;
  previewChange(change: SearchChange): BuiltPreview;
  applyChange(
    pool: Pool,
    ctx: CallContext,
    change: SearchChange,
    timeoutMs: number,
  ): Promise<ChangeResult>;
}
