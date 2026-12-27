/**
 * Rules for MongoDB queries from the panel, on already-parsed values
 * (parsing Extended JSON needs the driver, which the engine loads only
 * when it is used).
 */

/** Stages that write their results into a collection. */
const WRITING_STAGES = ['$out', '$merge'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The first stage in a pipeline that writes ($out, $merge), looking inside
 * $facet, $lookup and $unionWith sub-pipelines too. A read-only connection
 * refuses such a pipeline before it is sent.
 */
export function findWritingStage(pipeline: unknown): string | null {
  if (!Array.isArray(pipeline)) return null;
  for (const stage of pipeline) {
    if (!isPlainObject(stage)) continue;
    for (const [name, spec] of Object.entries(stage)) {
      if ((WRITING_STAGES as readonly string[]).includes(name)) return name;
      if (name === '$facet' && isPlainObject(spec)) {
        for (const sub of Object.values(spec)) {
          const found = findWritingStage(sub);
          if (found) return found;
        }
      }
      if (
        (name === '$lookup' || name === '$unionWith') &&
        isPlainObject(spec)
      ) {
        const found = findWritingStage(spec.pipeline);
        if (found) return found;
      }
    }
  }
  return null;
}

export class MongoQueryError extends Error {
  override readonly name = 'MongoQueryError';
}

/** Checks a parsed value is an object (a filter, sort or projection). */
export function requireObject(
  value: unknown,
  what: string,
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new MongoQueryError(
      `The ${what} must be a JSON object, such as {"name": "Ada"}.`,
    );
  }
  return value;
}

export function requirePipeline(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.every(isPlainObject)) {
    throw new MongoQueryError(
      'An aggregation is a JSON array of stages, such as [{"$match": {}}, {"$limit": 10}].',
    );
  }
  return value;
}

/**
 * Page cursors. With no sort of their own, pages follow _id, so a page
 * starts after the last _id shown (fast on any size of collection). With
 * a sort, they skip, which is slower deep in a big collection.
 */
export type DocCursor =
  { kind: 'after-id'; id: string } | { kind: 'skip'; skip: number };

export function encodeCursor(cursor: DocCursor): string {
  return cursor.kind === 'skip'
    ? `skip:${cursor.skip}`
    : `id:${Buffer.from(cursor.id, 'utf8').toString('base64url')}`;
}

export function decodeCursor(text: string): DocCursor | null {
  if (text === '') return null;
  const skip = /^skip:(\d{1,9})$/.exec(text);
  if (skip) return { kind: 'skip', skip: Number(skip[1]) };
  const id = /^id:([A-Za-z0-9_-]+)$/.exec(text);
  if (id)
    return {
      kind: 'after-id',
      id: Buffer.from(id[1] ?? '', 'base64url').toString('utf8'),
    };
  throw new MongoQueryError('That page cursor is not valid.');
}

/** Top-level field names across sample documents, most common first, _id leading. */
export function commonFields(
  documents: readonly Record<string, unknown>[],
  max = 30,
): string[] {
  const counts = new Map<string, number>();
  for (const doc of documents) {
    for (const key of Object.keys(doc))
      counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) =>
      a[0] === '_id'
        ? -1
        : b[0] === '_id'
          ? 1
          : b[1] - a[1] || a[0].localeCompare(b[0]),
    )
    .slice(0, max)
    .map(([key]) => key);
}

/**
 * A query for the history: field names and operators kept, every value
 * replaced by "?", so the history shows the query's shape and never the
 * data it was looking for.
 */
export function redactJson(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim() === '' ? '{}' : text);
  } catch {
    return '(not valid JSON)';
  }
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (isPlainObject(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, walk(v)]),
      );
    }
    return value === null ? null : '?';
  };
  return JSON.stringify(walk(parsed));
}
