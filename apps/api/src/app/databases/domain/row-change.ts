import type { SqlDialect, TableInfo } from '../engines/database-engine';
import {
  ChangeRefusedError,
  type CellValue,
  type DataChange,
  type RowValues,
} from '../engines/data-change';

/** One delete may name this many rows: a page's worth. */
export const MAX_ROWS_PER_DELETE = 500;

export interface BuiltRowChange {
  /** With placeholders; the values travel as params. */
  sql: string;
  params: Array<string | number | boolean | null>;
  /** The most rows it may change; more means roll back. */
  expected: number;
  /** The same statement with the values written in, for the preview only. */
  display: string;
}

export type RowEngine = 'postgresql' | 'mysql' | 'mariadb' | 'sqlite';

const ROW_ENGINES: readonly string[] = [
  'postgresql',
  'mysql',
  'mariadb',
  'sqlite',
];

/** Engines whose rows the structured editor changes (the relational ones). */
export function isRowEngine(engine: string): engine is RowEngine {
  return ROW_ENGINES.includes(engine);
}

/**
 * A value written into a statement for reading. Never run: the statement
 * that runs binds the value as a parameter. MySQL also reads a backslash
 * as an escape, so it is doubled there.
 */
export function displayLiteral(value: CellValue, engine: RowEngine): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return String(value);
  let text = value.replace(/'/g, "''");
  if (engine === 'mysql' || engine === 'mariadb')
    text = text.replace(/\\/g, '\\\\');
  return `'${text}'`;
}

class Builder {
  readonly params: Array<string | number | boolean | null> = [];
  constructor(
    private readonly dialect: SqlDialect,
    private readonly engine: RowEngine,
  ) {}

  /** Adds a value; returns its placeholder and its display form. */
  value(value: CellValue): { sql: string; display: string } {
    // The SQLite worker binds strings, numbers and NULL only.
    const bound =
      this.engine === 'sqlite' && typeof value === 'boolean'
        ? value
          ? 1
          : 0
        : value;
    this.params.push(bound);
    return {
      sql: this.dialect.placeholder(this.params.length),
      display: displayLiteral(value, this.engine),
    };
  }

  ident(name: string): string {
    return this.dialect.quoteIdent(name);
  }
}

function columnsOf(info: TableInfo): Set<string> {
  return new Set(info.columns.map((column) => column.name));
}

function checkColumns(info: TableInfo, values: RowValues, what: string): void {
  const known = columnsOf(info);
  for (const name of Object.keys(values)) {
    if (!known.has(name))
      throw new ChangeRefusedError(
        `${info.ref.table} has no column "${name}" (${what}). Reload the table and try again.`,
      );
  }
}

function checkKey(info: TableInfo, key: RowValues): void {
  if (info.primaryKey.length === 0) {
    throw new ChangeRefusedError(
      `${info.ref.table} has no primary key, so a row can't be picked out safely. Change it from the Query tab with a WHERE that names the row.`,
    );
  }
  const names = Object.keys(key);
  const missing = info.primaryKey.filter(
    (column) => !Object.hasOwn(key, column),
  );
  if (missing.length > 0 || names.length !== info.primaryKey.length) {
    throw new ChangeRefusedError(
      `A row is picked by its whole primary key (${info.primaryKey.join(', ')}).`,
    );
  }
  for (const column of info.primaryKey) {
    if (key[column] === null)
      throw new ChangeRefusedError(
        `The primary key column ${column} is empty in this row, so it can't be picked out.`,
      );
  }
}

/** `"id" = $1 AND "region" = $2`, in the primary key's order. */
function keyCondition(
  info: TableInfo,
  key: RowValues,
  b: Builder,
): { sql: string; display: string } {
  const sql: string[] = [];
  const display: string[] = [];
  for (const column of info.primaryKey) {
    const value = b.value(key[column] ?? null);
    sql.push(`${b.ident(column)} = ${value.sql}`);
    display.push(`${b.ident(column)} = ${value.display}`);
  }
  return { sql: sql.join(' AND '), display: display.join(' AND ') };
}

function sameKey(info: TableInfo, a: RowValues, c: RowValues): boolean {
  return info.primaryKey.every((column) => a[column] === c[column]);
}

/**
 * Builds the statement for a row change on a relational table. Rows are
 * picked by their whole primary key, so an update or a single delete can
 * only ever mean one row; the engine still rolls back if it changes more.
 */
export function buildRowChange(
  dialect: SqlDialect,
  engine: RowEngine,
  info: TableInfo,
  change: DataChange,
): BuiltRowChange {
  if (info.kind !== 'table') {
    throw new ChangeRefusedError(
      `${info.ref.table} is a ${info.kind.replace('-', ' ')}. Change the table it reads from instead.`,
    );
  }
  const b = new Builder(dialect, engine);
  const table = dialect.qualify(info.ref);

  switch (change.kind) {
    case 'row.update': {
      checkKey(info, change.key);
      checkColumns(info, change.set, 'a new value');
      const columns = Object.keys(change.set);
      if (columns.length === 0)
        throw new ChangeRefusedError('Nothing to change.');
      const sets = columns.map((column) => {
        const value = b.value(change.set[column] ?? null);
        return {
          sql: `${b.ident(column)} = ${value.sql}`,
          display: `${b.ident(column)} = ${value.display}`,
        };
      });
      const where = keyCondition(info, change.key, b);
      return {
        sql: `UPDATE ${table} SET ${sets.map((s) => s.sql).join(', ')} WHERE ${where.sql}`,
        display: `UPDATE ${table} SET ${sets.map((s) => s.display).join(', ')} WHERE ${where.display}`,
        params: b.params,
        expected: 1,
      };
    }
    case 'row.insert': {
      checkColumns(info, change.set, 'a value');
      const columns = Object.keys(change.set);
      if (columns.length === 0) {
        // Every column takes its default.
        const sql =
          engine === 'mysql' || engine === 'mariadb'
            ? `INSERT INTO ${table} () VALUES ()`
            : `INSERT INTO ${table} DEFAULT VALUES`;
        return { sql, display: sql, params: [], expected: 1 };
      }
      const values = columns.map((column) =>
        b.value(change.set[column] ?? null),
      );
      const names = columns.map((column) => b.ident(column)).join(', ');
      return {
        sql: `INSERT INTO ${table} (${names}) VALUES (${values.map((v) => v.sql).join(', ')})`,
        display: `INSERT INTO ${table} (${names}) VALUES (${values.map((v) => v.display).join(', ')})`,
        params: b.params,
        expected: 1,
      };
    }
    case 'row.delete': {
      if (change.keys.length === 0)
        throw new ChangeRefusedError('Choose the rows to delete.');
      if (change.keys.length > MAX_ROWS_PER_DELETE) {
        throw new ChangeRefusedError(
          `Delete at most ${MAX_ROWS_PER_DELETE} rows at once, or use the Query tab.`,
        );
      }
      for (const key of change.keys) checkKey(info, key);
      const unique: RowValues[] = [];
      for (const key of change.keys)
        if (!unique.some((seen) => sameKey(info, seen, key))) unique.push(key);
      const parts = unique.map((key) => keyCondition(info, key, b));
      const wrap = (s: string) => (unique.length > 1 ? `(${s})` : s);
      return {
        sql: `DELETE FROM ${table} WHERE ${parts.map((p) => wrap(p.sql)).join(' OR ')}`,
        display: `DELETE FROM ${table} WHERE ${parts.map((p) => wrap(p.display)).join(' OR ')}`,
        params: b.params,
        expected: unique.length,
      };
    }
    default:
      throw new ChangeRefusedError(
        'That kind of change is for another kind of database.',
      );
  }
}
