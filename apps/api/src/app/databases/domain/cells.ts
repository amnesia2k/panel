import { MAX_DISPLAY_VALUE_CHARS } from '../databases.constants';

/** One value as the browser gets it. */
export type Cell = string | number | boolean | null;

/**
 * Turns whatever a driver hands back (Date, Buffer, bigint, a parsed JSON
 * object) into a JSON-safe cell, cut at MAX_DISPLAY_VALUE_CHARS so one
 * huge value can't make a page megabytes long.
 */
export function toCell(
  value: unknown,
  limit = MAX_DISPLAY_VALUE_CHARS,
): { cell: Cell; truncated: boolean } {
  if (value === null || value === undefined)
    return { cell: null, truncated: false };
  if (typeof value === 'number') {
    return {
      cell: Number.isFinite(value) ? value : String(value),
      truncated: false,
    };
  }
  if (typeof value === 'boolean') return { cell: value, truncated: false };
  let text: string;
  if (typeof value === 'string') text = value;
  else if (typeof value === 'bigint') text = value.toString();
  else if (value instanceof Date) {
    text = Number.isNaN(value.getTime()) ? 'Invalid date' : value.toISOString();
  } else if (Buffer.isBuffer(value)) {
    // Hex like psql shows bytea; only the shown part is converted.
    text = `\\x${value.subarray(0, Math.ceil(limit / 2)).toString('hex')}`;
    if (value.length * 2 + 2 > limit)
      return { cell: text.slice(0, limit), truncated: true };
  } else {
    try {
      text = JSON.stringify(value) ?? '';
    } catch {
      // A cycle or a value JSON can't hold (a driver's own object).
      text = Object.prototype.toString.call(value);
    }
  }
  if (text.length > limit)
    return { cell: text.slice(0, limit), truncated: true };
  return { cell: text, truncated: false };
}

export interface CellRows {
  rows: Cell[][];
  /** [row, column] of every value that was cut. */
  truncated: Array<[number, number]>;
}

/** Collects rows as cells, remembering which ones were cut. */
export class CellCollector {
  readonly rows: Cell[][] = [];
  readonly truncated: Array<[number, number]> = [];

  constructor(private readonly limit = MAX_DISPLAY_VALUE_CHARS) {}

  add(values: readonly unknown[]): void {
    const rowIndex = this.rows.length;
    this.rows.push(
      values.map((value, column) => {
        const { cell, truncated } = toCell(value, this.limit);
        if (truncated) this.truncated.push([rowIndex, column]);
        return cell;
      }),
    );
  }
}
