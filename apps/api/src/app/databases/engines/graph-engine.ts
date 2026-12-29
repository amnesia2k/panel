import type { Cell } from '../domain/cells';
import type { CallContext, EngineBase } from './database-engine';
import type { EngineOverview } from './health';

/**
 * The graph model (Neo4j): labels and relationship types with counts,
 * nodes and relationships as a table, one node's neighbours as a small
 * graph, and Cypher (PLAN.md 5.9.2). Ids are the engine's own element ids,
 * as text.
 */

export interface GraphCount {
  name: string;
  /** From the engine's count store (cheap); null when it couldn't say. */
  count: number | null;
}

export interface GraphSchema {
  databases: string[];
  current: string;
  labels: GraphCount[];
  relationshipTypes: GraphCount[];
  propertyKeys: string[];
}

export interface GraphNode {
  id: string;
  labels: string[];
  /** Values cut at the display cap, like table cells. */
  properties: Record<string, Cell>;
}

export interface GraphRelationship {
  id: string;
  type: string;
  start: string;
  end: string;
  properties: Record<string, Cell>;
}

/** Nodes of one label, or relationships of one type, a page at a time. */
export interface GraphItemsRequest {
  database: string;
  kind: 'nodes' | 'relationships';
  /** The label or relationship type, as listed by schema(). */
  name: string;
  skip: number;
  limit: number;
  timeoutMs: number;
}

export interface GraphItems {
  nodes: GraphNode[];
  relationships: GraphRelationship[];
  /** For relationships: the nodes at either end, so the table can name them. */
  ends: GraphNode[];
  hasMore: boolean;
}

export interface Neighbourhood {
  center: GraphNode | null;
  nodes: GraphNode[];
  relationships: GraphRelationship[];
  /** More neighbours than were shown. */
  truncated: boolean;
}

export interface CypherRequest {
  database: string;
  query: string;
  /** Run in a READ transaction, which the server itself refuses to write in. */
  readOnly: boolean;
  timeoutMs: number;
  maxRows: number;
}

export interface CypherResult {
  columns: string[];
  rows: Cell[][];
  truncated: Array<[number, number]>;
  hasMore: boolean;
  /** Nodes and relationships the result returned, for the graph view. */
  nodes: GraphNode[];
  relationships: GraphRelationship[];
  /** Nodes, relationships and properties changed, when the query wrote. */
  rowsAffected: number | null;
  command: string;
}

export interface GraphEngine<Pool = unknown> extends EngineBase<Pool> {
  readonly model: 'graph';

  schema(pool: Pool, ctx: CallContext, database: string): Promise<GraphSchema>;
  items(
    pool: Pool,
    ctx: CallContext,
    request: GraphItemsRequest,
  ): Promise<GraphItems>;
  neighbours(
    pool: Pool,
    ctx: CallContext,
    request: { database: string; id: string; limit: number; timeoutMs: number },
  ): Promise<Neighbourhood>;
  cypher(
    pool: Pool,
    ctx: CallContext,
    request: CypherRequest,
  ): Promise<CypherResult>;

  overview?(pool: Pool, ctx: CallContext): Promise<EngineOverview>;
}
