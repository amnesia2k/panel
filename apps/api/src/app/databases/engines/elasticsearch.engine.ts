import { Injectable } from '@nestjs/common';
import { MAX_DISPLAY_VALUE_CHARS } from '../databases.constants';
import { DatabaseError } from '../domain/database-error';
import {
  decodeOffset,
  docIdPath,
  indexPath,
  mappingFields,
  nextOffsetCursor,
  parseVersionToken,
  searchErrorReason,
  SearchRequestError,
  versionToken,
} from '../domain/search-request';
import {
  ChangeRefusedError,
  type BuiltPreview,
  type ChangeResult,
} from './data-change';
import type { CallContext, ConnectionTarget } from './database-engine';
import {
  HEALTH_TIMEOUT_MS,
  num,
  type EngineOverview,
  type HealthFigure,
} from './health';
import {
  asNumber,
  asRecord,
  asString,
  basicAuth,
  httpError,
  HttpPool,
  jsonBody,
  type HttpRequest,
  type HttpResponse,
} from './http-transport';
import type {
  IndexHealth,
  SearchChange,
  SearchEngine,
  SearchHit,
  SearchIndex,
  SearchIndexInfo,
  SearchPage,
  SearchPageRequest,
  SearchQueryRequest,
  SearchQueryResult,
  SearchTree,
} from './search-engine';

/** Documents one delete may name: deletes go one request each. */
const MAX_DOCUMENTS_PER_DELETE = 100;
/** JVM heap above this share is close to long garbage-collection pauses. */
const HEAP_WARN_PERCENT = 85;

function health(value: unknown): IndexHealth {
  return value === 'green' || value === 'yellow' || value === 'red'
    ? value
    : 'unknown';
}

/** _source, indented, cut at the display cap. */
function sourceJson(source: unknown): { json: string; truncated: boolean } {
  const json = JSON.stringify(source ?? {}, null, 2);
  return json.length > MAX_DISPLAY_VALUE_CHARS
    ? { json: json.slice(0, MAX_DISPLAY_VALUE_CHARS), truncated: true }
    : { json, truncated: false };
}

function hitOf(raw: unknown): SearchHit {
  const hit = asRecord(raw);
  return {
    id: asString(hit._id),
    index: asString(hit._index),
    score: asNumber(hit._score),
    ...sourceJson(hit._source),
    version: versionToken(hit._seq_no, hit._primary_term),
  };
}

function totalOf(hits: Record<string, unknown>): {
  total: number | null;
  totalExact: boolean;
} {
  const total = hits.total;
  if (typeof total === 'number') return { total, totalExact: true };
  const record = asRecord(total);
  return {
    total: asNumber(record.value),
    totalExact: record.relation !== 'gte',
  };
}

/** A JSON object from the page, or a ChangeRefusedError/SearchRequestError saying why not. */
function objectFrom(
  text: string,
  what: string,
  refuse: (message: string) => Error,
): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw refuse(`The ${what} isn't valid JSON: ${(error as Error).message}`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw refuse(`The ${what} must be a JSON object.`);
  return value as Record<string, unknown>;
}

/**
 * Elasticsearch through its REST API, no client library. Every read is a
 * GET or a _search (which only reads, whatever its body says); the URL is
 * built here, so a body can't turn a search into another API call.
 * Mappings and settings are shown, never changed (PLAN.md 5.9.2).
 * Changes are one document at a time, checked against the version the
 * page showed (if_seq_no and if_primary_term), so an edit can't
 * overwrite a newer one.
 */
@Injectable()
export class ElasticsearchEngine implements SearchEngine<HttpPool> {
  readonly id: 'elasticsearch' | 'opensearch' = 'elasticsearch';
  readonly label: string = 'Elasticsearch';
  readonly model = 'search' as const;
  readonly defaultPort = 9200;
  readonly capabilities = {
    schemas: false,
    poolPerDatabase: false,
    cancel: false,
    explain: false,
    listDatabases: false,
  };

  open(target: ConnectionTarget): Promise<HttpPool> {
    // No user and a password: the password is an API key.
    const auth =
      target.username === '' && target.password !== ''
        ? { Authorization: `ApiKey ${target.password}` }
        : basicAuth(target.username, target.password);
    return Promise.resolve(new HttpPool(target, this.defaultPort, auth));
  }

  close(pool: HttpPool): Promise<void> {
    pool.close();
    return Promise.resolve();
  }

  /** Sends a request; an error answer becomes a database error. */
  private async call(
    pool: HttpPool,
    request: Omit<HttpRequest, 'timeoutMs'> & { timeoutMs?: number },
    missing = "That index doesn't exist.",
  ): Promise<HttpResponse> {
    const response = await pool.send({
      timeoutMs: HEALTH_TIMEOUT_MS,
      ...request,
      headers: {
        ...(request.body !== undefined
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...(request.headers ?? {}),
      },
    });
    if (response.status >= 200 && response.status < 300) return response;
    const { type, reason } = searchErrorReason(response.body);
    if (response.status === 409) {
      throw new ChangeRefusedError(
        type === 'version_conflict_engine_exception'
          ? 'The document changed (or appeared) since the page read it. Reload it and try again.'
          : reason,
      );
    }
    if (type === 'index_not_found_exception') {
      throw new DatabaseError('database_missing', missing);
    }
    throw httpError(response, reason, missing);
  }

  private async json(
    pool: HttpPool,
    request: Omit<HttpRequest, 'timeoutMs'> & { timeoutMs?: number },
  ): Promise<Record<string, unknown>> {
    return asRecord(jsonBody(await this.call(pool, request), this.label));
  }

  async version(pool: HttpPool): Promise<string> {
    const root = await this.json(pool, { method: 'GET', path: '/' });
    const version = asRecord(root.version);
    const distribution =
      asString(version.distribution) === 'opensearch'
        ? 'OpenSearch'
        : 'Elasticsearch';
    return `${distribution} ${asString(version.number)}`.trim();
  }

  async indices(pool: HttpPool): Promise<SearchTree> {
    const [listed, aliases, cluster] = await Promise.all([
      this.call(pool, {
        method: 'GET',
        path: '/_cat/indices?format=json&bytes=b&expand_wildcards=all&h=health,status,index,pri,rep,docs.count,store.size',
      }),
      this.call(pool, {
        method: 'GET',
        path: '/_cat/aliases?format=json&h=alias,index',
      }).catch(() => undefined),
      this.json(pool, { method: 'GET', path: '/_cluster/health' }).catch(
        (): Record<string, unknown> => ({}),
      ),
    ]);
    const aliasesOf = new Map<string, string[]>();
    const aliasRows = aliases
      ? (jsonBody(aliases, this.label) as unknown[])
      : [];
    for (const raw of Array.isArray(aliasRows) ? aliasRows : []) {
      const row = asRecord(raw);
      const index = asString(row.index);
      aliasesOf.set(index, [...(aliasesOf.get(index) ?? []), asString(row.alias)]);
    }
    const rows = jsonBody(listed, this.label);
    const indices: SearchIndex[] = (Array.isArray(rows) ? rows : [])
      .map((raw) => {
        const row = asRecord(raw);
        const name = asString(row.index);
        return {
          name,
          health: health(row.health),
          status: asString(row.status),
          docs: asNumber(row['docs.count']),
          bytes: asNumber(row['store.size']),
          primaries: asNumber(row.pri),
          replicas: asNumber(row.rep),
          aliases: (aliasesOf.get(name) ?? []).sort(),
          hidden: name.startsWith('.'),
        };
      })
      .sort(
        (a, b) =>
          Number(a.hidden) - Number(b.hidden) || a.name.localeCompare(b.name),
      );
    return { indices, clusterHealth: health(cluster.status) };
  }

  async index(
    pool: HttpPool,
    _ctx: CallContext,
    name: string,
  ): Promise<SearchIndexInfo> {
    const path = indexPath(name);
    const [mapping, settings, count] = await Promise.all([
      this.json(pool, { method: 'GET', path: `/${path}/_mapping` }),
      this.json(pool, { method: 'GET', path: `/${path}/_settings` }).catch(
        (): Record<string, unknown> => ({}),
      ),
      this.json(pool, { method: 'GET', path: `/${path}/_count` }).catch(
        (): Record<string, unknown> => ({}),
      ),
    ]);
    const fields = new Set<string>();
    for (const entry of Object.values(mapping)) {
      const properties = asRecord(asRecord(asRecord(entry).mappings).properties);
      for (const field of mappingFields(properties)) fields.add(field);
    }
    return {
      name,
      docs: asNumber(count.count),
      mapping: JSON.stringify(mapping, null, 2),
      settings: JSON.stringify(settings, null, 2),
      fields: [...fields].sort(),
    };
  }

  private async search(
    pool: HttpPool,
    index: string,
    body: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
    return this.json(pool, {
      method: 'POST',
      // The engine stops the search itself at the limit (and says so).
      path: `/${indexPath(index)}/_search?timeout=${seconds}s`,
      body: JSON.stringify(body),
      timeoutMs: timeoutMs + HEALTH_TIMEOUT_MS,
    });
  }

  async page(
    pool: HttpPool,
    _ctx: CallContext,
    request: SearchPageRequest,
  ): Promise<SearchPage> {
    const from = decodeOffset(request.cursor);
    const text = request.text.trim();
    const result = await this.search(
      pool,
      request.index,
      {
        from,
        size: request.limit,
        seq_no_primary_term: true,
        query:
          text === ''
            ? { match_all: {} }
            : { simple_query_string: { query: text } },
      },
      request.timeoutMs,
    );
    const hits = asRecord(result.hits);
    const list = Array.isArray(hits.hits) ? hits.hits : [];
    const { total, totalExact } = totalOf(hits);
    return {
      hits: list.map(hitOf),
      total,
      totalExact,
      nextCursor: nextOffsetCursor(from, list.length, request.limit, total),
    };
  }

  async query(
    pool: HttpPool,
    _ctx: CallContext,
    request: SearchQueryRequest,
  ): Promise<SearchQueryResult> {
    const body =
      request.body.trim() === ''
        ? {}
        : objectFrom(
            request.body,
            'search body',
            (m) => new SearchRequestError(m),
          );
    const size = asNumber(body.size);
    const capped = {
      ...body,
      seq_no_primary_term: true,
      ...(size === null || size > request.maxHits
        ? { size: Math.min(size ?? request.maxHits, request.maxHits) }
        : {}),
    };
    const result = await this.search(
      pool,
      request.index,
      capped,
      request.timeoutMs,
    );
    const hits = asRecord(result.hits);
    const list = Array.isArray(hits.hits) ? hits.hits : [];
    return {
      hits: list.map(hitOf),
      ...totalOf(hits),
      aggregations:
        result.aggregations === undefined
          ? null
          : JSON.stringify(result.aggregations, null, 2),
      tookMs: asNumber(result.took),
    };
  }

  /** The requests a change makes, in order, with what they show and record. */
  private plan(
    change: SearchChange,
  ): BuiltPreview & { requests: HttpRequest[] } {
    const index = indexPath(change.index);
    const refuse = (m: string) => new ChangeRefusedError(m);
    if (change.index.includes('*') || change.index.includes(',')) {
      throw refuse(
        'Name one index for a change, not a pattern or a list. Each document shows the index it lives in.',
      );
    }
    switch (change.kind) {
      case 'search.replace': {
        const version = parseVersionToken(change.version);
        if (!version) {
          throw refuse(
            "This document's version is missing, so the change can't be checked against it. Reload the page.",
          );
        }
        const document = objectFrom(change.document, 'document', refuse);
        const path = `/${index}/_doc/${docIdPath(change.id)}?if_seq_no=${version.seqNo}&if_primary_term=${version.primaryTerm}&refresh=wait_for`;
        const body = JSON.stringify(document, null, 2);
        return {
          requests: [{ method: 'PUT', path, body, timeoutMs: 0 }],
          statement: `PUT ${path}\n${body}`,
          destructive: false,
          audited: `PUT /${change.index}/_doc/? (replace one document)`,
        };
      }
      case 'search.insert': {
        const document = objectFrom(change.document, 'document', refuse);
        // _create refuses an id that exists: an insert never overwrites.
        const path =
          change.id === ''
            ? `/${index}/_doc?refresh=wait_for`
            : `/${index}/_create/${docIdPath(change.id)}?refresh=wait_for`;
        const body = JSON.stringify(document, null, 2);
        return {
          requests: [
            {
              method: change.id === '' ? 'POST' : 'PUT',
              path,
              body,
              timeoutMs: 0,
            },
          ],
          statement: `${change.id === '' ? 'POST' : 'PUT'} ${path}\n${body}`,
          destructive: false,
          audited: `${change.id === '' ? 'POST' : 'PUT'} /${change.index}/${change.id === '' ? '_doc' : '_create/?'} (insert one document)`,
        };
      }
      case 'search.delete': {
        const unique = new Map(change.documents.map((d) => [d.id, d]));
        if (unique.size === 0 || unique.size > MAX_DOCUMENTS_PER_DELETE) {
          throw refuse(
            `Delete between 1 and ${MAX_DOCUMENTS_PER_DELETE} documents at a time.`,
          );
        }
        const requests: HttpRequest[] = [...unique.values()].map((doc) => {
          const version = parseVersionToken(doc.version);
          const checked = version
            ? `if_seq_no=${version.seqNo}&if_primary_term=${version.primaryTerm}&`
            : '';
          return {
            method: 'DELETE',
            path: `/${index}/_doc/${docIdPath(doc.id)}?${checked}refresh=wait_for`,
            timeoutMs: 0,
          };
        });
        return {
          requests,
          statement: requests.map((r) => `DELETE ${r.path}`).join('\n'),
          destructive: false,
          audited: `DELETE /${change.index}/_doc/? (${requests.length} ${requests.length === 1 ? 'document' : 'documents'})`,
        };
      }
    }
  }

  previewChange(change: SearchChange): BuiltPreview {
    const { statement, destructive, audited } = this.plan(change);
    return { statement, destructive, audited };
  }

  async applyChange(
    pool: HttpPool,
    _ctx: CallContext,
    change: SearchChange,
    timeoutMs: number,
  ): Promise<ChangeResult> {
    const { requests } = this.plan(change);
    let changed = 0;
    // One at a time: a document that changed meanwhile stops the rest.
    for (const request of requests) {
      await this.call(
        pool,
        { ...request, timeoutMs },
        "That document or index doesn't exist any more.",
      );
      changed += 1;
    }
    return { rowsChanged: changed };
  }

  async overview(pool: HttpPool): Promise<EngineOverview> {
    const notes: string[] = [];
    const [versionText, cluster, nodes, tree] = await Promise.all([
      this.version(pool),
      this.json(pool, { method: 'GET', path: '/_cluster/health' }).catch((): Record<string, unknown> => {
        notes.push('Cluster health needs the monitor cluster privilege.');
        return {};
      }),
      this.json(pool, {
        method: 'GET',
        path: '/_nodes/stats/jvm,http',
      }).catch((): Record<string, unknown> => {
        notes.push('Node statistics need the monitor cluster privilege.');
        return {};
      }),
      this.indices(pool).catch((): SearchTree | undefined => {
        notes.push('Index sizes need the monitor privilege on the indices.');
        return undefined;
      }),
    ]);
    let uptimeMs: number | null = null;
    let heap: number | null = null;
    let open: number | null = null;
    for (const raw of Object.values(asRecord(nodes.nodes))) {
      const node = asRecord(raw);
      const jvm = asRecord(node.jvm);
      const up = asNumber(jvm.uptime_in_millis);
      if (up !== null) uptimeMs = Math.max(uptimeMs ?? 0, up);
      const used = asNumber(asRecord(jvm.mem).heap_used_percent);
      if (used !== null) heap = Math.max(heap ?? 0, used);
      const current = asNumber(asRecord(node.http).current_open);
      if (current !== null) open = (open ?? 0) + current;
    }
    const status = health(cluster.status);
    const unassigned = num(cluster.unassigned_shards);
    const nodeCount = num(cluster.number_of_nodes);
    const figures: HealthFigure[] = [
      {
        label: 'Cluster health',
        value: status,
        unit: 'text',
        hint: 'Green: every shard has its copies. Yellow: replicas are missing (normal on one node). Red: some data is not searchable.',
        warn: status === 'red',
      },
      {
        label: 'Unassigned shards',
        value: unassigned,
        unit: 'count',
        hint: 'Shards with no node to live on. On a single node these are the replicas, which have nowhere to go; set replicas to 0 there.',
        warn: unassigned !== null && unassigned > 0 && nodeCount !== 1,
      },
      {
        label: 'JVM heap used (busiest node)',
        value: heap,
        unit: 'percent',
        hint: `Above ${HEAP_WARN_PERCENT}% the engine spends its time collecting garbage and searches stall. Give it more memory or fewer shards.`,
        warn: heap !== null && heap >= HEAP_WARN_PERCENT,
      },
    ];
    return {
      version: versionText,
      uptimeSeconds: uptimeMs === null ? null : Math.round(uptimeMs / 1000),
      databases: (tree?.indices ?? [])
        .filter((index) => !index.hidden)
        .map((index) => ({ name: index.name, bytes: index.bytes })),
      connections: open === null ? null : { used: open, max: null },
      health: figures,
      replication: {
        role: nodeCount === null ? 'unknown' : nodeCount > 1 ? 'primary' : 'standalone',
        detail:
          nodeCount === null
            ? "The login can't read the cluster's health."
            : `${nodeCount} ${nodeCount === 1 ? 'node' : 'nodes'}, ${num(cluster.active_shards) ?? 0} active shards.`,
        replicas: [],
      },
      notes,
    };
  }
}

/** OpenSearch speaks the same REST API: the same adapter, its own name. */
@Injectable()
export class OpensearchEngine extends ElasticsearchEngine {
  override readonly id = 'opensearch' as const;
  override readonly label = 'OpenSearch';
}
