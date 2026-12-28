import type { Classification } from './destructive';

/**
 * InfluxDB 2, the parts that are pure: Flux's annotated CSV, the checks a
 * read-only connection runs on Flux and InfluxQL, line protocol, and
 * strings written into a Flux query.
 */

export class InfluxQueryError extends Error {
  override readonly name = 'InfluxQueryError';
}

/** A Flux string literal: quotes, backslashes and ${ interpolation escaped. */
export function fluxString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$\{/g, '\\${')}"`;
}

// ─── Annotated CSV (the Flux query API's answer) ─────────────────────

/** Splits one CSV record (RFC 4180: "" is a quote inside a quoted field). */
export function csvFields(record: string): string[] {
  const fields: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < record.length; i += 1) {
    const c = record[i];
    if (quoted) {
      if (c === '"' && record[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      fields.push(field);
      field = '';
    } else field += c;
  }
  fields.push(field.replace(/\r$/, ''));
  return fields;
}

export type FluxCell = string | number | boolean | null;

/** A value typed by the table's #datatype annotation. */
function typed(value: string, type: string | undefined): FluxCell {
  if (value === '') return null;
  if (type === 'long' || type === 'unsignedLong' || type === 'double') {
    const n = Number(value);
    return Number.isFinite(n) ? n : value;
  }
  if (type === 'boolean') return value === 'true';
  return value;
}

/**
 * Reads Flux's annotated CSV a record at a time. Every table brings its
 * own annotations and header; the rows of all of them go into one grid,
 * columns in the order first seen (result and the annotation column
 * dropped), so the page shows one table and draws the series from it.
 */
export class FluxCsvReader {
  readonly columns: string[] = [];
  private readonly read: FluxCell[][] = [];
  hasMore = false;
  private types: string[] = [];
  private header: string[] | null = null;
  private pending = '';

  constructor(private readonly maxRows: number) {}

  /** One line of the answer; false once the row cap is passed (stop reading). */
  line(text: string): boolean {
    // A quoted value may hold a newline: keep the record open until its quotes balance.
    this.pending = this.pending === '' ? text : `${this.pending}\n${text}`;
    if ((this.pending.match(/"/g)?.length ?? 0) % 2 === 1) return true;
    const record = this.pending;
    this.pending = '';
    return this.record(record);
  }

  private record(record: string): boolean {
    if (record.trim() === '') {
      // A blank line ends a table; the next one brings its own annotations.
      this.header = null;
      this.types = [];
      return true;
    }
    const fields = csvFields(record);
    const first = fields[0] ?? '';
    if (first === '#datatype') {
      this.types = fields;
      this.header = null;
      return true;
    }
    if (first.startsWith('#')) return true;
    if (this.header === null) {
      this.header = fields;
      if (fields[1] === 'error' || first === 'error') {
        // The query failed after it started: Flux writes the error as a table.
        this.header = ['', ...fields.slice(first === 'error' ? 0 : 1)];
      }
      for (const name of this.header.slice(1)) {
        if (name !== 'result' && name !== '' && !this.columns.includes(name))
          this.columns.push(name);
      }
      return true;
    }
    if (this.header.includes('error')) {
      const at = this.header.indexOf('error');
      throw new InfluxQueryError(fields[at] || 'The query failed.');
    }
    if (this.read.length >= this.maxRows) {
      this.hasMore = true;
      return false;
    }
    const row: FluxCell[] = this.columns.map(() => null);
    this.header.forEach((name, i) => {
      const at = this.columns.indexOf(name);
      if (at !== -1) row[at] = typed(fields[i] ?? '', this.types[i]);
    });
    this.read.push(row);
    return true;
  }

  /** The rows, each as wide as every column seen (a later table may add columns). */
  get rows(): FluxCell[][] {
    const width = this.columns.length;
    return this.read.map((row) =>
      row.length === width
        ? row
        : [...row, ...Array<FluxCell>(width - row.length).fill(null)],
    );
  }
}

// ─── Read-only checks ────────────────────────────────────────────────

/**
 * Flux packages a read-only query may import. Everything else is refused
 * on a read-only connection: a package can write (experimental.to,
 * influxdb.wideTo), reach other systems from the database server (http,
 * sql, mqtt, csv from a URL, prometheus.scrape, every notification
 * package) or read the organisation's secrets.
 */
const READ_ONLY_PACKAGES = new Set([
  'array',
  'date',
  'dict',
  'join',
  'math',
  'regexp',
  'strings',
  'types',
  'timezone',
  'universe',
  'interpolate',
  'influxdata/influxdb/schema',
  'influxdata/influxdb/v1',
  'influxdata/influxdb/sample',
  'experimental/aggregate',
  'experimental/array',
  'experimental/table',
  'experimental/date/boundaries',
]);

/** Flux text with its strings and comments blanked, so a word inside one isn't read as code. */
function fluxCode(text: string): string {
  return text
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/"(?:\\.|[^"\\])*"/g, '""');
}

/**
 * Why a Flux query may change data or reach outside InfluxDB, or null.
 * The read-only token (the panel's read-only account) is the boundary;
 * this check is the panel's own word on top, so a read-only connection
 * can't write even with a token that could.
 */
export function fluxWriteReason(text: string): string | null {
  const imports = [...text.matchAll(/^\s*import\s+"([^"]+)"/gm)].map(
    (m) => m[1] ?? '',
  );
  const refused = imports.find((name) => !READ_ONLY_PACKAGES.has(name));
  if (refused !== undefined) {
    return `The package "${refused}" can write data or reach other systems, so a read-only connection doesn't import it.`;
  }
  const code = fluxCode(text);
  if (/(?:^|[^A-Za-z0-9_.])(?:to|wideTo)\s*\(/.test(code)) {
    return 'to() writes the results into a bucket, and this connection is read-only.';
  }
  return null;
}

/** InfluxQL statements, split at semicolons outside quotes. */
function influxqlStatements(text: string): string[] {
  const statements: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i] ?? '';
    if (quote) {
      current += c;
      if (c === '\\') {
        current += text[i + 1] ?? '';
        i += 1;
      } else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    if (c === ';') {
      statements.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  statements.push(current);
  return statements.map((s) => s.trim()).filter(Boolean);
}

/**
 * The statement with its quoted parts and -- comments blanked, in one
 * pass. A regex over quoted strings backtracks badly on an unterminated
 * quote full of backslashes (CodeQL: polynomial regex on user input).
 */
function blankQuotedAndComments(statement: string): string {
  let out = '';
  let quote: string | null = null;
  let quoteStart = 0;
  for (let i = 0; i < statement.length; i += 1) {
    const c = statement[i] ?? '';
    if (quote) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      quoteStart = i;
      out += ' ';
      continue;
    }
    if (c === '-' && statement[i + 1] === '-') {
      const end = statement.indexOf('\n', i);
      if (end === -1) break;
      i = end;
      out += ' ';
      continue;
    }
    out += c;
  }
  // A quote never closed hides nothing: its text is checked as words.
  return quote ? out + statement.slice(quoteStart + 1) : out;
}

/** The words of an InfluxQL statement, quoted parts left out. */
function influxqlWords(statement: string): string[] {
  return blankQuotedAndComments(statement)
    .toUpperCase()
    .split(/[^A-Z_]+/)
    .filter(Boolean);
}

/** Why an InfluxQL text may change data, or null: only SELECT (without INTO), SHOW and EXPLAIN read. */
export function influxqlWriteReason(text: string): string | null {
  for (const statement of influxqlStatements(text)) {
    const words = influxqlWords(statement);
    const first = words[0] ?? '';
    if (!['SELECT', 'SHOW', 'EXPLAIN'].includes(first)) {
      return `${first || 'That statement'} can change data, and this connection is read-only. Only SELECT, SHOW and EXPLAIN run here.`;
    }
    if (words.includes('INTO')) {
      return 'SELECT ... INTO writes the results into a measurement, and this connection is read-only.';
    }
  }
  return null;
}

/** InfluxQL that destroys data: DROP (a measurement, series, database) and DELETE. */
export function classifyInfluxql(text: string): Classification {
  for (const statement of influxqlStatements(text)) {
    const first = influxqlWords(statement)[0] ?? '';
    if (first === 'DROP') {
      return {
        destructive: true,
        reason:
          'It drops a measurement, series, retention policy or database. What it held is gone for good.',
      };
    }
    if (first === 'DELETE') {
      return {
        destructive: true,
        reason: 'It deletes points. They are gone for good.',
      };
    }
  }
  return { destructive: false };
}

// ─── Line protocol ───────────────────────────────────────────────────

/** Points one write may carry: a pasted batch, not a bulk load. */
export const MAX_POINTS_PER_WRITE = 5_000;

/** Splits a line at unescaped spaces outside quoted field values. */
function lineParts(line: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i] ?? '';
    if (c === '\\') {
      current += c + (line[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (c === '"') quoted = !quoted;
    if (c === ' ' && !quoted) {
      if (current !== '') parts.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  if (current !== '') parts.push(current);
  return parts;
}

/**
 * Checks line protocol before it is sent: each line is
 * `measurement[,tag=value...] field=value[,field=value...] [timestamp]`.
 * InfluxDB checks it again; this catches a paste gone wrong with the
 * line number, before anything is written.
 */
export function checkLineProtocol(text: string): number {
  const lines = text
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'));
  if (lines.length === 0)
    throw new InfluxQueryError('Write at least one point.');
  if (lines.length > MAX_POINTS_PER_WRITE) {
    throw new InfluxQueryError(
      `Write at most ${MAX_POINTS_PER_WRITE} points at once.`,
    );
  }
  lines.forEach((line, i) => {
    const parts = lineParts(line);
    const where = `Line ${i + 1}`;
    if (parts.length < 2 || parts.length > 3) {
      throw new InfluxQueryError(
        `${where} should read: measurement,tag=value field=value timestamp (tags and the timestamp are optional).`,
      );
    }
    const [series = '', fields = '', time] = parts;
    if (series.startsWith(',') || series === '') {
      throw new InfluxQueryError(`${where} has no measurement name.`);
    }
    if (!fields.includes('=')) {
      throw new InfluxQueryError(`${where} has no field (name=value).`);
    }
    if (time !== undefined && !/^-?\d+$/.test(time)) {
      throw new InfluxQueryError(
        `${where}: the timestamp is a whole number (in the chosen precision).`,
      );
    }
  });
  return lines.length;
}

/** Deleting by time range always asks for the bucket's name first. */
export function classifyTimeRangeDelete(predicate: string): Classification {
  return {
    destructive: true,
    reason:
      predicate.trim() === ''
        ? 'It deletes every point in the bucket between those times, of every measurement. They are gone for good.'
        : 'It deletes every point matching the predicate between those times. They are gone for good.',
  };
}

/** An RFC 3339 time, as InfluxDB's delete API takes it. */
export function checkRfc3339(value: string, what: string): string {
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) ||
    Number.isNaN(Date.parse(value))
  ) {
    throw new InfluxQueryError(
      `The ${what} time should look like 2026-01-31T00:00:00Z.`,
    );
  }
  return value;
}
