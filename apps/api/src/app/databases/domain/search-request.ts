/**
 * Pure helpers for the search adapters (Elasticsearch, OpenSearch): index
 * names that are safe in a URL path, page cursors, field lists from a
 * mapping, and reading the engine's errors.
 */

/** Elasticsearch's default index.max_result_window: from + size can't pass it. */
export const MAX_RESULT_WINDOW = 10_000;

export class SearchRequestError extends Error {
  override readonly name = 'SearchRequestError';
}

/**
 * An index, alias or pattern the page may name (logs-*, a,b, .kibana).
 * Names starting with _ are the engine's own endpoints (_security,
 * _cluster), never an index, so they are refused: the name goes into the
 * URL path and must not turn a search into another API call.
 */
export function checkIndexName(name: string): string {
  const trimmed = name.trim();
  if (
    trimmed === '' ||
    trimmed.length > 255 ||
    trimmed.startsWith('_') ||
    trimmed === '.' ||
    trimmed === '..' ||
    /[\s/\\?#"<>|]/.test(trimmed) ||
    trimmed.split(',').some((part) => part === '' || part.startsWith('_'))
  ) {
    throw new SearchRequestError(
      "That isn't an index name the panel can open (no spaces, slashes or names starting with _).",
    );
  }
  return trimmed;
}

/** The index part of a URL path (commas and * kept, everything else escaped). */
export function indexPath(name: string): string {
  return checkIndexName(name)
    .split(',')
    .map((part) => encodeURIComponent(part).replace(/%2A/gi, '*'))
    .join(',');
}

/** A document id in a URL path. */
export function docIdPath(id: string): string {
  if (id === '' || id.length > 512) {
    throw new SearchRequestError('A document id is 1 to 512 characters.');
  }
  return encodeURIComponent(id);
}

/** The offset a cursor carries ('' is the first page). */
export function decodeOffset(cursor: string): number {
  if (cursor === '') return 0;
  const value = Number(Buffer.from(cursor, 'base64url').toString());
  if (!Number.isInteger(value) || value < 0 || value > MAX_RESULT_WINDOW) {
    throw new SearchRequestError(
      'That page link is broken. Go back to the first page.',
    );
  }
  return value;
}

export function encodeOffset(offset: number): string {
  return Buffer.from(String(offset)).toString('base64url');
}

/** The next page's cursor, or null at the end or at the result window. */
export function nextOffsetCursor(
  offset: number,
  shown: number,
  limit: number,
  total: number | null,
): string | null {
  const next = offset + shown;
  if (shown < limit) return null;
  if (total !== null && next >= total) return null;
  if (next + limit > MAX_RESULT_WINDOW) return null;
  return encodeOffset(next);
}

/** `<seq_no>:<primary_term>`, the version a change must still match. */
export function versionToken(seqNo: unknown, primaryTerm: unknown): string {
  return typeof seqNo === 'number' && typeof primaryTerm === 'number'
    ? `${seqNo}:${primaryTerm}`
    : '';
}

export function parseVersionToken(
  token: string,
): { seqNo: number; primaryTerm: number } | null {
  const match = /^(\d+):(\d+)$/.exec(token);
  if (!match?.[1] || !match[2]) return null;
  return { seqNo: Number(match[1]), primaryTerm: Number(match[2]) };
}

/** Field paths in a mapping's properties, nested ones as a.b.c, sorted. */
export function mappingFields(properties: unknown, prefix = ''): string[] {
  if (typeof properties !== 'object' || properties === null) return [];
  const fields: string[] = [];
  for (const [name, spec] of Object.entries(properties)) {
    const path = prefix === '' ? name : `${prefix}.${name}`;
    const nested =
      typeof spec === 'object' && spec !== null
        ? (spec as Record<string, unknown>).properties
        : undefined;
    if (nested) fields.push(...mappingFields(nested, path));
    else fields.push(path);
  }
  return fields.sort();
}

/** The engine's own sentence from an error answer ({"error": {"reason": ...}}). */
export function searchErrorReason(body: string): {
  type: string;
  reason: string;
} {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    const error = parsed.error;
    if (typeof error === 'string') return { type: '', reason: error };
    if (typeof error === 'object' && error !== null) {
      const record = error as Record<string, unknown>;
      const root = Array.isArray(record.root_cause)
        ? (record.root_cause[0] as Record<string, unknown> | undefined)
        : undefined;
      const reason =
        (typeof root?.reason === 'string' ? root.reason : '') ||
        (typeof record.reason === 'string' ? record.reason : '');
      const type = typeof record.type === 'string' ? record.type : '';
      return { type, reason: reason || type };
    }
  } catch {
    // Not JSON: a proxy's page, kept short below.
  }
  return { type: '', reason: body.trim().slice(0, 300) };
}
