import { createHash } from 'node:crypto';
import { HttpException, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ROLES, type Role } from '../../../common/auth/request-session';
import {
  ContainerIdParamDto,
  ContainerLogsQueryDto,
} from '../../docker/dtos/docker.dto';
import { DockerService } from '../../docker/services/docker.service';
import { JournalQueryDto, LogFileQueryDto } from '../../logs/dtos/logs.dto';
import { LogsService } from '../../logs/services/logs.service';
import { JobIdParamDto, JobOutputQueryDto } from '../../setup/dtos/setup.dto';
import { JobsService } from '../../setup/services/jobs.service';
import type { ServerMessage, StreamParams } from '../domain/live-messages';
import {
  LIVE_MAX_STREAMS,
  LIVE_MAX_STREAMS_PER_USER,
  type LiveStreamKind,
} from '../realtime.constants';

/** The socket a stream belongs to, as LiveConnectionsService exposes it. */
export interface StreamOwner {
  username: string;
  role: Role;
  helperTicket: string;
  /** True while the client hasn't read what was sent (slow link, frozen tab). */
  isBackedUp(): boolean;
  send(message: ServerMessage): void;
}

/** What one read of a stream produced. */
interface Tick<S> {
  state: S;
  /** Sent to the client when present; nothing new means nothing sent. */
  data?: unknown;
  /** The stream is finished (a job that ended). */
  done?: boolean;
}

/** One kind of stream: who may open it, how often it reads, and how. */
interface StreamKind<S> {
  minRole: Role;
  intervalMs: number;
  /** The first state from the client's params, or undefined if they're invalid. */
  start(params: StreamParams): Promise<S | undefined>;
  tick(ticket: string, state: S): Promise<Tick<S>>;
}

interface RunningStream {
  owner: StreamOwner;
  id: string;
  timer?: NodeJS.Timeout;
  stopped: boolean;
  /** The last error message sent, so a failing read isn't reported every tick. */
  lastError?: string;
}

/**
 * Streams over the live socket (TODO.md › Phase 5 › Logs): the journal, a
 * log file, a container's logs and stats, and a job's output, pushed to the
 * browser instead of the browser polling the API.
 *
 * Each stream reads through the same service as its REST route, with the
 * owner's helper ticket, so the helper's own checks apply exactly as for a
 * request. The helper answers request by request, so the API still asks it
 * on a timer; what changes is that only new data crosses the network, and
 * nothing is read at all while the client is backed up (backpressure): a
 * cursor isn't moved, so nothing is lost, it arrives once the client
 * catches up.
 */
@Injectable()
export class LiveStreamsService implements OnModuleDestroy {
  private readonly streams = new Set<RunningStream>();
  private readonly kinds: Record<LiveStreamKind, StreamKind<never>>;

  constructor(
    private readonly logs: LogsService,
    private readonly docker: DockerService,
    private readonly jobs: JobsService,
  ) {
    this.kinds = {
      journal: this.journalKind() as StreamKind<never>,
      logFile: this.logFileKind() as StreamKind<never>,
      containerLogs: this.containerLogsKind() as StreamKind<never>,
      containerStats: this.containerStatsKind() as StreamKind<never>,
      job: this.jobKind() as StreamKind<never>,
    };
  }

  onModuleDestroy(): void {
    for (const stream of [...this.streams]) this.stop(stream);
  }

  /** How many streams are running (for tests). */
  get size(): number {
    return this.streams.size;
  }

  async open(
    owner: StreamOwner,
    id: string,
    kindName: LiveStreamKind,
    params: StreamParams,
  ): Promise<void> {
    this.close(owner, id);
    const kind = this.kinds[kindName] as StreamKind<unknown>;
    if (ROLES.indexOf(owner.role) < ROLES.indexOf(kind.minRole)) {
      return owner.send(end(id, 'You need admin rights for this.', 403));
    }
    const problem = this.capacityProblem(owner.username);
    if (problem) return owner.send(end(id, problem, 429));
    const state = await kind.start(params);
    if (state === undefined) {
      return owner.send(end(id, 'Those filters are not valid.', 400));
    }
    const stream: RunningStream = { owner, id, stopped: false };
    this.streams.add(stream);
    void this.run(stream, kind, state);
  }

  close(owner: StreamOwner, id: string): void {
    for (const stream of this.streams) {
      if (stream.owner === owner && stream.id === id) this.stop(stream);
    }
  }

  /** Every stream of a socket that closed or whose session ended. */
  closeAll(owner: StreamOwner): void {
    for (const stream of [...this.streams]) {
      if (stream.owner === owner) this.stop(stream);
    }
  }

  private capacityProblem(username: string): string | undefined {
    if (this.streams.size >= LIVE_MAX_STREAMS) return 'Too many live views open.';
    let mine = 0;
    for (const s of this.streams) if (s.owner.username === username) mine++;
    return mine >= LIVE_MAX_STREAMS_PER_USER
      ? 'Too many live views open for this account.'
      : undefined;
  }

  private stop(stream: RunningStream): void {
    stream.stopped = true;
    clearTimeout(stream.timer);
    this.streams.delete(stream);
  }

  /** One read, then the next after the kind's interval: never two at once. */
  private async run<S>(
    stream: RunningStream,
    kind: StreamKind<S>,
    state: S,
  ): Promise<void> {
    if (stream.stopped) return;
    let next = state;
    if (!stream.owner.isBackedUp()) {
      try {
        const tick = await kind.tick(stream.owner.helperTicket, state);
        if (stream.stopped) return;
        next = tick.state;
        stream.lastError = undefined;
        if (tick.data !== undefined) {
          stream.owner.send({ type: 'stream', id: stream.id, data: tick.data });
        }
        if (tick.done) {
          stream.owner.send(end(stream.id, 'Finished.'));
          return this.stop(stream);
        }
      } catch (error: unknown) {
        if (stream.stopped) return;
        const failure = describe(error);
        // Not allowed, gone or invalid: asking again gives the same answer.
        if (failure.status !== undefined && failure.status < 500) {
          stream.owner.send(end(stream.id, failure.message, failure.status));
          return this.stop(stream);
        }
        if (failure.message !== stream.lastError) {
          stream.lastError = failure.message;
          stream.owner.send({
            type: 'streamError',
            id: stream.id,
            message: failure.message,
          });
        }
      }
    }
    stream.timer = setTimeout(() => void this.run(stream, kind, next), kind.intervalMs);
    stream.timer.unref();
  }

  private journalKind(): StreamKind<JournalQueryDto> {
    return {
      minRole: 'admin',
      intervalMs: 2_000,
      start: (params) => validated(JournalQueryDto, params),
      tick: async (ticket, query) => {
        const page = await this.logs.journal(ticket, query);
        const after = page.cursor ?? query.after;
        const state = Object.assign(new JournalQueryDto(), query, { after });
        return {
          state,
          data: page.entries.length ? page : undefined,
        };
      },
    };
  }

  private logFileKind(): StreamKind<{ query: LogFileQueryDto; digest?: string }> {
    return {
      minRole: 'admin',
      intervalMs: 3_000,
      start: async (params) => {
        const query = await validated(LogFileQueryDto, params);
        return query && { query };
      },
      tick: async (ticket, state) => {
        const file = await this.logs.file(ticket, state.query.path, state.query.lines);
        return changedOnly(state, file, `${file.truncated}\n${file.text}`);
      },
    };
  }

  private containerLogsKind(): StreamKind<{
    id: string;
    lines: number;
    digest?: string;
  }> {
    return {
      minRole: 'admin',
      intervalMs: 3_000,
      start: async ({ id, lines, ...rest }) => {
        if (Object.keys(rest).length) return undefined;
        const container = await validated(ContainerIdParamDto, { id });
        const query = await validated(ContainerLogsQueryDto, lines === undefined ? {} : { lines });
        return container && query && { id: container.id, lines: query.lines };
      },
      tick: async (ticket, state) => {
        const logs = await this.docker.logs(ticket, state.id, state.lines);
        return changedOnly(state, logs, logs.text);
      },
    };
  }

  private containerStatsKind(): StreamKind<true> {
    return {
      // Same as GET /docker/stats: viewers see the containers table too.
      minRole: 'viewer',
      intervalMs: 5_000,
      start: (params) => Promise.resolve(Object.keys(params).length ? undefined : true),
      tick: async (ticket) => ({ state: true, data: await this.docker.stats(ticket) }),
    };
  }

  private jobKind(): StreamKind<{ id: string; after: number; sent: boolean }> {
    return {
      minRole: 'admin',
      intervalMs: 1_000,
      start: async ({ id, after, ...rest }) => {
        if (Object.keys(rest).length) return undefined;
        const job = await validated(JobIdParamDto, { id });
        const query = await validated(JobOutputQueryDto, after === undefined ? {} : { after });
        return job && query && { id: job.id, after: query.after, sent: false };
      },
      tick: async (ticket, state) => {
        const out = await this.jobs.get(ticket, state.id, state.after);
        const running = out.job.state === 'running';
        // The first answer always goes (it carries the job), then only new lines or the end.
        const worthSending = !state.sent || out.lines.length > 0 || !running;
        return {
          state: { id: state.id, after: out.next, sent: true },
          data: worthSending ? out : undefined,
          done: !running,
        };
      },
    };
  }
}

/** A stream end message. */
function end(id: string, reason: string, code?: number): ServerMessage {
  return code === undefined
    ? { type: 'streamEnd', id, reason }
    : { type: 'streamEnd', id, reason, code };
}

/**
 * For kinds that re-read a whole tail (a log file, a container's logs):
 * send it only when it differs from the last one sent. A digest is kept
 * rather than the text, which can be megabytes.
 */
function changedOnly<S extends { digest?: string }>(
  state: S,
  data: unknown,
  text: string,
): Tick<S> {
  const digest = createHash('sha256').update(text).digest('hex');
  if (digest === state.digest) return { state };
  return { state: { ...state, digest }, data };
}

/** The params as a DTO, with the REST route's rules, or undefined. */
async function validated<T extends object>(
  dto: new () => T,
  params: Record<string, unknown>,
): Promise<T | undefined> {
  const instance = plainToInstance(dto, params);
  const errors = await validate(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.length ? undefined : instance;
}

function describe(error: unknown): { message: string; status?: number } {
  if (!(error instanceof HttpException)) return { message: 'Reading failed.' };
  const response = error.getResponse();
  const message =
    typeof response === 'string'
      ? response
      : typeof (response as { message?: unknown }).message === 'string'
        ? (response as { message: string }).message
        : error.message;
  return { message, status: error.getStatus() };
}
