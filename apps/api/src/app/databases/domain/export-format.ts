import type { Cell } from './cells';

/**
 * CSV the way spreadsheets read it (RFC 4180): quoted when needed, CRLF
 * rows. Cells starting with = + - @ get a leading apostrophe so a
 * spreadsheet doesn't run them as formulas (CSV injection).
 */
export function csvCell(value: Cell): string {
  if (value === null) return '';
  let text = typeof value === 'string' ? value : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvRow(values: readonly Cell[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

/** One JSON object per row, keyed by column name (later duplicates get a suffix). */
export function jsonRowKeys(columns: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return columns.map((name) => {
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    return count === 0 ? name : `${name}_${count + 1}`;
  });
}

export function jsonRow(
  keys: readonly string[],
  values: readonly Cell[],
): string {
  const row: Record<string, Cell> = {};
  keys.forEach((key, index) => {
    row[key] = values[index] ?? null;
  });
  return JSON.stringify(row);
}
