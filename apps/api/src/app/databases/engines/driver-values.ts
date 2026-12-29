/**
 * Driver-pack drivers hand back their own value classes: Cassandra's Long,
 * Uuid and BigDecimal, Neo4j's Integer, dates and points. toCell (domain/
 * cells.ts) would print them as JSON objects ({"low":1,"high":0}), so they
 * are turned into what they mean first: their own text, or plain
 * arrays and objects for collections.
 */
export function plainValue(value: unknown, depth = 0): unknown {
  // Inside a collection a bigint is text: JSON (and so a cell) can't hold one.
  if (typeof value === 'bigint') return depth > 0 ? value.toString() : value;
  if (
    value === null ||
    value === undefined ||
    typeof value !== 'object' ||
    Buffer.isBuffer(value) ||
    value instanceof Date
  ) {
    return value;
  }
  // Nested collections deeper than this are shown as their text.
  if (depth > MAX_DEPTH) return '…';
  if (Array.isArray(value)) return value.map((v) => plainValue(v, depth + 1));
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value.entries()].map(([k, v]) => [String(k), plainValue(v, depth + 1)]),
    );
  }
  if (value instanceof Set) return [...value].map((v) => plainValue(v, depth + 1));
  const proto = Object.getPrototypeOf(value) as object | null;
  if (proto === Object.prototype || proto === null) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        plainValue(v, depth + 1),
      ]),
    );
  }
  // A driver's value class with its own text form (Long, Uuid, InetAddress,
  // LocalDate, Duration...): that text is the value as the database shows it.
  const toString = (value as { toString?: unknown }).toString;
  if (typeof toString === 'function' && toString !== Object.prototype.toString) {
    return (value as { toString(): string }).toString();
  }
  return value;
}

/** Collections inside collections are rare; past this they are text. */
const MAX_DEPTH = 8;

/** A driver value as text: its own text form, or JSON for collections. */
export function valueText(value: unknown): string {
  const plain = plainValue(value);
  if (plain === null || plain === undefined) return '';
  if (typeof plain === 'string') return plain;
  if (
    typeof plain === 'number' ||
    typeof plain === 'bigint' ||
    typeof plain === 'boolean'
  )
    return plain.toString();
  try {
    return JSON.stringify(plain) ?? '';
  } catch {
    return '';
  }
}
