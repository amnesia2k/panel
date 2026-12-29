import type { ExplainNode, TableKind } from '../engines/database-engine';
import { DatabaseError, type DatabaseErrorKind } from './database-error';

/**
 * ClickHouse's HTTP interface, the parts that are pure: reading its
 * errors, its EXPLAIN text and its summary header.
 */

/** ClickHouse error codes (src/Common/ErrorCodes.cpp) that mean something to the page. */
const CODES: Record<number, DatabaseErrorKind> = {
  192: 'wrong_password', // UNKNOWN_USER
  193: 'wrong_password', // WRONG_PASSWORD
  194: 'wrong_password', // REQUIRED_PASSWORD
  516: 'wrong_password', // AUTHENTICATION_FAILED
  81: 'database_missing', // UNKNOWN_DATABASE
  159: 'timeout', // TIMEOUT_EXCEEDED (max_execution_time)
  394: 'cancelled', // QUERY_WAS_CANCELLED (KILL QUERY)
  164: 'read_only', // READONLY
};

/** "Cannot modify 'x' setting in readonly mode": the login's profile is read-only already. */
export const SETTINGS_LOCKED_CODE = 164;

export interface ClickhouseFailure {
  code: number | null;
  /** The engine's sentence, without the "Code: n. DB::Exception:" prefix or the version. */
  message: string;
}

/** Reads "Code: 60. DB::Exception: Table x doesn't exist. (UNKNOWN_TABLE) (version 25.8.1)". */
export function parseClickhouseFailure(
  body: string,
  codeHeader: string | undefined,
): ClickhouseFailure {
  const text = body.trim();
  const match = /Code:\s*(\d+)\.\s*(?:DB::Exception:\s*)?([\s\S]*)/.exec(text);
  const fromHeader =
    codeHeader !== undefined && /^\d+$/.test(codeHeader.trim())
      ? Number(codeHeader.trim())
      : null;
  const code = fromHeader ?? (match?.[1] ? Number(match[1]) : null);
  const message = (match?.[2] ?? text)
    // With a JSON row format the error arrives as a row, ["Code: …"]: drop
    // the row's closing quote and bracket so the version can be stripped.
    .replace(/"\]\s*$/, '')
    // "(version 25.8.33.6 (official build))": one level of nested brackets.
    .replace(/\s*\(version [^()]*(?:\([^()]*\)[^()]*)?\)\s*$/, '')
    .trim();
  return { code, message };
}

/** True when a failure is the server refusing our per-request settings. */
export function isSettingsLocked(failure: ClickhouseFailure): boolean {
  return (
    failure.code === SETTINGS_LOCKED_CODE &&
    /Cannot modify .* setting in readonly mode/i.test(failure.message)
  );
}

/** A ClickHouse failure as the error the page shows. */
export function clickhouseError(failure: ClickhouseFailure): DatabaseError {
  const kind = failure.code === null ? undefined : CODES[failure.code];
  if (kind === 'wrong_password') {
    return new DatabaseError(
      'wrong_password',
      'The database refused the login: wrong user name or password.',
    );
  }
  if (kind === 'read_only') {
    return new DatabaseError(
      'read_only',
      'This connection is read-only, so ClickHouse refused the change.',
    );
  }
  if (kind) return new DatabaseError(kind, failure.message);
  return new DatabaseError(
    'query_failed',
    failure.message || 'The database refused the query.',
  );
}

/** written_rows from X-ClickHouse-Summary, for INSERTs; null when it says nothing. */
export function writtenRows(summary: string | undefined): number | null {
  if (!summary) return null;
  try {
    const parsed = JSON.parse(summary) as Record<string, unknown>;
    const value = Number(parsed.written_rows);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Engines that read another system rather than store data themselves. */
const FOREIGN_ENGINES = new Set([
  'MySQL',
  'PostgreSQL',
  'MongoDB',
  'URL',
  'S3',
  'HDFS',
  'Kafka',
  'RabbitMQ',
  'NATS',
  'ODBC',
  'JDBC',
  'Redis',
  'AzureBlobStorage',
  'Distributed',
]);

/** A system.tables engine name as the kind the relational screens know. */
export function clickhouseTableKind(engine: string): TableKind {
  if (engine === 'MaterializedView') return 'materialized-view';
  if (engine === 'View' || engine === 'LiveView' || engine === 'WindowView')
    return 'view';
  if (FOREIGN_ENGINES.has(engine)) return 'foreign-table';
  return 'table';
}

/** ClickHouse indents EXPLAIN PLAN's steps by two spaces per level. */
const EXPLAIN_INDENT = 2;

/** EXPLAIN's lines (one row each) as a tree, nested by their indentation. */
export function clickhouseExplainTree(lines: readonly string[]): ExplainNode[] {
  const roots: ExplainNode[] = [];
  const stack: Array<{ depth: number; node: ExplainNode }> = [];
  for (const raw of lines) {
    if (raw.trim() === '') continue;
    const depth = Math.floor(
      (raw.length - raw.trimStart().length) / EXPLAIN_INDENT,
    );
    const text = raw.trim();
    // "Expression ((Projection + Before ORDER BY))": the step, then its detail.
    const open = text.indexOf(' (');
    const node: ExplainNode = {
      label: open === -1 ? text : text.slice(0, open),
      detail: open === -1 ? '' : text.slice(open + 1).replace(/^\(|\)$/g, ''),
      children: [],
    };
    while (stack.length > 0 && (stack.at(-1)?.depth ?? 0) >= depth) stack.pop();
    const parent = stack.at(-1);
    if (parent) parent.node.children.push(node);
    else roots.push(node);
    stack.push({ depth, node });
  }
  return roots;
}

/** A backtick-quoted ClickHouse identifier. */
export function clickhouseIdent(name: string): string {
  return `\`${name.replace(/\\/g, '\\\\').replace(/`/g, '\\`')}\``;
}

/** The statement's first word, for the result's "command". */
export function firstKeyword(sql: string): string {
  const stripped = sql
    .replace(/^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)*/g, '')
    .trimStart();
  return (/^[A-Za-z]+/.exec(stripped)?.[0] ?? '').toUpperCase();
}
