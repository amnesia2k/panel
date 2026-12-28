import type { TableInfo } from '../engines/database-engine';
import { RowsQueryError } from './rows-query';
import {
  buildWideColumnRows,
  decodePageState,
  encodePageState,
} from './wide-column-rows';

/** events: PRIMARY KEY ((tenant, day), at, id), plus a regular column. */
const info: TableInfo = {
  ref: { database: 'shop', schema: 'shop', table: 'events' },
  kind: 'table',
  columns: [
    { name: 'tenant', type: 'text', nullable: false, defaultValue: null },
    { name: 'day', type: 'date', nullable: false, defaultValue: null },
    { name: 'at', type: 'timestamp', nullable: false, defaultValue: null },
    { name: 'id', type: 'uuid', nullable: false, defaultValue: null },
    { name: 'body', type: 'text', nullable: true, defaultValue: null },
  ],
  primaryKey: ['tenant', 'day', 'at', 'id'],
  indexes: [],
  foreignKeys: [],
  ddl: '',
  wideColumn: { partitionKey: ['tenant', 'day'], clustering: ['at', 'id'] },
};

const build = (
  filters: Parameters<typeof buildWideColumnRows>[1]['filters'],
  sort?: string,
  dir: 'asc' | 'desc' = 'asc',
) => buildWideColumnRows(info, { filters, sort, dir });

describe('wide-column Browse rules', () => {
  it('reads the table page by page when nothing is filtered', () => {
    expect(build([]).cql).toBe('SELECT * FROM "shop"."events"');
  });

  it('reads one partition when the whole partition key is given', () => {
    const built = build([
      { column: 'tenant', op: 'eq', filterText: 'acme' },
      { column: 'day', op: 'eq', filterText: '2026-12-01' },
    ]);
    expect(built.cql).toBe('SELECT * FROM "shop"."events" WHERE "tenant" = ? AND "day" = ?');
    expect(built.params).toEqual([
      { column: 'tenant', type: 'text', text: 'acme' },
      { column: 'day', type: 'date', text: '2026-12-01' },
    ]);
  });

  it('needs every partition key column, with equals', () => {
    expect(() => build([{ column: 'tenant', op: 'eq', filterText: 'acme' }])).toThrow(/partition key/);
    expect(() =>
      build([
        { column: 'tenant', op: 'eq', filterText: 'acme' },
        { column: 'day', op: 'gt', filterText: '2026-12-01' },
      ]),
    ).toThrow(RowsQueryError);
  });

  it('never filters on a column outside the primary key (that would scan every node)', () => {
    expect(() =>
      build([
        { column: 'tenant', op: 'eq', filterText: 'acme' },
        { column: 'day', op: 'eq', filterText: '2026-12-01' },
        { column: 'body', op: 'eq', filterText: 'x' },
      ]),
    ).toThrow(/scan the whole table/);
  });

  it('narrows clustering columns left to right, with a range on the last one only', () => {
    const key = [
      { column: 'tenant', op: 'eq' as const, filterText: 'acme' },
      { column: 'day', op: 'eq' as const, filterText: '2026-12-01' },
    ];
    expect(
      build([
        ...key,
        { column: 'at', op: 'ge', filterText: '2026-12-01T10:00:00Z' },
        { column: 'at', op: 'lt', filterText: '2026-12-01T11:00:00Z' },
      ]).cql,
    ).toContain('"at" >= ? AND "at" < ?');
    expect(() => build([...key, { column: 'id', op: 'eq', filterText: 'x' }])).toThrow(/left to right/);
    expect(() =>
      build([
        ...key,
        { column: 'at', op: 'gt', filterText: '2026-12-01T10:00:00Z' },
        { column: 'id', op: 'eq', filterText: 'x' },
      ]),
    ).toThrow(/range/);
    expect(() => build([...key, { column: 'at', op: 'contains', filterText: 'x' }])).toThrow(/Query tab/);
  });

  it('sorts by the first clustering column inside one partition only', () => {
    const key = [
      { column: 'tenant', op: 'eq' as const, filterText: 'acme' },
      { column: 'day', op: 'eq' as const, filterText: '2026-12-01' },
    ];
    expect(build(key, 'at', 'desc').cql).toMatch(/ORDER BY "at" DESC$/);
    expect(() => build([], 'at')).toThrow(/inside one partition/);
    expect(() => build(key, 'body')).toThrow(RowsQueryError);
  });

  it('carries the driver paging state as an opaque cursor', () => {
    const cursor = encodePageState('00ab');
    expect(cursor).not.toBeNull();
    expect(decodePageState(cursor ?? undefined)).toBe('00ab');
    expect(encodePageState(null)).toBeNull();
    expect(() => decodePageState('not-a-cursor')).toThrow(RowsQueryError);
  });
});
