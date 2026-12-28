import type { TerminalInfo } from '@panel/protocol';

/** Columns and rows the helper accepts (protocol TerminalResizeParams). */
const COLS = { min: 2, max: 1000 } as const;
const ROWS = { min: 1, max: 500 } as const;

/** A text frame from the page. Typing comes as binary frames, never as these. */
export interface ResizeFrame {
  type: 'resize';
  cols: number;
  rows: number;
}

/**
 * Reads a control frame, or undefined for anything else. Strict: exactly
 * the fields a resize has, whole numbers in the helper's range.
 */
export function parseControlFrame(text: string): ResizeFrame | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const frame = value as Record<string, unknown>;
  const keys = Object.keys(frame).sort().join(',');
  if (keys !== 'cols,rows,type' || frame.type !== 'resize') return undefined;
  const { cols, rows } = frame;
  if (!inRange(cols, COLS) || !inRange(rows, ROWS)) return undefined;
  return { type: 'resize', cols, rows };
}

function inRange(
  value: unknown,
  range: { min: number; max: number },
): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= range.min &&
    value <= range.max
  );
}

/** The first frame of every stream: what the page attached to, and how much replay follows. */
export function attachedFrame(
  terminal: TerminalInfo,
  replayBytes: number,
): string {
  return JSON.stringify({ type: 'attached', terminal, replayBytes });
}
