import { HttpException, HttpStatus } from '@nestjs/common';
import type { Role } from '../../../common/auth/request-session';
import type { DockerService } from '../../docker/services/docker.service';
import type { LogsService } from '../../logs/services/logs.service';
import type { JobsService } from '../../setup/services/jobs.service';
import type { ServerMessage } from '../domain/live-messages';
import { LIVE_MAX_STREAMS_PER_USER } from '../realtime.constants';
import { LiveStreamsService, type StreamOwner } from './live-streams.service';

function owner(role: Role = 'admin', username = 'ada') {
  const sent: ServerMessage[] = [];
  let backedUp = false;
  const o: StreamOwner = {
    username,
    role,
    helperTicket: 'ticket',
    isBackedUp: () => backedUp,
    send: (m) => sent.push(m),
  };
  return {
    o,
    sent,
    setBackedUp: (v: boolean) => {
      backedUp = v;
    },
  };
}

function setup() {
  const logs = {
    journal: jest.fn(),
    file: jest.fn(),
  };
  const docker = { logs: jest.fn(), stats: jest.fn() };
  const jobs = { get: jest.fn() };
  const service = new LiveStreamsService(
    logs as unknown as LogsService,
    docker as unknown as DockerService,
    jobs as unknown as JobsService,
  );
  return { service, logs, docker, jobs };
}

/** Lets the stream's first read (a resolved promise) finish. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('LiveStreamsService', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate'] }));
  afterEach(() => jest.useRealTimers());

  it('follows the journal from the cursor, sending only new lines', async () => {
    const { service, logs } = setup();
    const { o, sent } = owner();
    logs.journal
      .mockResolvedValueOnce({ entries: [{ message: 'a' }], cursor: 'c1' })
      .mockResolvedValueOnce({ entries: [], cursor: 'c1' })
      .mockResolvedValueOnce({ entries: [{ message: 'b' }], cursor: 'c2' });
    await service.open(o, 'j', 'journal', { unit: 'nginx', after: 'c0' });
    await flush();
    const calls = logs.journal.mock.calls as [string, Record<string, unknown>][];
    expect(calls[0]?.[1]).toMatchObject({ unit: 'nginx', after: 'c0' });
    jest.advanceTimersByTime(2_000);
    await flush();
    jest.advanceTimersByTime(2_000);
    await flush();
    expect(calls[2]?.[1]).toMatchObject({ after: 'c1' });
    expect(sent.map((m) => m.type)).toEqual(['stream', 'stream']);
    service.closeAll(o);
    expect(service.size).toBe(0);
  });

  it('reads nothing while the client is backed up, so the cursor keeps its place', async () => {
    const { service, logs } = setup();
    const { o, setBackedUp } = owner();
    setBackedUp(true);
    await service.open(o, 'j', 'journal', {});
    await flush();
    expect(logs.journal).not.toHaveBeenCalled();
    setBackedUp(false);
    logs.journal.mockResolvedValue({ entries: [], cursor: 'c' });
    jest.advanceTimersByTime(2_000);
    await flush();
    expect(logs.journal).toHaveBeenCalledTimes(1);
    service.closeAll(o);
  });

  it('sends a log file again only when it changed', async () => {
    const { service, logs } = setup();
    const { o, sent } = owner();
    logs.file.mockResolvedValue({ text: 'same', truncated: false });
    await service.open(o, 'f', 'logFile', { path: '/var/log/syslog', lines: 100 });
    await flush();
    jest.advanceTimersByTime(3_000);
    await flush();
    expect(logs.file).toHaveBeenCalledTimes(2);
    expect(sent).toHaveLength(1);
    service.closeAll(o);
  });

  it('ends a job stream when the job finishes', async () => {
    const { service, jobs } = setup();
    const { o, sent } = owner();
    jobs.get
      .mockResolvedValueOnce({ job: { state: 'running' }, lines: [], next: 0 })
      .mockResolvedValueOnce({ job: { state: 'done' }, lines: [{ seq: 1 }], next: 1 });
    await service.open(o, 'job', 'job', { id: '20261225-101500-abc123' });
    await flush();
    jest.advanceTimersByTime(1_000);
    await flush();
    expect(sent.map((m) => m.type)).toEqual(['stream', 'stream', 'streamEnd']);
    expect(service.size).toBe(0);
  });

  it('refuses viewers admin-only streams, bad filters and too many streams', async () => {
    const { service, docker } = setup();
    docker.stats.mockResolvedValue({ stats: [] });
    const viewer = owner('viewer');
    await service.open(viewer.o, 'j', 'journal', {});
    expect(viewer.sent[0]).toMatchObject({ type: 'streamEnd', code: 403 });

    const admin = owner();
    await service.open(admin.o, 'f', 'logFile', { path: 'relative' });
    expect(admin.sent[0]).toMatchObject({ type: 'streamEnd', code: 400 });
    await service.open(admin.o, 'f', 'logFile', { path: '/x', extra: 1 });
    expect(admin.sent[1]).toMatchObject({ type: 'streamEnd', code: 400 });

    for (let i = 0; i < LIVE_MAX_STREAMS_PER_USER; i++) {
      await service.open(admin.o, `s${i}`, 'containerStats', {});
    }
    await service.open(admin.o, 'one-more', 'containerStats', {});
    expect(admin.sent).toContainEqual(
      expect.objectContaining({ id: 'one-more', type: 'streamEnd', code: 429 }),
    );
    service.closeAll(admin.o);
  });

  it('stops on a refusal but keeps trying after a helper failure', async () => {
    const { service, docker } = setup();
    const { o, sent } = owner();
    docker.logs
      .mockRejectedValueOnce(new HttpException('Helper down', HttpStatus.BAD_GATEWAY))
      .mockRejectedValueOnce(new HttpException('No such container', HttpStatus.NOT_FOUND));
    await service.open(o, 'c', 'containerLogs', { id: 'abc123', lines: 100 });
    await flush();
    expect(sent[0]).toMatchObject({ type: 'streamError', message: 'Helper down' });
    expect(service.size).toBe(1);
    jest.advanceTimersByTime(3_000);
    await flush();
    expect(sent[1]).toMatchObject({ type: 'streamEnd', code: 404 });
    expect(service.size).toBe(0);
  });
});
