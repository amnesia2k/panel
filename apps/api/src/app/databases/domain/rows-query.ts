import type { SqlDialect, TableInfo } from '../engines/database-engine';

export const FILTER_OPS = [
  'eq',
  'ne',
  'lt',
  'le',
  'gt',
  'ge',
  'contains',
  'null',
  'notnull',
] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export interface RowFilter {
  column: string;
  op: FilterOp;
  /** The value to compare with; unused for null/notnull. */
  filterText?: string;
}

export interface RowsRequest {
  sort?: string;
  dir: 'asc' | 'desc';
  filters: RowFilter[];
  /** Opaque, from the previous page's nextCursor. */
  cursor?: string;
  limit: number;
}

export type RowsPaging =
  | { kind: 'keyset'; column: string; columnIndex: number }
  | { kind: 'offset'; offset: number };

export interface BuiltRowsQuery {
  sql: string;
  params: Array<string | number | null>;
  /** How the next cursor is made from the last row of this page. */
  paging: RowsPaging;
}

type Cursor = { k: string | number } | { o: number };

export class RowsQueryError extends Error {
  override readonly name = 'RowsQueryError';
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeCursor(text: string | undefined): Cursor | undefined {
  if (!text) return undefined;
  try {
    const value = JSON.parse(
      Buffer.from(text, 'base64url').toString(),
    ) as unknown;
    if (typeof value === 'object' && value !== null) {
      const record = value as Record<string, unknown>;
      if (
        typeof record.o === 'number' &&
        Number.isInteger(record.o) &&
        record.o >= 0
      )
        return { o: record.o };
      if (typeof record.k === 'string' || typeof record.k === 'number')
        return { k: record.k };
    }
  } catch {
    // Reported below.
  }
  throw new RowsQueryError(
    'That page link is broken. Go back to the first page.',
  );
}

const COMPARISONS: Partial<Record<FilterOp, string>> = {
  eq: '=',
  ne: '<>',
  lt: '<',
  le: '<=',
  gt: '>',
  ge: '>=',
};

/** A LIKE pattern that matches the text literally anywhere. */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * A page of rows, built by the API so the browser never sends SQL for
 * browsing. Column names come from the table's own column list (anything
 * else is refused) and every value is a parameter.
 *
 * Keyset paging (WHERE pk > last) when the table has a one-column primary
 * key and the page is sorted by it: page 1,000 costs the same as page 1.
 * Otherwise LIMIT/OFFSET.
 */
export function buildRowsQuery(
  dialect: SqlDialect,
  table: TableInfo,
  request: RowsRequest,
): BuiltRowsQuery {
  const columns = table.columns.map((column) => column.name);
  const known = (name: string) => {
    if (!columns.includes(name))
      throw new RowsQueryError(`${table.ref.table} has no column ${name}.`);
    return dialect.quoteIdent(name);
  };
  const params: Array<string | number | null> = [];
  const where: string[] = [];
  const param = (value: string | number | null) => {
    params.push(value);
    return dialect.placeholder(params.length);
  };

  for (const filter of request.filters) {
    const column = known(filter.column);
    if (filter.op === 'null') where.push(`${column} IS NULL`);
    else if (filter.op === 'notnull') where.push(`${column} IS NOT NULL`);
    else if (filter.op === 'contains')
      where.push(
        dialect.textMatch(
          column,
          param(containsPattern(filter.filterText ?? '')),
        ),
      );
    else
      where.push(
        `${column} ${COMPARISONS[filter.op]} ${param(filter.filterText ?? '')}`,
      );
  }

  const pk = table.primaryKey.length === 1 ? table.primaryKey[0] : undefined;
  const sort = request.sort ?? pk;
  if (sort !== undefined) known(sort);
  const cursor = decodeCursor(request.cursor);
  const keyset =
    pk !== undefined && sort === pk && (cursor === undefined || 'k' in cursor);

  if (keyset && pk !== undefined && cursor && 'k' in cursor) {
    where.push(
      `${dialect.quoteIdent(pk)} ${request.dir === 'asc' ? '>' : '<'} ${param(cursor.k)}`,
    );
  }

  const parts = [`SELECT * FROM ${dialect.qualify(table.ref)}`];
  if (where.length > 0) parts.push(`WHERE ${where.join(' AND ')}`);
  if (sort !== undefined) {
    parts.push(
      `ORDER BY ${dialect.quoteIdent(sort)} ${request.dir === 'asc' ? 'ASC' : 'DESC'}`,
    );
  }
  // One extra row says whether there is a next page.
  const limit = Math.floor(request.limit) + 1;
  const offset = !keyset && cursor && 'o' in cursor ? cursor.o : 0;
  if (dialect.page) {
    parts.push(dialect.page(limit, offset, sort !== undefined));
  } else {
    parts.push(`LIMIT ${limit}`);
    if (offset > 0) parts.push(`OFFSET ${offset}`);
  }

  return {
    sql: parts.join(' '),
    params,
    paging:
      keyset && pk !== undefined
        ? { kind: 'keyset', column: pk, columnIndex: columns.indexOf(pk) }
        : { kind: 'offset', offset },
  };
}

/** The cursor for the page after this one, or null on the last page. */
export function nextCursor(
  paging: RowsPaging,
  lastRow: ReadonlyArray<unknown> | undefined,
  pageSize: number,
  hasMore: boolean,
): string | null {
  if (!hasMore || !lastRow) return null;
  if (paging.kind === 'offset')
    return encodeCursor({ o: paging.offset + pageSize });
  const key = lastRow[paging.columnIndex];
  if (typeof key === 'number' || typeof key === 'string')
    return encodeCursor({ k: key });
  // A key a cursor can't carry (null): there is no next page by key.
  return null;
}
