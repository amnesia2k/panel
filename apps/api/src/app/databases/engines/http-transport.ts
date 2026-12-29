import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import {
  CONNECT_TIMEOUT_MS,
  POOL_MAX_CONNECTIONS,
} from '../databases.constants';
import { DatabaseError } from '../domain/database-error';
import type { ConnectionTarget } from './database-engine';

/**
 * The HTTP client the HTTP-speaking engines share (ClickHouse,
 * Elasticsearch/OpenSearch, CouchDB, InfluxDB), on Node's own http and
 * https modules: no dependency.
 *
 * Not the global fetch: the network guard hands over a checked IP address,
 * and the request must go to that address while the TLS certificate is
 * checked against the host's name. fetch can only do that through
 * undici's Agent, which Node doesn't expose without installing undici.
 * node:https takes the address as `host` and the name as `servername`
 * (SNI and the certificate check), so a name can't be re-pointed between
 * the check and the connection (DNS rebinding).
 */

/** An answer bigger than this is refused: one page must never run the API out of memory. */
export const MAX_HTTP_RESPONSE_BYTES = 32 * 1024 * 1024;

export interface HttpRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD';
  /** The path and query string, already encoded. */
  path: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  /** Aborting it stops the request (Cancel). */
  signal?: AbortSignal;
  /**
   * Streams the answer a line at a time instead of keeping it (ClickHouse
   * rows). Return false to stop reading: the connection is closed, which
   * also stops the query on the server.
   */
  onLine?: (line: string) => boolean;
}

export interface HttpResponse {
  status: number;
  /** Only the names in READ_HEADERS; repeated headers joined with ", ". */
  headers: Record<string, string>;
  body: string;
  /** onLine returned false and the rest was not read. */
  stopped: boolean;
}

/** Where to send requests, and how to log in. One per saved connection (the "pool"). */
export class HttpPool {
  private readonly agent: HttpAgent | HttpsAgent;
  readonly tls: boolean;
  /** Host header: the name the person typed, so virtual hosts and proxies route it. */
  readonly hostHeader: string;

  constructor(
    readonly target: ConnectionTarget,
    readonly defaultPort: number,
    /** Sent with every request: the engine's way of logging in. */
    readonly authHeaders: Record<string, string>,
  ) {
    this.tls = target.socket === '' && target.tlsMode !== 'disable';
    const options = {
      keepAlive: true,
      maxSockets: POOL_MAX_CONNECTIONS,
      // An idle panel holds no sockets open for long.
      timeout: CONNECT_TIMEOUT_MS * 6,
    };
    this.agent = this.tls
      ? new HttpsAgent({
          ...options,
          // "require" encrypts without checking the certificate (the
          // connection form warns about it); "verify" checks it against the
          // uploaded CA or the system's.
          rejectUnauthorized: target.tlsMode === 'verify',
          ...(target.caCert !== '' ? { ca: target.caCert } : {}),
          ...(target.servername ? { servername: target.servername } : {}),
        })
      : new HttpAgent(options);
    const name = target.servername ?? target.host;
    const port = target.port || defaultPort;
    const shownName = name.includes(':') ? `[${name}]` : name;
    this.hostHeader =
      target.socket !== '' ? 'localhost' : `${shownName}:${port}`;
  }

  close(): void {
    this.agent.destroy();
  }

  /** Sends one request; HTTP errors are answers (status), network failures throw. */
  send(request: HttpRequest): Promise<HttpResponse> {
    const { target } = this;
    const timeout = AbortSignal.timeout(request.timeoutMs);
    const signal = request.signal
      ? AbortSignal.any([request.signal, timeout])
      : timeout;
    const send = this.tls ? httpsRequest : httpRequest;
    return new Promise<HttpResponse>((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError(timeout));
        return;
      }
      const body =
        request.body === undefined ? undefined : Buffer.from(request.body);
      const req = send({
        agent: this.agent,
        method: request.method,
        path: request.path,
        ...(target.socket !== ''
          ? { socketPath: target.socket }
          : { host: target.host, port: target.port || this.defaultPort }),
        ...(this.tls && target.servername
          ? { servername: target.servername }
          : {}),
        headers: {
          Host: this.hostHeader,
          Accept: 'application/json',
          ...this.authHeaders,
          ...(request.headers ?? {}),
          ...(body ? { 'Content-Length': String(body.length) } : {}),
        },
      });
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        req.destroy();
        reject(error);
      };
      const onAbort = () => fail(abortError(timeout));
      signal.addEventListener('abort', onAbort, { once: true });

      // A host that never answers the connection is "unreachable", not a
      // request that runs out the statement's whole time limit.
      req.on('socket', (socket) => {
        if (!socket.connecting) return;
        const timer = setTimeout(() => {
          fail(
            Object.assign(new Error('connect ETIMEDOUT'), {
              code: 'ETIMEDOUT',
            }),
          );
        }, CONNECT_TIMEOUT_MS);
        timer.unref();
        socket.once('connect', () => clearTimeout(timer));
        socket.once('secureConnect', () => clearTimeout(timer));
        socket.once('close', () => clearTimeout(timer));
      });
      req.on('error', fail);
      req.on('response', (res) => {
        readResponse(res, request.onLine).then(
          (response) => {
            signal.removeEventListener('abort', onAbort);
            if (settled) return;
            settled = true;
            if (response.stopped) req.destroy();
            resolve(response);
          },
          (error: unknown) => {
            signal.removeEventListener('abort', onAbort);
            fail(error instanceof Error ? error : new Error(String(error)));
          },
        );
      });
      req.end(body);
    });
  }
}

/** Timeout or Cancel, as the database error the page shows. */
function abortError(timeout: AbortSignal): DatabaseError {
  return timeout.aborted
    ? new DatabaseError(
        'timeout',
        'The request ran longer than the time limit and was stopped. Narrow it down or raise the limit in the connection settings.',
      )
    : new DatabaseError('cancelled', 'The query was stopped.');
}

/**
 * The only response headers an engine reads. Copying just these, under
 * names from this list, means a remote server never chooses a property
 * name we write (CodeQL: remote property injection). An engine that needs
 * another header adds it here.
 */
const READ_HEADERS = [
  'x-clickhouse-exception-code',
  'x-clickhouse-summary',
  'set-cookie',
  'content-type',
] as const;

/** The headers in READ_HEADERS; repeated ones joined with ", ". */
function headersOf(res: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of READ_HEADERS) {
    // Node lower-cases incoming header names, so the lookup is exact.
    const value = res.headers[name];
    if (value === undefined) continue;
    headers[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return headers;
}

const TOO_BIG = `The answer was larger than ${MAX_HTTP_RESPONSE_BYTES / 1024 / 1024} MB. Ask for less (a smaller size, fewer fields).`;

function readResponse(
  res: IncomingMessage,
  onLine: HttpRequest['onLine'],
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const status = res.statusCode ?? 0;
    const headers = headersOf(res);
    // Error bodies are always kept whole: they say what went wrong.
    const streaming = onLine !== undefined && status >= 200 && status < 300;
    const chunks: Buffer[] = [];
    let bytes = 0;
    let pending = '';
    let done = false;
    const finish = (stopped: boolean) => {
      if (done) return;
      done = true;
      if (streaming && !stopped && pending !== '') onLine(pending);
      resolve({
        status,
        headers,
        body: streaming ? '' : Buffer.concat(chunks).toString('utf8'),
        stopped,
      });
    };
    res.on('data', (chunk: Buffer) => {
      if (done) return;
      bytes += chunk.length;
      if (bytes > MAX_HTTP_RESPONSE_BYTES) {
        done = true;
        res.destroy();
        reject(new DatabaseError('query_failed', TOO_BIG));
        return;
      }
      if (!streaming) {
        chunks.push(chunk);
        return;
      }
      pending += chunk.toString('utf8');
      let newline = pending.indexOf('\n');
      while (newline !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (!onLine(line)) {
          // Settled first: destroying the stream fires 'aborted', which is not an error here.
          finish(true);
          res.destroy();
          return;
        }
        newline = pending.indexOf('\n');
      }
    });
    res.on('end', () => finish(false));
    res.on('error', (error) => {
      if (!done) reject(error);
    });
    res.on('aborted', () => {
      if (!done)
        reject(
          Object.assign(new Error('Connection is closed'), {
            code: 'ECONNRESET',
          }),
        );
    });
  });
}

/** HTTP Basic credentials, or nothing when there is no user. */
export function basicAuth(
  username: string,
  password: string,
): Record<string, string> {
  if (username === '') return {};
  return {
    Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
  };
}

/** The JSON body of an answer, or a query_failed error saying it wasn't JSON. */
export function jsonBody(response: HttpResponse, what: string): unknown {
  try {
    return JSON.parse(response.body) as unknown;
  } catch {
    throw new DatabaseError(
      'query_failed',
      `The ${what} answer wasn't JSON (HTTP ${response.status}). Check the port: it may be another service.`,
    );
  }
}

/**
 * A failed HTTP answer as a database error. 401 is a wrong login, 403 a
 * login without the right (shown as the engine's own words, which name
 * the missing privilege), 404 a missing database or index.
 */
export function httpError(
  response: HttpResponse,
  engineMessage: string,
  missing = "That database doesn't exist on the server.",
): DatabaseError {
  if (response.status === 401) {
    return new DatabaseError(
      'wrong_password',
      'The database refused the login: wrong user name, password or token.',
    );
  }
  if (response.status === 404) return new DatabaseError('database_missing', missing);
  const text = engineMessage.trim() || `HTTP ${response.status}`;
  if (response.status === 403) {
    return new DatabaseError(
      'query_failed',
      `The login may not do that: ${text}`,
    );
  }
  if (response.status === 408 || response.status === 504) {
    return new DatabaseError('timeout', text);
  }
  return new DatabaseError('query_failed', text);
}

/** A record from parsed JSON, or {} for anything else. */
export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** A string from parsed JSON, or ''. */
export function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** A finite number from parsed JSON (or a numeric string), else null. */
export function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
