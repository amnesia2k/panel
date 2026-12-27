import type { BuiltPreview, ChangeResult, DocumentChange } from './data-change';
import type { CallContext, EngineBase } from './database-engine';

/**
 * The document model (MongoDB, later CouchDB): databases, collections,
 * and documents shown as JSON. Documents travel as MongoDB Extended JSON
 * (relaxed) text, so an ObjectId or a date keeps its type on screen and
 * round-trips when the page sends it back.
 */

export type CollectionKind = 'collection' | 'view' | 'timeseries';

export interface DocCollection {
  name: string;
  kind: CollectionKind;
  /** From the collection's metadata, never a full count; null for views. */
  estimatedCount: number | null;
}

export interface DocTree {
  databases: string[];
  current: string;
  collections: DocCollection[];
}

export interface DocCollectionRef {
  database: string;
  collection: string;
}

export interface DocIndex {
  name: string;
  /** The index's keys as JSON, such as {"email": 1}. */
  keys: string;
  unique: boolean;
  sparse: boolean;
  /** TTL indexes: seconds after which documents are removed. */
  expireAfterSeconds: number | null;
}

export interface DocCollectionInfo {
  ref: DocCollectionRef;
  kind: CollectionKind;
  estimatedCount: number | null;
  indexes: DocIndex[];
  /** Top-level fields seen in a sample of documents, most common first (for the table view). */
  fields: string[];
  /** The collection's options (validator, capped size, view pipeline) as JSON. */
  options: string;
}

export interface DocItem {
  /** The _id as Extended JSON, to open or (in 7.3) change this document. */
  id: string;
  /** The whole document as relaxed Extended JSON, indented. */
  json: string;
  /** json was cut at the display cap. */
  truncated: boolean;
}

export interface DocFindRequest {
  ref: DocCollectionRef;
  /** Extended JSON objects; '' for none. */
  filter: string;
  sort: string;
  projection: string;
  /** '' for the first page. */
  cursor: string;
  limit: number;
  timeoutMs: number;
}

export interface DocPage {
  documents: DocItem[];
  nextCursor: string | null;
}

export type DocOperation = 'find' | 'aggregate' | 'count';

export interface DocQueryRequest {
  ref: DocCollectionRef;
  operation: DocOperation;
  /**
   * find: {"filter": {}, "sort": {}, "projection": {}, "limit": n, "skip": n}
   * aggregate: a pipeline array
   * count: a filter object
   */
  body: string;
  /** Refuses pipelines that write ($out, $merge). */
  readOnly: boolean;
  timeoutMs: number;
  maxDocuments: number;
}

export interface DocQueryResult {
  documents: DocItem[];
  hasMore: boolean;
  /** count's answer. */
  count: number | null;
}

export interface DocumentEngine<Pool = unknown> extends EngineBase<Pool> {
  readonly model: 'document';
  tree(pool: Pool, ctx: CallContext, database: string): Promise<DocTree>;
  collection(
    pool: Pool,
    ctx: CallContext,
    ref: DocCollectionRef,
  ): Promise<DocCollectionInfo>;
  find(pool: Pool, ctx: CallContext, request: DocFindRequest): Promise<DocPage>;
  query(
    pool: Pool,
    ctx: CallContext,
    request: DocQueryRequest,
  ): Promise<DocQueryResult>;
  /**
   * Structured changes (7.3): parses and checks the Extended JSON, and
   * shows the exact call; then makes it, one document operation each.
   */
  previewChange(change: DocumentChange): Promise<BuiltPreview>;
  applyChange(
    pool: Pool,
    ctx: CallContext,
    change: DocumentChange,
    timeoutMs: number,
  ): Promise<ChangeResult>;
}
