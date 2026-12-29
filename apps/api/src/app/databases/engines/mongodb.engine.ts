import { Injectable } from '@nestjs/common';
import type {
  Document,
  Filter,
  MongoClient,
  MongoClientOptions,
  Sort,
} from 'mongodb';
import {
  CONNECT_TIMEOUT_MS,
  MAX_DISPLAY_VALUE_CHARS,
  POOL_MAX_CONNECTIONS,
} from '../databases.constants';
import { DatabaseError } from '../domain/database-error';
import {
  flavourLabel,
  mongoFlavour,
  type EngineFlavour,
} from '../domain/flavour';
import { classifyMongoOperation } from '../domain/destructive';
import {
  commonFields,
  decodeCursor,
  encodeCursor,
  findWritingStage,
  MongoQueryError,
  redactJson,
  requireObject,
  requirePipeline,
} from '../domain/mongo-query';
import {
  ChangeRefusedError,
  type BuiltPreview,
  type ChangeResult,
  type DocumentChange,
} from './data-change';
import type { CallContext, ConnectionTarget } from './database-engine';
import type { EndQueryMode, EngineActivity, EngineOverview } from './health';
import { mongoActivity, mongoKillOp, mongoOverview } from './mongodb.health';
import { FlavourCache } from './flavour-cache';
import type {
  CollectionKind,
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

type MongoModule = typeof import('mongodb');

/** Collections listed with a count at most; a database with thousands lists names only past this. */
const COUNTED_COLLECTIONS = 200;
/** Documents sampled for the table view's columns. */
const FIELD_SAMPLE = 50;
/** Documents one delete may name. */
const MAX_DOCUMENTS_PER_DELETE = 500;
/** Databases MongoDB keeps for itself, listed last. */
const SYSTEM_DATABASES = new Set(['admin', 'config', 'local']);

export interface MongoPool {
  client: MongoClient;
  /** The database the connection names, used when the page doesn't pick one. */
  database: string;
}

/**
 * MongoDB through the official `mongodb` driver, without its optional
 * native add-ons (kerberos, snappy, zstd, client-side encryption), which
 * are never installed. It talks only to the one checked address
 * (directConnection), so it never follows a replica set's member list to
 * hosts the network guard hasn't seen.
 */
@Injectable()
export class MongodbEngine implements DocumentEngine<MongoPool> {
  readonly id = 'mongodb' as const;
  readonly label = 'MongoDB';
  readonly model = 'document' as const;
  readonly defaultPort = 27017;
  readonly capabilities = {
    schemas: false,
    poolPerDatabase: false,
    cancel: false,
    explain: false,
    listDatabases: true,
  };

  private mongo?: MongoModule;
  private readonly flavours = new FlavourCache<MongoPool>();

  /** Loaded on first use: an idle panel pays no memory for the driver. */
  private async driver(): Promise<MongoModule> {
    this.mongo ??= await import('mongodb');
    return this.mongo;
  }

  async open(target: ConnectionTarget): Promise<MongoPool> {
    const mongo = await this.driver();
    const host =
      target.socket !== ''
        ? encodeURIComponent(target.socket)
        : `${target.host.includes(':') ? `[${target.host}]` : target.host}:${target.port || this.defaultPort}`;
    const options: MongoClientOptions = {
      directConnection: true,
      // A member that isn't the primary still answers reads.
      readPreference: 'primaryPreferred',
      maxPoolSize: POOL_MAX_CONNECTIONS,
      serverSelectionTimeoutMS: CONNECT_TIMEOUT_MS,
      connectTimeoutMS: CONNECT_TIMEOUT_MS,
      appName: 'panel',
      monitorCommands: false,
    };
    if (target.username !== '') {
      options.auth = { username: target.username, password: target.password };
      // As in a connection string: the login is checked in its authSource,
      // else the named database, else admin.
      options.authSource = target.authSource || target.database || 'admin';
    }
    if (target.socket === '' && target.tlsMode !== 'disable') {
      options.tls = true;
      if (target.servername) options.servername = target.servername;
      if (target.tlsMode === 'require')
        options.tlsAllowInvalidCertificates = true;
      else if (target.caCert !== '') options.ca = target.caCert;
    }
    const client = new mongo.MongoClient(`mongodb://${host}/`, options);
    // A dropped connection is reported on the next request.
    client.on('error', () => undefined);
    return { client, database: target.database };
  }

  async close(pool: MongoPool): Promise<void> {
    await pool.client.close();
  }

  async version(pool: MongoPool): Promise<string> {
    return flavourLabel(await this.flavour(pool));
  }

  /** buildInfo answers any client, logged in or not; FerretDB adds its own version to it. */
  flavour(pool: MongoPool): Promise<EngineFlavour> {
    return this.flavours.get(pool, async () =>
      mongoFlavour(await pool.client.db('admin').command({ buildInfo: 1 })),
    );
  }

  private async ejson(): Promise<MongoModule['BSON']['EJSON']> {
    return (await this.driver()).BSON.EJSON;
  }

  private async parse(text: string, what: string): Promise<unknown> {
    if (text.trim() === '') return {};
    const EJSON = await this.ejson();
    try {
      return EJSON.parse(text, { relaxed: true });
    } catch (error) {
      throw new MongoQueryError(
        `The ${what} isn't valid JSON: ${(error as Error).message}`,
      );
    }
  }

  private async item(doc: Document): Promise<DocItem> {
    const EJSON = await this.ejson();
    const json = EJSON.stringify(doc, undefined, 2, { relaxed: true });
    return {
      id: EJSON.stringify(doc._id ?? null, { relaxed: false }),
      json:
        json.length > MAX_DISPLAY_VALUE_CHARS
          ? json.slice(0, MAX_DISPLAY_VALUE_CHARS)
          : json,
      truncated: json.length > MAX_DISPLAY_VALUE_CHARS,
    };
  }

  private databaseName(pool: MongoPool, requested: string): string {
    return requested || pool.database || 'test';
  }

  async tree(
    pool: MongoPool,
    _ctx: CallContext,
    database: string,
  ): Promise<DocTree> {
    let databases: string[] = [];
    // FerretDB refuses authorizedDatabases as an unknown field, which left
    // its database list empty; it lists what the login may see without it.
    const ferret = (await this.flavour(pool)).id === 'ferretdb';
    try {
      const listed = await pool.client
        .db('admin')
        .admin()
        .listDatabases(
          ferret
            ? { nameOnly: true }
            : { nameOnly: true, authorizedDatabases: true },
        );
      databases = listed.databases.map((d) => d.name);
    } catch {
      // A login limited to one database can't list the others.
    }
    databases.sort(
      (a, b) =>
        Number(SYSTEM_DATABASES.has(a)) - Number(SYSTEM_DATABASES.has(b)) ||
        a.localeCompare(b),
    );
    const current =
      database ||
      pool.database ||
      databases.find((d) => !SYSTEM_DATABASES.has(d)) ||
      databases[0] ||
      'test';
    if (!databases.includes(current)) databases.unshift(current);
    const db = pool.client.db(current);
    const infos = await db
      .listCollections({}, { nameOnly: false, authorizedCollections: true })
      .toArray();
    infos.sort((a, b) => a.name.localeCompare(b.name));
    const collections: DocCollection[] = await Promise.all(
      infos.map(async (info, index) => {
        const kind: CollectionKind =
          info.type === 'view' || info.type === 'timeseries'
            ? info.type
            : 'collection';
        let estimatedCount: number | null = null;
        if (
          kind === 'collection' &&
          index < COUNTED_COLLECTIONS &&
          !info.name.startsWith('system.')
        ) {
          try {
            estimatedCount = await db
              .collection(info.name)
              .estimatedDocumentCount({ maxTimeMS: 5_000 });
          } catch {
            estimatedCount = null;
          }
        }
        return { name: info.name, kind, estimatedCount };
      }),
    );
    return { databases, current, collections };
  }

  async collection(
    pool: MongoPool,
    _ctx: CallContext,
    ref: DocCollectionRef,
  ): Promise<DocCollectionInfo> {
    const db = pool.client.db(this.databaseName(pool, ref.database));
    const [info] = await db
      .listCollections({ name: ref.collection }, { nameOnly: false })
      .toArray();
    if (!info)
      throw new DatabaseError(
        'query_failed',
        'That collection is gone. It may have been dropped.',
      );
    const kind: CollectionKind =
      info.type === 'view' || info.type === 'timeseries'
        ? info.type
        : 'collection';
    const collection = db.collection(ref.collection);
    const EJSON = await this.ejson();
    let indexes: DocCollectionInfo['indexes'] = [];
    if (kind !== 'view') {
      const raw = await collection.indexes();
      indexes = raw.map((index) => ({
        name: String(index.name ?? ''),
        keys: EJSON.stringify(index.key ?? {}, { relaxed: true }),
        unique: index.unique === true,
        sparse: index.sparse === true,
        expireAfterSeconds:
          typeof index.expireAfterSeconds === 'number'
            ? index.expireAfterSeconds
            : null,
      }));
    }
    let estimatedCount: number | null = null;
    if (kind === 'collection') {
      estimatedCount = await collection
        .estimatedDocumentCount({ maxTimeMS: 5_000 })
        .catch(() => null);
    }
    const sample = await collection
      .find({}, { limit: FIELD_SAMPLE, maxTimeMS: 5_000 })
      .toArray()
      .catch(() => []);
    return {
      ref: { database: db.databaseName, collection: ref.collection },
      kind,
      estimatedCount,
      indexes,
      fields: commonFields(sample),
      options: EJSON.stringify(info.options ?? {}, undefined, 2, {
        relaxed: true,
      }),
    };
  }

  async find(
    pool: MongoPool,
    _ctx: CallContext,
    request: DocFindRequest,
  ): Promise<DocPage> {
    const db = pool.client.db(this.databaseName(pool, request.ref.database));
    const filter = requireObject(
      await this.parse(request.filter, 'filter'),
      'filter',
    );
    const sort = requireObject(await this.parse(request.sort, 'sort'), 'sort');
    const projection = requireObject(
      await this.parse(request.projection, 'projection'),
      'projection',
    );
    const cursor = decodeCursor(request.cursor);
    const ownSort = Object.keys(sort).length > 0;
    let query: Document = filter;
    let skip = 0;
    if (cursor?.kind === 'skip') skip = cursor.skip;
    if (cursor?.kind === 'after-id') {
      if (ownSort)
        throw new MongoQueryError('That page cursor belongs to another sort.');
      const after: unknown = (await this.ejson()).parse(cursor.id, {
        relaxed: false,
      });
      query =
        Object.keys(filter).length > 0
          ? { $and: [filter, { _id: { $gt: after } }] }
          : { _id: { $gt: after } };
    }
    const docs = await db
      .collection(request.ref.collection)
      .find(query, {
        sort: ownSort ? (sort as Document) : { _id: 1 },
        projection: Object.keys(projection).length > 0 ? projection : undefined,
        skip,
        limit: request.limit + 1,
        maxTimeMS: request.timeoutMs,
      })
      .toArray();
    const hasMore = docs.length > request.limit;
    const page = docs.slice(0, request.limit);
    const documents = await Promise.all(page.map((doc) => this.item(doc)));
    let nextCursor: string | null = null;
    if (hasMore) {
      const last = page[page.length - 1];
      nextCursor =
        !ownSort && last && last._id !== undefined
          ? encodeCursor({
              kind: 'after-id',
              id: (await this.ejson()).stringify(last._id, { relaxed: false }),
            })
          : encodeCursor({ kind: 'skip', skip: skip + page.length });
    }
    return { documents, nextCursor };
  }

  async query(
    pool: MongoPool,
    _ctx: CallContext,
    request: DocQueryRequest,
  ): Promise<DocQueryResult> {
    const db = pool.client.db(this.databaseName(pool, request.ref.database));
    const collection = db.collection(request.ref.collection);
    const body = await this.parse(
      request.body,
      request.operation === 'aggregate' ? 'pipeline' : 'query',
    );
    if (request.operation === 'count') {
      const count = await collection.countDocuments(
        requireObject(body, 'filter'),
        { maxTimeMS: request.timeoutMs },
      );
      return { documents: [], hasMore: false, count };
    }
    if (request.operation === 'aggregate') {
      const pipeline = requirePipeline(body);
      const writing = findWritingStage(pipeline);
      if (writing && request.readOnly) {
        throw new DatabaseError(
          'read_only',
          `${writing} writes into a collection, and this connection is read-only.`,
        );
      }
      // A writing stage must stay last, so the cap can't be appended after it.
      const capped = writing
        ? pipeline
        : [...pipeline, { $limit: request.maxDocuments + 1 }];
      const docs = await collection
        .aggregate(capped, {
          maxTimeMS: request.timeoutMs,
          allowDiskUse: false,
        })
        .toArray();
      return {
        documents: await Promise.all(
          docs.slice(0, request.maxDocuments).map((d) => this.item(d)),
        ),
        hasMore: docs.length > request.maxDocuments,
        count: null,
      };
    }
    const spec = requireObject(body, 'query');
    const filter = requireObject(spec.filter ?? {}, 'filter');
    const sort =
      spec.sort === undefined ? undefined : requireObject(spec.sort, 'sort');
    const projection =
      spec.projection === undefined
        ? undefined
        : requireObject(spec.projection, 'projection');
    const limit =
      typeof spec.limit === 'number' && spec.limit > 0
        ? Math.min(spec.limit, request.maxDocuments)
        : request.maxDocuments;
    const skip =
      typeof spec.skip === 'number' && spec.skip > 0
        ? Math.floor(spec.skip)
        : 0;
    const docs = await collection
      .find(filter, {
        sort: sort as Sort | undefined,
        projection,
        skip,
        limit: limit + 1,
        maxTimeMS: request.timeoutMs,
      })
      .toArray();
    return {
      documents: await Promise.all(
        docs.slice(0, limit).map((d) => this.item(d)),
      ),
      hasMore: docs.length > limit,
      count: null,
    };
  }

  /**
   * A change parsed and checked: canonical Extended JSON (relaxed: false)
   * keeps a value's type ({"$numberLong": ...}, {"$date": ...}) as the
   * page wrote it, rather than guessing from the number.
   */
  private async plan(
    change: DocumentChange,
  ): Promise<
    BuiltPreview &
      (
        | { op: 'replace'; id: unknown; document: Document }
        | { op: 'insert'; document: Document }
        | { op: 'delete'; ids: unknown[] }
      )
  > {
    const EJSON = await this.ejson();
    const parse = (text: string, what: string): unknown => {
      try {
        return EJSON.parse(text, { relaxed: false });
      } catch (error) {
        throw new ChangeRefusedError(
          `The ${what} isn't valid Extended JSON: ${(error as Error).message}`,
        );
      }
    };
    const show = (value: unknown, indent?: number): string =>
      EJSON.stringify(value, undefined, indent, { relaxed: true });
    const target = `db.getCollection(${JSON.stringify(change.collection)})`;
    const documentOf = (text: string): Document => {
      try {
        return requireObject(parse(text, 'document'), 'document');
      } catch (error) {
        if (error instanceof MongoQueryError)
          throw new ChangeRefusedError(error.message);
        throw error;
      }
    };
    switch (change.kind) {
      case 'document.replace': {
        const id = parse(change.id, '_id');
        const document = documentOf(change.document);
        if (
          '_id' in document &&
          EJSON.stringify(document._id, { relaxed: false }) !==
            EJSON.stringify(id, { relaxed: false })
        ) {
          throw new ChangeRefusedError(
            "A document's _id can't change. Insert a copy with the new _id, then delete this one.",
          );
        }
        const filter = { _id: id };
        return {
          op: 'replace',
          id,
          document,
          statement: `${target}.replaceOne(${show(filter)}, ${show(document, 2)})`,
          destructive: false,
          audited: `replaceOne ${change.collection} ${redactJson(show(filter))}`,
        };
      }
      case 'document.insert': {
        const document = documentOf(change.document);
        return {
          op: 'insert',
          document,
          statement: `${target}.insertOne(${show(document, 2)})`,
          destructive: false,
          audited: `insertOne ${change.collection} ${redactJson(show(document))}`,
        };
      }
      case 'document.delete': {
        const seen = new Map<string, unknown>();
        for (const text of change.ids) {
          const id = parse(text, '_id');
          seen.set(EJSON.stringify(id, { relaxed: false }), id);
        }
        if (seen.size === 0 || seen.size > MAX_DOCUMENTS_PER_DELETE) {
          throw new ChangeRefusedError(
            `Delete between 1 and ${MAX_DOCUMENTS_PER_DELETE} documents at a time.`,
          );
        }
        const ids = [...seen.values()];
        const filter = { _id: { $in: ids } };
        const classification = classifyMongoOperation('deleteMany', filter);
        return {
          op: 'delete',
          ids,
          statement: `${target}.deleteMany(${show(filter)})`,
          destructive: classification.destructive,
          ...(classification.reason ? { reason: classification.reason } : {}),
          audited: `deleteMany ${change.collection} ${redactJson(show(filter))}`,
        };
      }
    }
  }

  async previewChange(change: DocumentChange): Promise<BuiltPreview> {
    const { statement, destructive, reason, audited } = await this.plan(change);
    return { statement, destructive, audited, ...(reason ? { reason } : {}) };
  }

  /** One operation each: MongoDB applies a single-document write atomically. */
  async applyChange(
    pool: MongoPool,
    _ctx: CallContext,
    change: DocumentChange,
    timeoutMs: number,
  ): Promise<ChangeResult> {
    const plan = await this.plan(change);
    const collection = pool.client
      .db(this.databaseName(pool, change.database))
      .collection(change.collection);
    const options = { maxTimeMS: timeoutMs };
    if (plan.op === 'replace') {
      // _id may be any BSON value (an ObjectId, a string, a number).
      const result = await collection.replaceOne(
        { _id: plan.id } as Filter<Document>,
        plan.document,
        options,
      );
      if (result.matchedCount === 0) {
        throw new ChangeRefusedError(
          'That document is gone: it was deleted or its _id changed since the page read it.',
        );
      }
      return { rowsChanged: result.matchedCount };
    }
    if (plan.op === 'insert') {
      await collection.insertOne(plan.document, options);
      return { rowsChanged: 1 };
    }
    const result = await collection.deleteMany(
      { _id: { $in: plan.ids } } as Filter<Document>,
      options,
    );
    return { rowsChanged: result.deletedCount };
  }

  // ─── Health (7.4, mongodb.health.ts) ───────────────

  /** killOp stops an operation and keeps the client's connection. */
  readonly endModes: readonly EndQueryMode[] = ['cancel'];

  async overview(pool: MongoPool): Promise<EngineOverview> {
    return mongoOverview(pool.client, await this.version(pool));
  }

  async activity(pool: MongoPool): Promise<EngineActivity> {
    const { unsupported } = await this.flavour(pool);
    // FerretDB answers currentOp with nothing rather than an error: say
    // why the list is empty instead of showing an idle server.
    if (unsupported.activity)
      return {
        running: [],
        slow: {
          available: false,
          source: '',
          howToEnable: unsupported.slowQueries ?? unsupported.activity,
          queries: [],
        },
        notes: [unsupported.activity],
      };
    const EJSON = await this.ejson();
    return mongoActivity(pool.client, pool.database, (doc) =>
      EJSON.stringify(doc, { relaxed: true }),
    );
  }

  async endQuery(
    pool: MongoPool,
    _ctx: CallContext,
    id: string,
    mode: EndQueryMode,
  ): Promise<boolean> {
    if (mode !== 'cancel')
      throw new DatabaseError(
        'query_failed',
        "MongoDB stops an operation, not a client's connection: cancel it instead.",
      );
    const refused = (await this.flavour(pool)).unsupported.endQuery;
    if (refused) throw new DatabaseError('query_failed', refused);
    return mongoKillOp(pool.client, id);
  }
}
