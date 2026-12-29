import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HelperRpcError } from '../helper-rpc.errors';
import { openSocketHelperStream } from './socket-helper-stream.provider';

/** Unix socket on Linux/macOS, named pipe on Windows. */
function socketPath(name: string): string {
  const file = `panel-test-stream-${name}-${process.pid}`;
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\${file}`
    : join(tmpdir(), `${file}.sock`);
}

/** A stand-in helper: answers the first line with answer(id), then whatever after(). */
function startFakeHelper(
  path: string,
  answer: (id: string) => string,
  after: (socket: Socket) => void = () => undefined,
) {
  const server = createServer((socket: Socket) => {
    let buffer = '';
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      socket.off('data', onData);
      const { id } = JSON.parse(buffer.slice(0, newline)) as { id: string };
      socket.write(answer(id));
      after(socket);
    };
    socket.on('data', onData);
  });
  return new Promise<Server>((resolve) =>
    server.listen(path, () => resolve(server)),
  );
}

function readAll(socket: Socket, bytes: number): Promise<string> {
  return new Promise((resolve) => {
    let text = '';
    socket.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8');
      if (text.length >= bytes) resolve(text);
    });
    socket.resume();
  });
}

describe('openSocketHelperStream', () => {
  const servers: Server[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));

  it('hands back the result and the stream, bytes right after the answer included', async () => {
    const path = socketPath('ok');
    servers.push(
      await startFakeHelper(
        path,
        (id) => `${JSON.stringify({ id, result: { replayBytes: 3 } })}\nabc`,
        (socket) => socket.write('def'),
      ),
    );
    const stream = await openSocketHelperStream(
      path,
      2_000,
      'terminal.attach',
      { id: 'a'.repeat(32), resumeKey: 'k' },
      't',
    );
    expect(stream.result).toEqual({ replayBytes: 3 });
    await expect(readAll(stream.socket, 6)).resolves.toBe('abcdef');
    stream.socket.destroy();
  });

  it("rejects with the helper's error code", async () => {
    const path = socketPath('err');
    servers.push(
      await startFakeHelper(
        path,
        (id) =>
          `${JSON.stringify({ id, error: { code: 'not_found', message: 'gone' } })}\n`,
      ),
    );
    await expect(
      openSocketHelperStream(
        path,
        2_000,
        'terminal.attach',
        { id: 'a'.repeat(32), resumeKey: 'k' },
        't',
      ),
    ).rejects.toEqual(new HelperRpcError('not_found', 'gone'));
  });

  it('rejects when nothing listens', async () => {
    await expect(
      openSocketHelperStream(
        socketPath('none'),
        2_000,
        'terminal.attach',
        { id: 'a'.repeat(32), resumeKey: 'k' },
        't',
      ),
    ).rejects.toMatchObject({ code: 'unreachable' });
  });
});
