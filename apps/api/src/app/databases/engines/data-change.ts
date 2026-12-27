/**
 * The changes the Databases page can make without free-text statements
 * (Phase 7.3). Structured, so the API (or the adapter) builds the
 * statement itself, with every value bound or quoted by the driver, and
 * can say exactly what will run.
 */
export type CellValue = string | number | boolean | null;

export interface RowTarget {
  database: string;
  /** The schema (PostgreSQL); the database again for MySQL; "main" for SQLite. */
  schema: string;
  table: string;
}

export type RowValues = Record<string, CellValue>;

/** Rows of a SQL table, keyed by the whole primary key: built by domain/row-change.ts. */
export type DataChange =
  | {
      kind: 'row.update';
      target: RowTarget;
      /** The row's primary key, every column of it. */
      key: RowValues;
      set: RowValues;
    }
  | { kind: 'row.insert'; target: RowTarget; set: RowValues }
  | { kind: 'row.delete'; target: RowTarget; keys: RowValues[] };

/**
 * Documents of a MongoDB collection, by _id. Documents and ids travel as
 * Extended JSON text, parsed (and so checked) by the adapter, which has
 * the driver's EJSON.
 */
export type DocumentChange =
  | {
      kind: 'document.replace';
      database: string;
      collection: string;
      /** The _id as canonical Extended JSON (DocItem.id). */
      id: string;
      document: string;
    }
  | {
      kind: 'document.insert';
      database: string;
      collection: string;
      document: string;
    }
  | {
      kind: 'document.delete';
      database: string;
      collection: string;
      ids: string[];
    };

/**
 * What a key's expiry becomes: kept as it is, removed, or set to this
 * many seconds from now.
 */
export type KeyTtl = 'keep' | 'none' | number;

/**
 * Keys of a key-value store (Redis, Valkey; Memcached sets and deletes
 * only). Keys are their bytes in base64 (KvKey.ref), so a key that isn't
 * UTF-8 can still be changed; values, fields and members are text.
 */
export type KeyChange = { database: number } & (
  | { kind: 'key.set'; ref: string; value: string; ttl: KeyTtl }
  | { kind: 'key.expire'; ref: string; ttl: 'none' | number }
  | { kind: 'key.rename'; ref: string; newRef: string }
  | { kind: 'key.delete'; refs: string[] }
  | { kind: 'key.hashSet'; ref: string; field: string; value: string }
  | { kind: 'key.hashDelete'; ref: string; fields: string[] }
  | { kind: 'key.listPush'; ref: string; value: string; end: 'head' | 'tail' }
  | { kind: 'key.listSet'; ref: string; index: number; value: string }
  | { kind: 'key.setAdd'; ref: string; members: string[] }
  | { kind: 'key.setRemove'; ref: string; members: string[] }
  | { kind: 'key.zsetAdd'; ref: string; member: string; score: number }
  | { kind: 'key.zsetRemove'; ref: string; members: string[] }
);

export interface ChangePreview {
  /** Exactly what will run, with the values written in for reading. */
  statement: string;
  /** Needs the database's name typed to confirm. */
  destructive: boolean;
  reason?: string;
}

export interface ChangeResult {
  /** Rows, documents or keys the change touched. */
  rowsChanged: number;
}

/** A preview with what goes into the audit log: its shape, never a value. */
export interface BuiltPreview extends ChangePreview {
  audited: string;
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

/** The change can't be built: no primary key, a view, an unknown column, a key that exists. */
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
