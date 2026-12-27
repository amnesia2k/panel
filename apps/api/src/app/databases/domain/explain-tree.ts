import type { ExplainNode } from '../engines/database-engine';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

function isObject(value: unknown): value is Record<string, Json> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** PostgreSQL's EXPLAIN (FORMAT JSON): [{ Plan: { "Node Type", Plans: [...] } }]. */
export function pgPlanToTree(json: unknown): ExplainNode[] {
  const first = Array.isArray(json) ? (json[0] as unknown) : json;
  if (!isObject(first) || !isObject(first.Plan)) return [];
  return [pgNode(first.Plan)];
}

const PG_DETAIL_KEYS = [
  'Relation Name',
  'Index Name',
  'Join Type',
  'Index Cond',
  'Filter',
  'Hash Cond',
  'Sort Key',
  'Startup Cost',
  'Total Cost',
  'Plan Rows',
];

function pgNode(plan: Record<string, Json>): ExplainNode {
  const children = Array.isArray(plan.Plans)
    ? plan.Plans.filter(isObject).map(pgNode)
    : [];
  const detail = PG_DETAIL_KEYS.filter((key) => plan[key] !== undefined)
    .map((key) => `${key}: ${formatScalar(plan[key])}`)
    .join(' · ');
  const type = plan['Node Type'];
  return { label: typeof type === 'string' ? type : 'Step', detail, children };
}

function formatScalar(value: Json | undefined): string {
  if (Array.isArray(value)) return value.map(formatScalar).join(', ');
  if (isObject(value)) return JSON.stringify(value);
  return String(value);
}

/**
 * Any nested JSON plan (MySQL's EXPLAIN FORMAT=JSON): each object becomes
 * a node named by its key, its plain values the detail, its nested
 * objects and arrays the children.
 */
export function jsonPlanToTree(json: unknown, label = 'query'): ExplainNode[] {
  if (Array.isArray(json))
    return json.flatMap((item) => jsonPlanToTree(item, label));
  if (!isObject(json)) return [];
  const details: string[] = [];
  const children: ExplainNode[] = [];
  for (const [key, value] of Object.entries(json)) {
    if (isObject(value) || (Array.isArray(value) && value.some(isObject))) {
      children.push(...jsonPlanToTree(value, key));
    } else {
      details.push(`${key}: ${formatScalar(value)}`);
    }
  }
  return [{ label, detail: details.join(' · '), children }];
}

/** SQLite's EXPLAIN QUERY PLAN rows: (id, parent, notused, detail). */
export function sqlitePlanToTree(
  rows: ReadonlyArray<{ id: number; parent: number; detail: string }>,
): ExplainNode[] {
  const nodes = new Map<number, ExplainNode>();
  const roots: ExplainNode[] = [];
  for (const row of rows) {
    const node: ExplainNode = { label: row.detail, detail: '', children: [] };
    nodes.set(row.id, node);
    const parent = nodes.get(row.parent);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}
