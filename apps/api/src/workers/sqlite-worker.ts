/**
 * Runs one SQLite statement for the helper's databases.sqliteQuery.
 *
 * The helper starts this file with the panel's own Node, as the database
 * file's owner (never root, never the panel account), because SQLite files
 * belong to app accounts the API can't read. It reads one JSON request on
 * stdin and writes one JSON answer on stdout. A failing statement is an
 * answer ({ ok: false }), not a crash, so the helper can show SQLite's own
 * message. The helper enforces the time limit by stopping the process.
 *
 * Not part of the Nest app: it imports nothing from it, so starting it
 * costs only Node and node:sqlite.
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

interface WorkerRequest {
  path: string;
  sql: string;
  params?: (string | number | null)[];
  readOnly: boolean;
  maxRows: number;
  busyTimeoutMs: number;
}

type Cell = string | number | boolean | null;

type WorkerAnswer =
  | {
      ok: true;
      columns: string[];
      rows: Cell[][];
      rowsChanged: number;
      truncated: boolean;
    }
  | { ok: false; error: string };

/** Blobs travel as base64 with a prefix the API recognises; big integers
 * that don't fit a JavaScript number travel as their exact digits. */
function toCell(value: unknown): Cell {
  if (value instanceof Uint8Array)
    return `base64:${Buffer.from(value).toString('base64')}`;
  if (typeof value === 'bigint') {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) &&
      value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  if (value === null || value === undefined) return null;
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  )
    return value;
  // node:sqlite returns nothing else; never send an object through.
  return null;
}

function run(req: WorkerRequest): WorkerAnswer {
  const db = new DatabaseSync(req.path, { readOnly: req.readOnly });
  try {
    // Wait for an app's write lock instead of failing at once, but not
    // long enough to hold the app up behind us.
    db.exec(
      `PRAGMA busy_timeout = ${Math.max(0, Math.floor(req.busyTimeoutMs))}`,
    );
    const stmt = db.prepare(req.sql);
    // Exact integers: row ids and counters past 2^53 must not round.
    stmt.setReadBigInts(true);
    const params = (req.params ?? []) as SQLInputValue[];
    const columns = stmt.columns().map((c) => c.name);
    if (columns.length === 0) {
      const result = stmt.run(...params);
      return {
        ok: true,
        columns: [],
        rows: [],
        rowsChanged: Number(result.changes),
        truncated: false,
      };
    }
    // Arrays, not objects: two columns may share a name (a join).
    stmt.setReturnArrays(true);
    const rows: Cell[][] = [];
    let truncated = false;
    for (const row of stmt.iterate(...params)) {
      if (rows.length === req.maxRows) {
        truncated = true;
        break;
      }
      rows.push((row as unknown as unknown[]).map(toCell));
    }
    return { ok: true, columns, rows, rowsChanged: 0, truncated };
  } finally {
    db.close();
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  let answer: WorkerAnswer;
  try {
    answer = run(JSON.parse(await readStdin()) as WorkerRequest);
  } catch (err) {
    answer = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  process.stdout.write(JSON.stringify(answer));
}

void main();
