/**
 * CouchDB's Mango queries from the document screens, which speak in
 * MongoDB's words (a filter, a sort object, a projection): pure helpers
 * that turn one into the other and check what the page sent.
 */

export class CouchQueryError extends Error {
  override readonly name = 'CouchQueryError';
}

/** Matches every document: Mango needs a selector, and _id is always there. */
export const ALL_DOCUMENTS = Object.freeze({ _id: { $gt: null } });

function parseObject(text: string, what: string): Record<string, unknown> {
  if (text.trim() === '') return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new CouchQueryError(
      `The ${what} isn't valid JSON: ${(error as Error).message}`,
    );
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CouchQueryError(`The ${what} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

/** A filter (a Mango selector); {} means every document. */
export function selectorFrom(text: string): Record<string, unknown> {
  const selector = parseObject(text, 'filter');
  return Object.keys(selector).length === 0 ? { ...ALL_DOCUMENTS } : selector;
}

/**
 * {"name": 1, "age": -1} (the Browse tab's sort box) as Mango's
 * [{"name": "asc"}, {"age": "desc"}]; an array is taken as Mango's own.
 */
export function sortFrom(text: string): unknown[] | undefined {
  if (text.trim() === '') return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new CouchQueryError(
      `The sort isn't valid JSON: ${(error as Error).message}`,
    );
  }
  if (Array.isArray(value)) return value as unknown[];
  if (typeof value !== 'object' || value === null) {
    throw new CouchQueryError('The sort must be a JSON object or array.');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return undefined;
  return entries.map(([field, dir]) => ({
    [field]: dir === -1 || dir === 'desc' ? 'desc' : 'asc',
  }));
}

/**
 * {"name": 1, "email": 1} as Mango's fields list. _id and _rev are always
 * kept: a document shown without them couldn't be opened or edited.
 */
export function fieldsFrom(text: string): string[] | undefined {
  const projection = parseObject(text, 'projection');
  const wanted = Object.entries(projection)
    .filter(([, keep]) => keep === 1 || keep === true)
    .map(([field]) => field);
  if (wanted.length === 0) return undefined;
  return [...new Set(['_id', '_rev', ...wanted])];
}

/**
 * The Query tab's body: Mango's own {"selector": ..., "limit": ...}, or the
 * find template's {"filter": ..., "sort": ..., "projection": ...}. The
 * limit is capped, and one more than asked is read to know there are more.
 */
export function mangoFrom(
  text: string,
  maxDocuments: number,
): { query: Record<string, unknown>; limit: number } {
  const body = parseObject(text, 'query');
  const limitAsked =
    typeof body.limit === 'number' && body.limit > 0
      ? Math.min(Math.floor(body.limit), maxDocuments)
      : maxDocuments;
  if ('selector' in body) {
    const selector = body.selector;
    if (typeof selector !== 'object' || selector === null) {
      throw new CouchQueryError('selector must be a JSON object.');
    }
    return { query: { ...body, limit: limitAsked + 1 }, limit: limitAsked };
  }
  const filter = body.filter ?? {};
  const query: Record<string, unknown> = {
    selector: selectorFrom(JSON.stringify(filter)),
    limit: limitAsked + 1,
  };
  if (body.sort !== undefined) {
    const sort = sortFrom(JSON.stringify(body.sort));
    if (sort) query.sort = sort;
  }
  if (body.projection !== undefined) {
    const fields = fieldsFrom(JSON.stringify(body.projection));
    if (fields) query.fields = fields;
  }
  if (typeof body.skip === 'number' && body.skip > 0)
    query.skip = Math.floor(body.skip);
  return { query, limit: limitAsked };
}

/** A document id as the page carries it (DocItem.id: a JSON string). */
export function docIdFrom(text: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  if (typeof value !== 'string' || value === '') {
    throw new CouchQueryError("That document's id couldn't be read.");
  }
  return value;
}

/**
 * A CouchDB database name (lower case, starting with a letter, or one of
 * its own _users, _replicator, _global_changes). It goes into the URL path.
 */
export function checkCouchDatabase(name: string): string {
  if (
    /^[a-z][a-z0-9_$()+/-]{0,237}$/.test(name) ||
    ['_users', '_replicator', '_global_changes'].includes(name)
  ) {
    return name;
  }
  throw new CouchQueryError(
    "That isn't a CouchDB database name (lower case, starting with a letter).",
  );
}

/** The database in a URL path (a / in the name is escaped, as CouchDB asks). */
export function couchDbPath(name: string): string {
  return encodeURIComponent(checkCouchDatabase(name));
}

/**
 * A document id in a URL path. Design documents keep their slash
 * (_design/app): CouchDB routes them by it.
 */
export function couchDocPath(id: string): string {
  if (id.startsWith('_design/'))
    return `_design/${encodeURIComponent(id.slice('_design/'.length))}`;
  if (id.startsWith('_local/'))
    return `_local/${encodeURIComponent(id.slice('_local/'.length))}`;
  return encodeURIComponent(id);
}
