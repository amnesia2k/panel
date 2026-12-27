/**
 * The changes the Databases page can make without free-text SQL
 * (Phase 7.3). Structured, so the API builds the statement itself, with
 * every value bound as a parameter, and can say exactly what will run.
 *
 * Only the row kinds are built in 7.3. The document and key kinds are
 * here so the MongoDB and Redis adapters (7.2) fill the same shape.
 */
export type CellValue = string | number | boolean | null;

export interface RowTarget {
  database: string;
  /** The schema (PostgreSQL); the database again for MySQL; "main" for SQLite. */
  schema: string;
  table: string;
}

export type RowValues = Record<string, CellValue>;

export type DataChange =
  | {
      kind: 'row.update';
      target: RowTarget;
      /** The row's primary key, every column of it. */
      key: RowValues;
      set: RowValues;
    }
  | { kind: 'row.insert'; target: RowTarget; set: RowValues }
  | { kind: 'row.delete'; target: RowTarget; keys: RowValues[] }
  // Reserved for the document model (MongoDB): built by its adapter.
  | {
      kind: 'document.replace' | 'document.insert' | 'document.delete';
      database: string;
      collection: string;
      id?: CellValue;
      document?: unknown;
    }
  // Reserved for the key-value model (Redis, Valkey): built by its adapter.
  | {
      kind: 'key.set' | 'key.delete' | 'key.rename' | 'key.expire';
      database: string;
      key: string;
      value?: unknown;
      newKey?: string;
      ttlSeconds?: number | null;
    };

export interface ChangePreview {
  /** Exactly what will run, with the values written in for reading. */
  statement: string;
  /** Needs the database's name typed to confirm. */
  destructive: boolean;
  reason?: string;
}

export interface ChangeResult {
  rowsChanged: number;
}

/**
 * The change would touch more rows than it named (a primary key that
 * isn't unique after all, a trigger), so it was rolled back.
 */
export class ChangeGuardError extends Error {
  constructor(
    readonly expected: number,
    readonly actual: number,
  ) {
    super(
      `This change would have touched ${actual} rows instead of ${expected}, so nothing was changed.`,
    );
  }
}

/** The change can't be built: no primary key, a view, an unknown column. */
export class ChangeRefusedError extends Error {}

/**
 * Called by an engine inside its transaction, before COMMIT: a change
 * the API built that touched more rows than it named is rolled back
 * (the engine's catch runs ROLLBACK).
 */
export function guardRows(
  request: { readOnly: boolean; maxRowsAffected?: number },
  result: { rowsAffected: number | null },
): void {
  if (request.readOnly || request.maxRowsAffected === undefined) return;
  const actual = result.rowsAffected ?? 0;
  if (actual > request.maxRowsAffected)
    throw new ChangeGuardError(request.maxRowsAffected, actual);
}
