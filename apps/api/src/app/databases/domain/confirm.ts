import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import type { SavedConnection } from './connection';
import type { Classification, SqlFlavour } from './destructive';

/** The SQL flavour the destructive check reads a statement in. */
export function sqlFlavour(engine: SavedConnection['engine']): SqlFlavour {
  // ClickHouse quotes names with backticks and escapes with backslashes, as MySQL does.
  if (engine === 'mysql' || engine === 'mariadb' || engine === 'clickhouse')
    return 'mysql';
  if (engine === 'mssql' || engine === 'oracle') return engine;
  if (engine === 'cassandra') return 'cql';
  return engine === 'sqlite' ? 'sqlite' : 'postgresql';
}

/**
 * What to type to confirm a destructive statement: the database it runs
 * in (the SQLite file's name for SQLite; the connection's name for a
 * key-value store, whose databases are only numbers), so the
 * confirmation is about where, not a reflex "yes".
 */
export function confirmName(
  connection: Pick<
    SavedConnection,
    'engine' | 'sqlitePath' | 'database' | 'name'
  >,
  database: string | undefined,
): string {
  if (
    connection.engine === 'redis' ||
    connection.engine === 'valkey' ||
    connection.engine === 'memcached'
  ) {
    return connection.name;
  }
  if (connection.engine === 'sqlite') {
    return (
      connection.sqlitePath.split('/').filter(Boolean).pop() ?? connection.name
    );
  }
  return database || connection.database || connection.name;
}

/**
 * Throws DATABASE_CONFIRM_REQUIRED unless the right name was typed. The
 * page reads details.reason and details.confirmName from the error.
 */
export function requireConfirm(
  classification: Classification,
  typed: string | undefined,
  name: string,
): void {
  if (!classification.destructive) return;
  if (typed !== undefined && typed.trim() === name) return;
  throw new HttpException(
    {
      message:
        typed === undefined
          ? `This can't be undone: ${classification.reason ?? ''} Type ${name} to confirm.`
          : `That isn't the database's name. Type ${name} to confirm.`,
      code: ErrorCodes.DATABASE_CONFIRM_REQUIRED,
      details: { reason: classification.reason ?? '', confirmName: name },
    },
    HttpStatus.CONFLICT,
  );
}
