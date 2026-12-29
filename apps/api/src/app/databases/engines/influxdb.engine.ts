import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CellCollector } from '../domain/cells';
import { DatabaseError } from '../domain/database-error';
import {
  checkLineProtocol,
  checkRfc3339,
  classifyTimeRangeDelete,
  FluxCsvReader,
  fluxString,
  fluxWriteReason,
  InfluxQueryError,
  influxqlWriteReason,
} from '../domain/influx';
import type { BuiltPreview, ChangeResult } from './data-change';
import type { CallContext, ConnectionTarget } from './database-engine';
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
  type HttpResponse,
} from './http-transport';
import type {
  TimeSeriesEngine,
  TsChange,
  TsLatestRequest,
  TsMeasurementInfo,
  TsQueryRequest,
  TsTable,
  TsTree,
} from './time-series-engine';

/** InfluxDB 2's session cookie, set by /api/v2/signin. */
const SESSION_COOKIE = 'influxdb-oss-session';
/** Buckets listed at most (one page of the API). */
const BUCKETS_LISTED = 100;
/** Measurements listed at most. */
const MEASUREMENTS_LISTED = 1_000;
/** How far back the measurement list and field keys look (schema functions default to 30 days). */
const SCHEMA_RANGE = '-30d';

export interface InfluxPool {
  http: HttpPool;
  /** The organisation the connection names ('' for the login's first). */
  org: string;
  /** Logs in with a user name and password (a session) rather than a token. */
  username: string;
  password: string;
  /** The session cookie, once signed in. */
  cookie: string;
  signingIn: Promise<void> | null;
}

/**
 * InfluxDB 2 through its REST API, no client library, on the time-series
 * screens. Logs in with an API token (the password, no user name) or a
 * user name and password (a session, as the web UI does). The connection's
 * "database" is the organisation.
 *
 * Read-only is the token's own scope where the panel's read-only account
 * made it; on top of that, a read-only connection refuses Flux that imports
 * a package able to write or reach other systems, or calls to(), and
 * InfluxQL other than SELECT (without INTO), SHOW and EXPLAIN
 * (domain/influx.ts). InfluxDB 3's SQL is not covered yet.
 */
@Injectable()
export class InfluxdbEngine implements TimeSeriesEngine<InfluxPool> {
  readonly id = 'influxdb' as const;
  readonly label = 'InfluxDB';
  readonly model = 'time-series' as const;
  readonly defaultPort = 8086;
  readonly capabilities = {
    schemas: false,
    poolPerDatabase: false,
    cancel: true,
    explain: false,
    listDatabases: false,
    languages: ['flux', 'influxql'],
  };

  private readonly running = new Map<string, AbortController>();

  open(target: ConnectionTarget): Promise<InfluxPool> {
    const token: Record<string, string> =
      target.username === '' && target.password !== ''
        ? { Authorization: `Token ${target.password}` }
        : {};
    return Promise.resolve({
      http: new HttpPool(target, this.defaultPort, token),
      org: target.database,
      username: target.username,
      password: target.password,
      cookie: '',
      signingIn: null,
    });
  }

  close(pool: InfluxPool): Promise<void> {
    pool.http.close();
    return Promise.resolve();
  }

  /** Signs in once per pool (concurrent requests share it). */
  private async signIn(pool: InfluxPool): Promise<void> {
    pool.signingIn ??= (async () => {
      const response = await pool.http.send({
        method: 'POST',
        path: '/api/v2/signin',
        headers: basicAuth(pool.username, pool.password),
        timeoutMs: HEALTH_TIMEOUT_MS,
      });
      if (response.status === 401 || response.status === 403) {
        throw new DatabaseError(
          'wrong_password',
          'The database refused the login: wrong user name or password.',
        );
      }
      if (response.status >= 300) throw httpError(response, errorText(response));
      const cookie = (response.headers['set-cookie'] ?? '')
        .split(/,(?=\s*[A-Za-z0-9_-]+=)/)
        .map((part) => part.trim().split(';')[0] ?? '')
        .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
      if (!cookie) {
        throw new DatabaseError(
          'query_failed',
          "InfluxDB didn't open a session. Use an API token instead: leave the user empty and paste the token as the password.",
        );
      }
      pool.cookie = cookie;
    })().finally(() => {
      pool.signingIn = null;
    });
    return pool.signingIn;
  }

  /** Sends a request with the login; a session that expired is renewed once. */
  private async call(
    pool: InfluxPool,
    request: HttpRequest,
    retried = false,
  ): Promise<HttpResponse> {
    if (pool.username !== '' && pool.cookie === '') await this.signIn(pool);
    const response = await pool.http.send({
      ...request,
      headers: {
        ...(request.headers ?? {}),
        ...(pool.cookie !== '' ? { Cookie: pool.cookie } : {}),
      },
    });
    if (response.status === 401 && pool.username !== '' && !retried) {
      pool.cookie = '';
      return this.call(pool, request, true);
    }
    if (response.status >= 200 && response.status < 300) return response;
    throw httpError(response, errorText(response), "That bucket or organisation doesn't exist.");
  }

  private async json(pool: InfluxPool, path: string): Promise<Record<string, unknown>> {
    return asRecord(
      jsonBody(
        await this.call(pool, { method: 'GET', path, timeoutMs: HEALTH_TIMEOUT_MS }),
        'InfluxDB',
      ),
    );
  }

  /** The organisation to work in: the connection's, or the login's first. */
  private async orgName(pool: InfluxPool): Promise<string> {
    if (pool.org !== '') return pool.org;
    const orgs = await this.json(pool, '/api/v2/orgs?limit=1');
    const first = Array.isArray(orgs.orgs) ? asRecord(orgs.orgs[0]) : {};
    const name = asString(first.name);
    if (name === '') {
      throw new DatabaseError(
        'database_missing',
        'This login sees no organisation. Name one in the connection (the "Organisation" field).',
      );
    }
    pool.org = name;
    return name;
  }

  async version(pool: InfluxPool): Promise<string> {
    // /health answers without a login, so the organisation check proves the login works.
    const health = await this.json(pool, '/health');
    await this.orgName(pool);
    return `InfluxDB ${asString(health.version)}`.trim();
  }

  async tree(pool: InfluxPool): Promise<TsTree> {
    const org = await this.orgName(pool);
    const listed = await this.json(
      pool,
      `/api/v2/buckets?org=${encodeURIComponent(org)}&limit=${BUCKETS_LISTED}`,
    );
    const buckets = (Array.isArray(listed.buckets) ? listed.buckets : [])
      .map((raw) => {
        const bucket = asRecord(raw);
        const rule = Array.isArray(bucket.retentionRules)
          ? asRecord(bucket.retentionRules[0])
          : {};
        const every = asNumber(rule.everySeconds);
        return {
          name: asString(bucket.name),
          retentionSeconds: every === null || every === 0 ? null : every,
          system: asString(bucket.type) === 'system',
        };
      })
      .sort(
        (a, b) =>
          Number(a.system) - Number(b.system) || a.name.localeCompare(b.name),
      );
    return { org, buckets };
  }

  /** Runs Flux and reads its annotated CSV into one table. */
  private async flux(
    pool: InfluxPool,
    text: string,
    maxRows: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<TsTable> {
    const org = await this.orgName(pool);
    const reader = new FluxCsvReader(maxRows);
    let failure: Error | undefined;
    await this.call(pool, {
      method: 'POST',
      path: `/api/v2/query?org=${encodeURIComponent(org)}`,
      headers: { 'Content-Type': 'application/json', Accept: 'application/csv' },
      body: JSON.stringify({
        query: text,
        type: 'flux',
        dialect: {
          header: true,
          annotations: ['datatype', 'group', 'default'],
          delimiter: ',',
          dateTimeFormat: 'RFC3339',
        },
      }),
      timeoutMs,
      ...(signal ? { signal } : {}),
      onLine: (line) => {
        try {
          return reader.line(line);
        } catch (error) {
          failure =
            error instanceof Error ? error : new Error('Unreadable answer');
          return false;
        }
      },
    });
    if (failure) {
      throw failure instanceof InfluxQueryError
        ? new DatabaseError('query_failed', failure.message)
        : failure;
    }
    const collector = new CellCollector();
    for (const row of reader.rows) collector.add(row);
    return {
      columns: reader.columns,
      rows: collector.rows,
      truncated: collector.truncated,
      hasMore: reader.hasMore,
    };
  }

  /** The _value column of a schema function's answer. */
  private async values(pool: InfluxPool, text: string): Promise<string[]> {
    const table = await this.flux(
      pool,
      text,
      MEASUREMENTS_LISTED,
      HEALTH_TIMEOUT_MS,
    );
    const at = table.columns.indexOf('_value');
    return [
      ...new Set(table.rows.map((row) => String(row[at] ?? ''))),
    ].filter(Boolean);
  }

  async measurements(
    pool: InfluxPool,
    _ctx: CallContext,
    bucket: string,
  ): Promise<string[]> {
    return (
      await this.values(
        pool,
        `import "influxdata/influxdb/schema"\nschema.measurements(bucket: ${fluxString(bucket)}, start: ${SCHEMA_RANGE})`,
      )
    ).sort();
  }

  async measurement(
    pool: InfluxPool,
    _ctx: CallContext,
    bucket: string,
    measurement: string,
  ): Promise<TsMeasurementInfo> {
    const args = `bucket: ${fluxString(bucket)}, measurement: ${fluxString(measurement)}, start: ${SCHEMA_RANGE}`;
    const [fields, tags] = await Promise.all([
      this.values(
        pool,
        `import "influxdata/influxdb/schema"\nschema.measurementFieldKeys(${args})`,
      ),
      this.values(
        pool,
        `import "influxdata/influxdb/schema"\nschema.measurementTagKeys(${args})`,
      ),
    ]);
    return {
      bucket,
      measurement,
      fields: fields.sort(),
      // _start, _stop, _field and _measurement are InfluxDB's, not the data's tags.
      tags: tags.filter((tag) => !tag.startsWith('_')).sort(),
    };
  }

  async latest(
    pool: InfluxPool,
    _ctx: CallContext,
    request: TsLatestRequest,
  ): Promise<TsTable> {
    const text = [
      `from(bucket: ${fluxString(request.bucket)})`,
      `  |> range(start: -${Math.max(1, Math.floor(request.rangeSeconds))}s)`,
      `  |> filter(fn: (r) => r._measurement == ${fluxString(request.measurement)})`,
      // One table, newest first: the latest points across every series.
      '  |> group()',
      '  |> sort(columns: ["_time"], desc: true)',
      `  |> limit(n: ${Math.max(1, Math.floor(request.limit))})`,
    ].join('\n');
    return this.flux(pool, text, request.limit, request.timeoutMs);
  }

  async query(
    pool: InfluxPool,
    _ctx: CallContext,
    request: TsQueryRequest,
  ): Promise<TsTable> {
    if (request.readOnly) {
      const reason =
        request.language === 'flux'
          ? fluxWriteReason(request.text)
          : influxqlWriteReason(request.text);
      if (reason) throw new DatabaseError('read_only', reason);
    }
    const queryId = request.queryId ?? randomUUID();
    const stop = new AbortController();
    this.running.set(queryId, stop);
    try {
      if (request.language === 'flux') {
        return await this.flux(
          pool,
          request.text,
          request.maxRows,
          request.timeoutMs,
          stop.signal,
        );
      }
      return await this.influxql(pool, request, stop.signal);
    } finally {
      this.running.delete(queryId);
    }
  }

  /** InfluxQL through the 1.x compatibility API, the bucket as its database. */
  private async influxql(
    pool: InfluxPool,
    request: TsQueryRequest,
    signal: AbortSignal,
  ): Promise<TsTable> {
    if (request.bucket === '') {
      throw new DatabaseError(
        'query_failed',
        'Pick a bucket: InfluxQL runs against one (its database).',
      );
    }
    const form = new URLSearchParams({
      db: request.bucket,
      q: request.text,
      epoch: 'ms',
    });
    const response = await this.call(pool, {
      method: 'POST',
      path: '/query',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      timeoutMs: request.timeoutMs,
      signal,
    });
    const results = asRecord(jsonBody(response, 'InfluxDB')).results;
    const columns: string[] = [];
    const raw: Array<Record<string, unknown>> = [];
    for (const result of Array.isArray(results) ? results : []) {
      const record = asRecord(result);
      if (asString(record.error) !== '') {
        throw new DatabaseError('query_failed', asString(record.error));
      }
      for (const seriesRaw of Array.isArray(record.series) ? record.series : []) {
        const series = asRecord(seriesRaw);
        const tags = asRecord(series.tags);
        const names = Array.isArray(series.columns) ? series.columns.map(String) : [];
        for (const name of ['name', ...Object.keys(tags), ...names])
          if (!columns.includes(name)) columns.push(name);
        for (const values of Array.isArray(series.values) ? series.values : []) {
          const row: Record<string, unknown> = { name: series.name, ...tags };
          (Array.isArray(values) ? values : []).forEach((value, i) => {
            const name = names[i];
            if (name !== undefined) row[name] = value;
          });
          raw.push(row);
        }
      }
    }
    const collector = new CellCollector();
    for (const row of raw.slice(0, request.maxRows)) {
      collector.add(
        columns.map((name) => {
          const value = row[name];
          // epoch=ms: times as RFC 3339, the same as Flux's, for the table and the chart.
          return name === 'time' && typeof value === 'number'
            ? new Date(value).toISOString()
            : value;
        }),
      );
    }
    return {
      columns,
      rows: collector.rows,
      truncated: collector.truncated,
      hasMore: raw.length > request.maxRows,
    };
  }

  /** Closing the request stops the query: InfluxDB cancels it when the client goes. */
  cancel(queryId: string): boolean {
    const stop = this.running.get(queryId);
    if (!stop) return false;
    stop.abort();
    return true;
  }

  private plan(change: TsChange): BuiltPreview & { request: (org: string) => HttpRequest } {
    const refuse = (error: unknown): never => {
      throw new InfluxQueryError((error as Error).message);
    };
    if (change.bucket === '') refuse(new Error('Pick a bucket.'));
    if (change.kind === 'points.write') {
      let points = 0;
      try {
        points = checkLineProtocol(change.lines);
      } catch (error) {
        refuse(error);
      }
      const query = (org: string) =>
        new URLSearchParams({ org, bucket: change.bucket, precision: change.precision }).toString();
      return {
        statement: `POST /api/v2/write?bucket=${change.bucket}&precision=${change.precision}\n${change.lines.trim()}`,
        destructive: false,
        audited: `write ${points} ${points === 1 ? 'point' : 'points'} to ${change.bucket}`,
        request: (org) => ({
          method: 'POST',
          path: `/api/v2/write?${query(org)}`,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          body: change.lines.trim(),
          timeoutMs: 0,
        }),
      };
    }
    try {
      checkRfc3339(change.start, 'start');
      checkRfc3339(change.stop, 'stop');
    } catch (error) {
      refuse(error);
    }
    if (Date.parse(change.start) >= Date.parse(change.stop))
      refuse(new Error('The start time must be before the stop time.'));
    const body = JSON.stringify(
      {
        start: change.start,
        stop: change.stop,
        ...(change.predicate.trim() !== '' ? { predicate: change.predicate.trim() } : {}),
      },
      null,
      2,
    );
    const classification = classifyTimeRangeDelete(change.predicate);
    return {
      statement: `POST /api/v2/delete?bucket=${change.bucket}\n${body}`,
      destructive: classification.destructive,
      ...(classification.reason ? { reason: classification.reason } : {}),
      audited: `delete points in ${change.bucket} from ${change.start} to ${change.stop}${change.predicate.trim() !== '' ? ' where ?' : ''}`,
      request: (org) => ({
        method: 'POST',
        path: `/api/v2/delete?${new URLSearchParams({ org, bucket: change.bucket }).toString()}`,
        headers: { 'Content-Type': 'application/json' },
        body,
        timeoutMs: 0,
      }),
    };
  }

  previewChange(change: TsChange): BuiltPreview {
    const { statement, destructive, reason, audited } = this.plan(change);
    return { statement, destructive, audited, ...(reason ? { reason } : {}) };
  }

  async applyChange(
    pool: InfluxPool,
    _ctx: CallContext,
    change: TsChange,
    timeoutMs: number,
  ): Promise<ChangeResult> {
    const plan = this.plan(change);
    const org = await this.orgName(pool);
    await this.call(pool, { ...plan.request(org), timeoutMs });
    return {
      rowsChanged:
        change.kind === 'points.write' ? checkLineProtocol(change.lines) : 0,
    };
  }

  async overview(pool: InfluxPool): Promise<EngineOverview> {
    const notes: string[] = [];
    const health = await this.json(pool, '/health');
    const [tree, metrics] = await Promise.all([
      this.tree(pool).catch(() => {
        notes.push('Buckets need read access to the organisation.');
        return undefined;
      }),
      this.call(pool, { method: 'GET', path: '/metrics', timeoutMs: HEALTH_TIMEOUT_MS })
        .then((r) => r.body)
        .catch(() => {
          notes.push('Uptime and memory come from /metrics, which this server keeps closed.');
          return '';
        }),
    ]);
    const metric = (name: string) => {
      const match = new RegExp(`^${name}(?:\\{[^}]*\\})?\\s+([0-9.eE+-]+)`, 'm').exec(metrics);
      return match?.[1] ? num(match[1]) : null;
    };
    const status = asString(health.status) || 'unknown';
    return {
      version: `InfluxDB ${asString(health.version)}`.trim(),
      uptimeSeconds: metric('influxdb_uptime_seconds'),
      databases: (tree?.buckets ?? [])
        .filter((bucket) => !bucket.system)
        .map((bucket) => ({ name: bucket.name, bytes: null })),
      connections: null,
      health: [
        {
          label: 'Health check',
          value: status,
          unit: 'text',
          hint: 'pass when InfluxDB is ready to read and write.',
          warn: status !== 'pass',
        },
        {
          label: 'Heap in use',
          value: metric('go_memstats_heap_inuse_bytes'),
          unit: 'bytes',
          hint: 'Memory the server holds for its data. It grows with the number of series (each tag value makes more); a steady climb means tags with too many values.',
          warn: false,
        },
      ],
      replication: {
        role: 'standalone',
        detail: 'InfluxDB 2 open source runs as one server.',
        replicas: [],
      },
      notes,
    };
  }
}

/** InfluxDB's own sentence from an error answer ({"message": ...}). */
function errorText(response: HttpResponse): string {
  try {
    const body = asRecord(JSON.parse(response.body));
    return asString(body.message) || asString(body.error) || asString(body.code);
  } catch {
    return response.body.trim().slice(0, 300);
  }
}
