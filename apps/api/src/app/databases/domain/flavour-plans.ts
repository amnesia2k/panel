import type { ExplainNode } from '../engines/database-engine';

/**
 * Query plans from engines without EXPLAIN's JSON format, turned into the
 * same tree the Query tab draws for PostgreSQL and MySQL.
 */

/** Characters that draw the plan's tree, not part of a label. */
const TREE_DRAWING = /^[\s│├└─┬|`-]+/;

interface Open {
  indent: number;
  node: ExplainNode;
}

/**
 * CockroachDB's plain EXPLAIN: one text row per line, a node per "•", its
 * details on the lines below it, nesting by how far the "•" is indented:
 *
 *   distribution: local
 *   • filter
 *   │ filter: a > 1
 *   └── • scan
 *         table: t@t_pkey
 *
 * Lines before the first node (distribution, vectorized) describe the
 * whole plan and wrap it.
 */
export function crdbPlanToTree(lines: readonly string[]): ExplainNode[] {
  const roots: ExplainNode[] = [];
  const header: string[] = [];
  const stack: Open[] = [];
  for (const line of lines) {
    const bullet = line.indexOf('•');
    if (bullet >= 0) {
      const node: ExplainNode = {
        label: line.slice(bullet + 1).trim(),
        detail: '',
        children: [],
      };
      while (stack.length > 0 && (stack.at(-1)?.indent ?? 0) >= bullet)
        stack.pop();
      const parent = stack.at(-1);
      if (parent) parent.node.children.push(node);
      else roots.push(node);
      stack.push({ indent: bullet, node });
      continue;
    }
    const text = line.replace(TREE_DRAWING, '').trim();
    if (text === '') continue;
    const current = stack.at(-1);
    if (current)
      current.node.detail = current.node.detail
        ? `${current.node.detail}; ${text}`
        : text;
    else header.push(text);
  }
  if (header.length === 0) return roots;
  return [{ label: 'Plan', detail: header.join('; '), children: roots }];
}

/** TiDB's row-format EXPLAIN columns, by name (the order has changed between versions). */
export interface TidbPlanRow {
  id: string;
  estRows: string;
  task: string;
  accessObject: string;
  operatorInfo: string;
}

/**
 * TiDB's EXPLAIN rows: the id column draws the tree ("└─TableReader_7",
 * "  └─TableFullScan_6"), two characters per level.
 */
export function tidbPlanToTree(rows: readonly TidbPlanRow[]): ExplainNode[] {
  const roots: ExplainNode[] = [];
  const stack: Open[] = [];
  for (const row of rows) {
    const indent = row.id.length - row.id.replace(TREE_DRAWING, '').length;
    const detail = [
      row.estRows ? `est. rows ${row.estRows}` : '',
      row.task,
      row.accessObject,
      row.operatorInfo,
    ]
      .filter((part) => part !== '')
      .join(', ');
    const node: ExplainNode = {
      label: row.id.replace(TREE_DRAWING, '').trim(),
      detail,
      children: [],
    };
    while (stack.length > 0 && (stack.at(-1)?.indent ?? 0) >= indent)
      stack.pop();
    const parent = stack.at(-1);
    if (parent) parent.node.children.push(node);
    else roots.push(node);
    stack.push({ indent, node });
  }
  return roots;
}
