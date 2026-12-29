import { Injectable } from '@nestjs/common';
import { MAX_DISPLAY_VALUE_CHARS } from '../databases.constants';
import {
  checkCouchDatabase,
  couchDbPath,
  couchDocPath,
  CouchQueryError,
  docIdFrom,
  fieldsFrom,
  mangoFrom,
  selectorFrom,
  sortFrom,
} from '../domain/couch-query';
import { DatabaseError } from '../domain/database-error';
import { commonFields, redactJson } from '../domain/mongo-query';
import {
  ChangeRefusedError,
  type BuiltPreview,
  type ChangeResult,
  type DocumentChange,
} from './data-change';
import type { CallContext, ConnectionTarget } from './database-engine';
import type {
  DocCollection,
  DocCollectionInfo,
  DocCollectionRef,
  DocFindRequest,
  DocItem,
  DocPage,
  DocQueryRequest,
  DocQueryResult,
  DocTree,
  DocumentEngine,
} from './document-engine';
import { HEALTH_TIMEOUT_MS, num, type EngineOverview } from './health';
import {
  asNumber,
  asRecord,
  asString,
  basicAuth,
  httpError,
  HttpPool,
  jsonBody,
  type HttpRequest,
} from './http-transport';

/** Databases listed with their counts at most (one _dbs_info call). */
const COUNTED_DATABASES = 200;
/** Documents sampled for the table view's columns. */
const FIELD_SAMPLE = 50;
/** Documents one delete may name (one _bulk_docs call). */
const MAX_DOCUMENTS_PER_DELETE = 500;
/** CouchDB's own databases, listed last. */
const SYSTEM_DATABASES = new Set(['_users', '_replicator', '_global_changes']);

export interface CouchPool {
  http: HttpPool;
  /** The database the connection names, shown when the login can't list them. */
  database: string;
  /** The login sent, '' for none: version() checks CouchDB took it. */
  username: string;
}

type Json = Record<string, unknown>;

/** An optional read that failed: shown as nothing rather than failing the page. */
const noAnswer = (): Json => ({});

function item(doc: Json): DocItem {
  const json = JSON.stringify(doc, null, 2);
  return {
    id: JSON.stringify(asString(doc._id)),
    json: json.length > MAX_DISPLAY_VALUE_CHARS ? json.slice(0, MAX_DISPLAY_VALUE_CHARS) : json,
    truncated: json.length > MAX_DISPLAY_VALUE_CHARS,
  };
}

function docsOf(value: unknown): Json[] {
  const docs = asRecord(value).docs;
  return Array.isArray(docs) ? docs.map(asRecord) : [];
}

/**
 * CouchDB through its REST API, no client library, on the document
 * screens. CouchDB has databases and documents, no collections, so each
 * database is shown as a collection. Queries are Mango (_find), which only
 * reads. Changes carry the document's _rev: CouchDB refuses one made to an
 * older version (409), so an edit never overwrites a newer one.
 */
@Injectable()
export class CouchdbEngine implements DocumentEngine<CouchPool> {
  readonly id = 'couchdb' as const;
  readonly label = 'CouchDB';
  readonly model = 'document' as const;
  readonly defaultPort = 5984;
  readonly capabilities = {
    schemas: false,
    poolPerDatabase: false,
    cancel: false,
    explain: false,
    listDatabases: true,
    languages: ['mango'],
  };

  open(target: ConnectionTarget): Promise<CouchPool> {
    return Promise.resolve({
      http: new HttpPool(
        target,
        this.defaultPort,
        basicAuth(target.username, target.password),
      ),
      database: target.database,
      username: target.username,
    });
  }

  close(pool: CouchPool): Promise<void> {
    pool.http.close();
    return Promise.resolve();
  }

  private async call(
    pool: CouchPool,
    request: Omit<HttpRequest, 'timeoutMs'> & { timeoutMs?: number },
    missing = "That database doesn't exist on the server.",
  ): Promise<Json> {
    const response = await pool.http.send({
      timeoutMs: HEALTH_TIMEOUT_MS,
      ...request,
      headers:
        request.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    });
    if (response.status >= 200 && response.status < 300)
      return asRecord(jsonBody(response, 'CouchDB'));
    let reason: string;
    try {
      const body = asRecord(JSON.parse(response.body));
      reason = asString(body.reason) || asString(body.error);
    } catch {
      reason = response.body.slice(0, 300);
    }
    if (response.status === 409) {
      throw new ChangeRefusedError(
        'The document changed since the page read it (its _rev is older). Reload it and try again.',
      );
    }
    throw httpError(response, reason, missing);
  }

  async version(pool: CouchPool): Promise<string> {
    const root = await this.call(pool, { method: 'GET', path: '/' });
    // "/" answers without a login, so Test would pass a wrong password;
    // _session says who CouchDB took the request to be from.
    if (pool.username !== '') {
      const session = await this.call(pool, { method: 'GET', path: '/_session' });
      if (asString(asRecord(session.userCtx).name) !== pool.username) {
        throw new DatabaseError(
          'wrong_password',
          'CouchDB did not accept that login. Check the user and password.',
        );
      }
    }
    return `CouchDB ${asString(root.version)}`.trim();
  }

  /** Every database the login may list; just the connection's own when it may not (CouchDB 3 keeps _all_dbs for admins). */
  private async databaseNames(pool: CouchPool): Promise<string[]> {
    try {
      const response = await pool.http.send({
        method: 'GET',
        path: '/_all_dbs',
        timeoutMs: HEALTH_TIMEOUT_MS,
      });
      if (response.status === 200) {
        const names = jsonBody(response, 'CouchDB');
        if (Array.isArray(names)) return names.map(String);
      }
      if (response.status !== 401 && response.status !== 403)
        throw httpError(response, response.body.slice(0, 300));
    } catch (error) {
      if (!(error instanceof DatabaseError) || pool.database === '') throw error;
    }
    return pool.database === '' ? [] : [pool.database];
  }

  async tree(pool: CouchPool): Promise<DocTree> {
    const names = (await this.databaseNames(pool)).sort(
      (a, b) =>
        Number(SYSTEM_DATABASES.has(a)) - Number(SYSTEM_DATABASES.has(b)) ||
        a.localeCompare(b),
    );
    const counts = new Map<string, number | null>();
    const counted = names.slice(0, COUNTED_DATABASES);
    if (counted.length > 0) {
      try {
        const response = await pool.http.send({
          method: 'POST',
          path: '/_dbs_info',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ keys: counted }),
          timeoutMs: HEALTH_TIMEOUT_MS,
        });
        const rows = response.status === 200 ? jsonBody(response, 'CouchDB') : [];
        for (const raw of Array.isArray(rows) ? rows : []) {
          const row = asRecord(raw);
          counts.set(asString(row.key), asNumber(asRecord(row.info).doc_count));
        }
      } catch {
        // CouchDB before 2.2 has no _dbs_info: names only.
      }
    }
    const collections: DocCollection[] = names.map((name) => ({
      name,
      kind: 'collection',
      estimatedCount: counts.get(name) ?? null,
    }));
    // One level only: the databases are the "collections" (see the class).
    return { databases: [], current: '', collections };
  }

  async collection(
    pool: CouchPool,
    _ctx: CallContext,
    ref: DocCollectionRef,
  ): Promise<DocCollectionInfo> {
    const db = couchDbPath(ref.collection);
    const [info, indexes, sample] = await Promise.all([
      this.call(pool, { method: 'GET', path: `/${db}` }),
      this.call(pool, { method: 'GET', path: `/${db}/_index` }).catch(noAnswer),
      this.call(pool, {
        method: 'GET',
        path: `/${db}/_all_docs?include_docs=true&limit=${FIELD_SAMPLE}`,
      }).catch(noAnswer),
    ]);
    const rows: unknown[] = Array.isArray(sample.rows) ? sample.rows : [];
    const docs = rows
      .map((row) => asRecord(asRecord(row).doc))
      .filter((doc) => !asString(doc._id).startsWith('_design/'));
    const list: unknown[] = Array.isArray(indexes.indexes)
      ? indexes.indexes
      : [];
    return {
      ref: { database: '', collection: ref.collection },
      kind: 'collection',
      estimatedCount: num(info.doc_count),
      indexes: list.map((raw) => {
        const index = asRecord(raw);
        return {
          name: asString(index.name),
          keys: JSON.stringify(asRecord(index.def).fields ?? []),
          unique: false,
          // A partial index only holds documents matching its selector.
          sparse: asRecord(index.def).partial_filter_selector !== undefined,
          expireAfterSeconds: null,
        };
      }),
      fields: commonFields(docs),
      options: JSON.stringify(info, null, 2),
    };
  }

  private async mango(
    pool: CouchPool,
    collection: string,
    query: Json,
    timeoutMs: number,
  ): Promise<Json> {
    try {
      return await this.call(pool, {
        method: 'POST',
        path: `/${couchDbPath(collection)}/_find`,
        body: JSON.stringify(query),
        timeoutMs,
      });
    } catch (error) {
      if (error instanceof CouchQueryError)
        throw new DatabaseError('query_failed', error.message);
      throw error;
    }
  }

  async find(
    pool: CouchPool,
    _ctx: CallContext,
    request: DocFindRequest,
  ): Promise<DocPage> {
    const query: Json = {
      selector: selectorFrom(request.filter),
      limit: request.limit,
    };
    const sort = sortFrom(request.sort);
    if (sort) query.sort = sort;
    const fields = fieldsFrom(request.projection);
    if (fields) query.fields = fields;
    // Mango's own page token: the next page starts where this one ended.
    if (request.cursor !== '') query.bookmark = request.cursor;
    const result = await this.mango(
      pool,
      request.ref.collection,
      query,
      request.timeoutMs,
    );
    const docs = docsOf(result);
    const bookmark = asString(result.bookmark);
    return {
      documents: docs.map(item),
      nextCursor:
        docs.length >= request.limit && bookmark !== '' && bookmark !== 'nil'
          ? bookmark
          : null,
    };
  }

  async query(
    pool: CouchPool,
    _ctx: CallContext,
    request: DocQueryRequest,
  ): Promise<DocQueryResult> {
    if (request.operation !== 'find') {
      throw new DatabaseError(
        'query_failed',
        'CouchDB answers Mango queries (find) only: it has no aggregate or count. Use a view for those.',
      );
    }
    const { query, limit } = mangoFrom(request.body, request.maxDocuments);
    const docs = docsOf(
      await this.mango(pool, request.ref.collection, query, request.timeoutMs),
    );
    return {
      documents: docs.slice(0, limit).map(item),
      hasMore: docs.length > limit,
      count: null,
    };
  }

  /** What a change will send, checked: the id, the JSON, the _rev. */
  private plan(change: DocumentChange): BuiltPreview & {
    run: (pool: CouchPool, timeoutMs: number) => Promise<number>;
  } {
    const refuse = (message: string) => new ChangeRefusedError(message);
    const db = (() => {
      try {
        return couchDbPath(change.collection);
      } catch (error) {
        throw refuse((error as Error).message);
      }
    })();
    const documentOf = (text: string): Json => {
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch (error) {
        throw refuse(`The document isn't valid JSON: ${(error as Error).message}`);
      }
      if (typeof value !== 'object' || value === null || Array.isArray(value))
        throw refuse('A document is a JSON object.');
      return value as Json;
    };
    switch (change.kind) {
      case 'document.replace': {
        const id = (() => {
          try {
            return docIdFrom(change.id);
          } catch (error) {
            throw refuse((error as Error).message);
          }
        })();
        const document = documentOf(change.document);
        if (document._id !== undefined && document._id !== id) {
          throw refuse(
            "A document's _id can't change. Insert a copy with the new _id, then delete this one.",
          );
        }
        if (typeof document._rev !== 'string' || document._rev === '') {
          throw refuse(
            "Keep the document's _rev: CouchDB uses it to refuse a change made to an older version.",
          );
        }
        const path = `/${db}/${couchDocPath(id)}`;
        const body = JSON.stringify({ ...document, _id: id }, null, 2);
        return {
          statement: `PUT ${path}\n${body}`,
          destructive: false,
          audited: `PUT /${change.collection}/? ${redactJson(body)}`,
          run: async (pool, timeoutMs) => {
            await this.call(pool, { method: 'PUT', path, body, timeoutMs });
            return 1;
          },
        };
      }
      case 'document.insert': {
        const document = documentOf(change.document);
        if (document._rev !== undefined) {
          throw refuse(
            'A new document has no _rev yet: remove it (CouchDB gives one when it saves the document).',
          );
        }
        const path = `/${db}`;
        const body = JSON.stringify(document, null, 2);
        return {
          statement: `POST ${path}\n${body}`,
          destructive: false,
          audited: `POST /${change.collection} ${redactJson(body)}`,
          run: async (pool, timeoutMs) => {
            await this.call(pool, { method: 'POST', path, body, timeoutMs });
            return 1;
          },
        };
      }
      case 'document.delete': {
        const ids = [
          ...new Set(
            change.ids.map((text) => {
              try {
                return docIdFrom(text);
              } catch (error) {
                throw refuse((error as Error).message);
              }
            }),
          ),
        ];
        if (ids.length === 0 || ids.length > MAX_DOCUMENTS_PER_DELETE) {
          throw refuse(
            `Delete between 1 and ${MAX_DOCUMENTS_PER_DELETE} documents at a time.`,
          );
        }
        return {
          statement: `POST /${db}/_bulk_docs\n${JSON.stringify({ docs: ids.map((id) => ({ _id: id, _rev: '(current)', _deleted: true })) }, null, 2)}`,
          destructive: false,
          audited: `POST /${change.collection}/_bulk_docs (delete ${ids.length} ${ids.length === 1 ? 'document' : 'documents'})`,
          run: async (pool, timeoutMs) => {
            // The current revisions, read just before: CouchDB deletes by _rev.
            const current = await this.call(pool, {
              method: 'POST',
              path: `/${db}/_all_docs`,
              body: JSON.stringify({ keys: ids }),
              timeoutMs,
            });
            const docs = (Array.isArray(current.rows) ? current.rows : [])
              .map(asRecord)
              .filter((row) => row.error === undefined)
              .map((row) => ({
                _id: asString(row.id),
                _rev: asString(asRecord(row.value).rev),
                _deleted: true,
              }))
              .filter((doc) => doc._rev !== '');
            if (docs.length === 0) return 0;
            const response = await pool.http.send({
              method: 'POST',
              path: `/${db}/_bulk_docs`,
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ docs }),
              timeoutMs,
            });
            if (response.status < 200 || response.status >= 300)
              throw httpError(response, response.body.slice(0, 300));
            const results = jsonBody(response, 'CouchDB');
            return (Array.isArray(results) ? results : []).filter(
              (r) => asRecord(r).ok === true,
            ).length;
          },
        };
      }
    }
  }

  previewChange(change: DocumentChange): Promise<BuiltPreview> {
    try {
      const { statement, destructive, audited } = this.plan(change);
      return Promise.resolve({ statement, destructive, audited });
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  async applyChange(
    pool: CouchPool,
    _ctx: CallContext,
    change: DocumentChange,
    timeoutMs: number,
  ): Promise<ChangeResult> {
    checkCouchDatabase(change.collection);
    return { rowsChanged: await this.plan(change).run(pool, timeoutMs) };
  }

  async overview(pool: CouchPool): Promise<EngineOverview> {
    const notes: string[] = [];
    const [versionText, up, system, tree] = await Promise.all([
      this.version(pool),
      this.call(pool, { method: 'GET', path: '/_up' }).catch(noAnswer),
      this.call(pool, { method: 'GET', path: '/_node/_local/_system' }).catch(
        (): Json => {
          notes.push('Uptime and memory need an admin login (_node/_local/_system).');
          return {};
        },
      ),
      this.tree(pool),
    ]);
    const sizes = await Promise.all(
      tree.collections.slice(0, COUNTED_DATABASES).map(async (c) => {
        try {
          const info = await this.call(pool, {
            method: 'GET',
            path: `/${couchDbPath(c.name)}`,
          });
          return { name: c.name, bytes: num(asRecord(info.sizes).file) };
        } catch {
          return { name: c.name, bytes: null };
        }
      }),
    );
    const status = asString(up.status) || 'unknown';
    const memory = asRecord(system.memory);
    return {
      version: versionText,
      uptimeSeconds: num(system.uptime),
      databases: sizes,
      connections: null,
      health: [
        {
          label: 'Status (_up)',
          value: status,
          unit: 'text',
          hint: 'ok when the node serves requests; maintenance_mode while an admin has it out of service.',
          warn: status !== 'ok',
        },
        {
          label: 'Memory used by the Erlang VM',
          value: num(memory.processes_used) ?? num(memory.processes),
          unit: 'bytes',
          hint: "What CouchDB's processes hold. Growing without end can mean too many open databases or views building at once.",
          warn: false,
        },
      ],
      replication: {
        role: 'unknown',
        detail:
          'CouchDB replicates database by database; see the _replicator database.',
        replicas: [],
      },
      notes,
    };
  }
}
