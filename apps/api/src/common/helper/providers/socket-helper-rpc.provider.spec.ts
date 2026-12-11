import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HelperRpcError } from '../helper-rpc.errors';
import { SocketHelperRpcProvider } from './socket-helper-rpc.provider';

interface FakeRequest {
  id: string;
  method: string;
  ticket?: string;
}

/** Unix socket on Linux/macOS, named pipe on Windows. */
function socketPath(name: string): string {
  const file = `panel-test-${name}-${process.pid}`;
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\${file}`
    : join(tmpdir(), `${file}.sock`);
}

/** A stand-in helper that answers each request line with reply(request). */
function startFakeHelper(
  path: string,
  reply: (request: FakeRequest) => string | null,
) {
  const server = createServer((socket: Socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const request = JSON.parse(buffer.slice(0, newline)) as FakeRequest;
        buffer = buffer.slice(newline + 1);
        const answer = reply(request);
        if (answer !== null) socket.write(`${answer}\n`);
        newline = buffer.indexOf('\n');
      }
    });
  });
  return new Promise<Server>((resolve) =>
    server.listen(path, () => resolve(server)),
  );
}

describe('SocketHelperRpcProvider', () => {
  const servers: Server[] = [];
  const clients: SocketHelperRpcProvider[] = [];
  const client = (path: string, timeoutMs = 2_000) => {
    const created = new SocketHelperRpcProvider(path, timeoutMs);
    clients.push(created);
    return created;
  };

  afterEach(() => {
    clients.splice(0).forEach((c) => c.close());
    servers.splice(0).forEach((s) => s.close());
  });

  it('sends calls in order and matches each reply to its call', async () => {
    const path = socketPath('order');
    let count = 0;
    servers.push(
      await startFakeHelper(path, (request) => {
        count += 1;
        return JSON.stringify({
          id: request.id,
          result: { version: '1.2.3', uptimeSeconds: count },
        });
      }),
    );

    const helper = client(path);
    const [first, second] = await Promise.all([
      helper.call('system.ping', {}),
      helper.call('system.ping', {}),
    ]);

    expect(first).toEqual({ version: '1.2.3', uptimeSeconds: 1 });
    expect(second.uptimeSeconds).toBe(2);
  });

  it('passes the ticket and surfaces the helper error code', async () => {
    const path = socketPath('error');
    let seenTicket: string | undefined;
    servers.push(
      await startFakeHelper(path, (request) => {
        seenTicket = request.ticket;
        return JSON.stringify({
          id: request.id,
          error: { code: 'forbidden', message: 'requires role admin' },
        });
      }),
    );

    await expect(
      client(path).call('system.info', {}, 'ticket-1'),
    ).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(seenTicket).toBe('ticket-1');
  });

  it('gives up when the helper does not answer in time', async () => {
    const path = socketPath('slow');
    servers.push(await startFakeHelper(path, () => null));

    await expect(
      client(path, 200).call('system.ping', {}),
    ).rejects.toMatchObject({
      code: 'timeout',
    });
  });

  it('reports unreachable when no helper is listening', async () => {
    const error = await client(socketPath('missing'))
      .call('system.ping', {})
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HelperRpcError);
    expect((error as HelperRpcError).code).toBe('unreachable');
  });
});
