import type { TableInfo } from '../engines/database-engine';
import { ChangeRefusedError } from '../engines/data-change';
import { mysqlDialect } from '../engines/mysql.engine';
import { pgDialect } from '../engines/postgresql.engine';
import { sqliteDialect } from '../engines/sqlite.engine';
import {
  buildRowChange,
  displayLiteral,
  MAX_ROWS_PER_DELETE,
} from './row-change';

function table(over: Partial<TableInfo> = {}): TableInfo {
  return {
    ref: { database: 'shop', schema: 'public', table: 'orders' },
    kind: 'table',
    columns: [
      { name: 'id', type: 'int', nullable: false, defaultValue: null },
      { name: 'region', type: 'text', nullable: false, defaultValue: null },
      { name: 'note', type: 'text', nullable: true, defaultValue: null },
      { name: 'paid', type: 'bool', nullable: true, defaultValue: null },
    ],
    primaryKey: ['id', 'region'],
    indexes: [],
    foreignKeys: [],
    ddl: '',
    ...over,
  };
}
const target = { database: 'shop', schema: 'public', table: 'orders' };

describe('buildRowChange', () => {
  it('updates one row by its whole key, values bound (PostgreSQL)', () => {
    const built = buildRowChange(pgDialect, 'postgresql', table(), {
      kind: 'row.update',
      target,
      key: { region: 'eu', id: 7 },
      set: { note: "it's <b>late</b>", paid: true },
    });
    expect(built.sql).toBe(
      'UPDATE "public"."orders" SET "note" = $1, "paid" = $2 WHERE "id" = $3 AND "region" = $4',
    );
    expect(built.params).toEqual(["it's <b>late</b>", true, 7, 'eu']);
    expect(built.display).toBe(
      `UPDATE "public"."orders" SET "note" = 'it''s <b>late</b>', "paid" = TRUE WHERE "id" = 7 AND "region" = 'eu'`,
    );
    expect(built.expected).toBe(1);
  });

  it('writes MySQL placeholders and doubles backslashes in the preview', () => {
    const built = buildRowChange(
      mysqlDialect,
      'mariadb',
      table({ ref: { database: 'shop', schema: 'shop', table: 'orders' } }),
      {
        kind: 'row.update',
        target,
        key: { id: 1, region: 'x' },
        set: { note: 'C:\\temp' },
      },
    );
    expect(built.sql).toBe(
      'UPDATE `shop`.`orders` SET `note` = ? WHERE `id` = ? AND `region` = ?',
    );
    expect(built.display).toContain("'C:\\\\temp'");
  });

  it('binds SQLite booleans as 1 and 0', () => {
    const built = buildRowChange(sqliteDialect, 'sqlite', table(), {
      kind: 'row.insert',
      target,
      set: { id: 1, region: 'eu', paid: false },
    });
    expect(built.params).toEqual([1, 'eu', 0]);
    expect(built.display).toContain('FALSE');
  });

  it('inserts defaults when no value is given', () => {
    expect(
      buildRowChange(pgDialect, 'postgresql', table(), {
        kind: 'row.insert',
        target,
        set: {},
      }).sql,
    ).toBe('INSERT INTO "public"."orders" DEFAULT VALUES');
    expect(
      buildRowChange(mysqlDialect, 'mysql', table(), {
        kind: 'row.insert',
        target,
        set: {},
      }).sql,
    ).toMatch(/\(\) VALUES \(\)$/);
  });

  it('deletes rows by key, once each, expecting exactly that many', () => {
    const built = buildRowChange(pgDialect, 'postgresql', table(), {
      kind: 'row.delete',
      target,
      keys: [
        { id: 1, region: 'eu' },
        { id: 2, region: 'us' },
        { id: 1, region: 'eu' },
      ],
    });
    expect(built.sql).toBe(
      'DELETE FROM "public"."orders" WHERE ("id" = $1 AND "region" = $2) OR ("id" = $3 AND "region" = $4)',
    );
    expect(built.expected).toBe(2);
  });

  it('refuses what it cannot pick out safely', () => {
    const refuse = (fn: () => unknown, message: RegExp) => {
      expect(fn).toThrow(ChangeRefusedError);
      expect(fn).toThrow(message);
    };
    refuse(
      () =>
        buildRowChange(pgDialect, 'postgresql', table({ primaryKey: [] }), {
          kind: 'row.update',
          target,
          key: {},
          set: { note: 'x' },
        }),
      /no primary key/,
    );
    refuse(
      () =>
        buildRowChange(pgDialect, 'postgresql', table(), {
          kind: 'row.update',
          target,
          key: { id: 1 },
          set: { note: 'x' },
        }),
      /whole primary key/,
    );
    refuse(
      () =>
        buildRowChange(pgDialect, 'postgresql', table(), {
          kind: 'row.update',
          target,
          key: { id: 1, region: null },
          set: { note: 'x' },
        }),
      /empty/,
    );
    refuse(
      () =>
        buildRowChange(pgDialect, 'postgresql', table(), {
          kind: 'row.update',
          target,
          key: { id: 1, region: 'eu' },
          set: { nope: 'x' },
        }),
      /no column "nope"/,
    );
    refuse(
      () =>
        buildRowChange(pgDialect, 'postgresql', table({ kind: 'view' }), {
          kind: 'row.insert',
          target,
          set: {},
        }),
      /view/,
    );
    refuse(
      () =>
        buildRowChange(pgDialect, 'postgresql', table(), {
          kind: 'row.delete',
          target,
          keys: Array.from({ length: MAX_ROWS_PER_DELETE + 1 }, (_, id) => ({
            id,
            region: 'eu',
          })),
        }),
      /at most/,
    );
  });

  it('writes literals for reading only', () => {
    expect(displayLiteral(null, 'postgresql')).toBe('NULL');
    expect(displayLiteral(2.5, 'postgresql')).toBe('2.5');
    expect(displayLiteral("a'b\\c", 'postgresql')).toBe("'a''b\\c'");
    expect(displayLiteral("a'b\\c", 'mysql')).toBe("'a''b\\\\c'");
  });
});
