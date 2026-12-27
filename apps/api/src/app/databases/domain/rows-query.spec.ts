import type { SqlDialect, TableInfo } from '../engines/database-engine';
import {
  buildRowsQuery,
  containsPattern,
  encodeCursor,
  nextCursor,
  RowsQueryError,
} from './rows-query';

const pg: SqlDialect = {
  quoteIdent: (name) => `"${name.replace(/"/g, '""')}"`,
  placeholder: (i) => `$${i}`,
  textMatch: (column, p) => `CAST(${column} AS text) ILIKE ${p}`,
  qualify: (ref) => `"${ref.schema}"."${ref.table}"`,
};

function table(primaryKey: string[]): TableInfo {
  return {
    ref: { database: 'shop', schema: 'public', table: 'orders' },
    kind: 'table',
    columns: ['id', 'total', 'note'].map((name) => ({
      name,
      type: 'text',
      nullable: true,
      defaultValue: null,
    })),
    primaryKey,
    indexes: [],
    foreignKeys: [],
    ddl: '',
  };
}

describe('buildRowsQuery', () => {
  it('pages by primary key when sorted by it', () => {
    const first = buildRowsQuery(pg, table(['id']), {
      dir: 'asc',
      filters: [],
      limit: 500,
    });
    expect(first.sql).toBe(
      'SELECT * FROM "public"."orders" ORDER BY "id" ASC LIMIT 501',
    );
    expect(first.paging).toEqual({
      kind: 'keyset',
      column: 'id',
      columnIndex: 0,
    });

    const second = buildRowsQuery(pg, table(['id']), {
      dir: 'desc',
      filters: [],
      limit: 500,
      cursor: encodeCursor({ k: 40 }),
    });
    expect(second.sql).toBe(
      'SELECT * FROM "public"."orders" WHERE "id" < $1 ORDER BY "id" DESC LIMIT 501',
    );
    expect(second.params).toEqual([40]);
  });

  it('falls back to offset paging for another sort or no key', () => {
    const built = buildRowsQuery(pg, table([]), {
      sort: 'total',
      dir: 'asc',
      filters: [],
      limit: 10,
      cursor: encodeCursor({ o: 20 }),
    });
    expect(built.sql).toBe(
      'SELECT * FROM "public"."orders" ORDER BY "total" ASC LIMIT 11 OFFSET 20',
    );
    expect(built.paging).toEqual({ kind: 'offset', offset: 20 });
  });

  it('turns filters into parameters', () => {
    const built = buildRowsQuery(pg, table(['id']), {
      dir: 'asc',
      limit: 5,
      filters: [
        { column: 'total', op: 'ge', filterText: '10' },
        { column: 'note', op: 'contains', filterText: '50%_off' },
        { column: 'note', op: 'null' },
      ],
    });
    expect(built.sql).toBe(
      'SELECT * FROM "public"."orders" WHERE "total" >= $1 AND CAST("note" AS text) ILIKE $2 AND "note" IS NULL ORDER BY "id" ASC LIMIT 6',
    );
    expect(built.params).toEqual(['10', '%50\\%\\_off%']);
  });

  it('refuses columns the table does not have', () => {
    expect(() =>
      buildRowsQuery(pg, table([]), {
        sort: 'id; DROP TABLE x',
        dir: 'asc',
        filters: [],
        limit: 5,
      }),
    ).toThrow(RowsQueryError);
    expect(() =>
      buildRowsQuery(pg, table([]), {
        dir: 'asc',
        filters: [{ column: 'nope', op: 'eq', filterText: '1' }],
        limit: 5,
      }),
    ).toThrow(RowsQueryError);
  });

  it('refuses a forged cursor', () => {
    expect(() =>
      buildRowsQuery(pg, table(['id']), {
        dir: 'asc',
        filters: [],
        limit: 5,
        cursor: 'garbage',
      }),
    ).toThrow(RowsQueryError);
  });
});

describe('nextCursor', () => {
  it('makes keyset and offset cursors, and none on the last page', () => {
    expect(
      nextCursor(
        { kind: 'keyset', column: 'id', columnIndex: 0 },
        [7, 'x'],
        5,
        true,
      ),
    ).toBe(encodeCursor({ k: 7 }));
    expect(nextCursor({ kind: 'offset', offset: 10 }, ['a'], 5, true)).toBe(
      encodeCursor({ o: 15 }),
    );
    expect(
      nextCursor({ kind: 'offset', offset: 10 }, ['a'], 5, false),
    ).toBeNull();
  });

  it('escapes LIKE wildcards', () => {
    expect(containsPattern('a_b%c\\')).toBe('%a\\_b\\%c\\\\%');
  });
});
