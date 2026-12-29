import type { TableInfo } from '../engines/database-engine';
import { RowsQueryError, type RowFilter } from './rows-query';

/**
 * Browse rules for wide-column tables (Cassandra, ScyllaDB). Rows live in
 * partitions spread over the cluster, found by the partition key; inside
 * one, clustering columns sort them. A filter on anything else makes the
 * database read every partition on every node (ALLOW FILTERING), which on
 * a production cluster is how one click becomes an outage. So Browse:
 *
 * - filters only on key columns, and only once the whole partition key is
 *   given with = (Cassandra's own rule for a partition read);
 * - narrows clustering columns left to right: = on each, and a range
 *   (<, <=, >, >=) only on the last one named;
 * - sorts only by the first clustering column, inside one partition;
 * - never builds ALLOW FILTERING (the Query tab can, for someone who knows).
 */

export interface WideColumnParam {
  column: string;
  /** The CQL type from the table's columns, for turning the text into a value. */
  type: string;
  text: string;
}

export interface BuiltWideColumnRows {
  cql: string;
  params: WideColumnParam[];
}

const RANGE_OPS = { lt: '<', le: '<=', gt: '>', ge: '>=' } as const;

export function quoteCql(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function buildWideColumnRows(
  info: TableInfo,
  request: { filters: RowFilter[]; sort?: string; dir: 'asc' | 'desc' },
): BuiltWideColumnRows {
  const wide = info.wideColumn;
  if (!wide) throw new RowsQueryError(`${info.ref.table} has no partition key.`);
  const { partitionKey, clustering } = wide;
  const typeOf = (column: string) =>
    info.columns.find((c) => c.name === column)?.type ?? 'text';
  const keyList = partitionKey.join(', ');

  const params: WideColumnParam[] = [];
  const where: string[] = [];
  const add = (column: string, op: string, text: string) => {
    params.push({ column, type: typeOf(column), text });
    where.push(`${quoteCql(column)} ${op} ?`);
  };

  const filters = request.filters;
  for (const filter of filters) {
    if (!info.columns.some((c) => c.name === filter.column))
      throw new RowsQueryError(`${info.ref.table} has no column ${filter.column}.`);
    if (!partitionKey.includes(filter.column) && !clustering.includes(filter.column)) {
      throw new RowsQueryError(
        `${filter.column} isn't part of the primary key, so filtering on it would scan the whole table on every node. Filter on the partition key (${keyList}), or use the Query tab.`,
      );
    }
  }

  if (filters.length > 0) {
    for (const column of partitionKey) {
      const eq = filters.filter((f) => f.column === column && f.op === 'eq');
      if (eq.length !== 1 || filters.some((f) => f.column === column && f.op !== 'eq')) {
        throw new RowsQueryError(
          `Give every partition key column (${keyList}) with "equals" first: that is how ${info.ref.table} finds a partition.`,
        );
      }
      add(column, '=', eq[0]?.filterText ?? '');
    }
    let rangeSeen = false;
    for (const column of clustering) {
      const mine = filters.filter((f) => f.column === column);
      if (mine.length === 0) {
        // Later clustering columns may only be narrowed after this one.
        const later = clustering.slice(clustering.indexOf(column) + 1);
        if (filters.some((f) => later.includes(f.column))) {
          throw new RowsQueryError(
            `Clustering columns narrow left to right (${clustering.join(', ')}): give ${column} before the ones after it.`,
          );
        }
        break;
      }
      if (rangeSeen) {
        throw new RowsQueryError(
          `Only the last clustering column named may use a range; ${column} comes after one.`,
        );
      }
      for (const filter of mine) {
        if (filter.op === 'eq') add(column, '=', filter.filterText ?? '');
        else if (filter.op in RANGE_OPS) {
          rangeSeen = true;
          add(column, RANGE_OPS[filter.op as keyof typeof RANGE_OPS], filter.filterText ?? '');
        } else {
          throw new RowsQueryError(
            `${column} can be compared with =, <, <=, > or >= here; other filters need the Query tab.`,
          );
        }
      }
      if (mine.some((f) => f.op === 'eq') && mine.length > 1)
        throw new RowsQueryError(`${column} is given twice.`);
    }
  }

  let order = '';
  if (request.sort !== undefined) {
    const first = clustering[0];
    if (request.sort !== first || filters.length === 0) {
      throw new RowsQueryError(
        first
          ? `Rows can only be sorted by ${first} (the first clustering column), inside one partition: filter on ${keyList} first.`
          : `${info.ref.table} keeps one row per partition, so its rows can't be sorted.`,
      );
    }
    order = ` ORDER BY ${quoteCql(first)} ${request.dir === 'desc' ? 'DESC' : 'ASC'}`;
  }

  const table = `${quoteCql(info.ref.database)}.${quoteCql(info.ref.table)}`;
  return {
    cql: `SELECT * FROM ${table}${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''}${order}`,
    params,
  };
}

/** The driver's paging state (hex) as Browse's opaque cursor, and back. */
export function encodePageState(state: string | null | undefined): string | null {
  return state ? Buffer.from(JSON.stringify({ s: state })).toString('base64url') : null;
}

export function decodePageState(cursor: string | undefined): string | undefined {
  if (!cursor) return undefined;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { s?: unknown };
    if (typeof value.s === 'string' && /^[0-9a-f]+$/i.test(value.s)) return value.s;
  } catch {
    // Reported below.
  }
  throw new RowsQueryError('That page link is broken. Go back to the first page.');
}
