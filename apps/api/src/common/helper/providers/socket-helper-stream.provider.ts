import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import type { RpcError, RpcMethodName, RpcMethods } from '@panel/protocol';
import { HelperRpcError } from '../helper-rpc.errors';
import type { HelperStream } from '../helper-rpc.interface';

/**
 * The answer line is JSON of a known, small shape (terminal.attach's
 * result). Anything longer before a newline is not the helper talking.
 */
const MAX_ANSWER_BYTES = 64 * 1024;

interface HelperReply {
  id?: string;
  result?: unknown;
  error?: RpcError;
}

/**
 * Opens a fresh helper connection, makes one call on it and, when the
 * helper answers it, hands the connection back as a raw byte stream (the
 * browser terminal: PLAN.md 5.12.5). Bytes that arrived right after the
 * answer line are pushed back onto the socket, so the first ones of the
 * stream are never lost. The socket comes back paused: the caller resumes
 * it once it is ready to pass bytes on.
 */
export function openSocketHelperStream<M extends RpcMethodName>(
  socketPath: string,
  timeoutMs: number,
  method: M,
  params: RpcMethods[M]['params'],
  ticket: string,
): Promise<HelperStream<RpcMethods[M]['result']>> {
  const id = randomUUID();
  const line = `${JSON.stringify({ id, method, params, ticket })}\n`;
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    let buffered = Buffer.alloc(0);
    let settled = false;

    const fail = (error: HelperRpcError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    const timer = setTimeout(
      () =>
        fail(
          new HelperRpcError(
            'timeout',
            `Helper did not answer within ${timeoutMs} ms`,
          ),
        ),
      timeoutMs,
    );

    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const newline = buffered.indexOf(0x0a);
      if (newline < 0) {
        if (buffered.length > MAX_ANSWER_BYTES) {
          fail(new HelperRpcError('internal', 'Helper answer too long'));
        }
        return;
      }
      socket.off('data', onData);
      socket.pause();
      const rest = buffered.subarray(newline + 1);
      let reply: HelperReply;
      try {
        reply = JSON.parse(
          buffered.subarray(0, newline).toString('utf8'),
        ) as HelperReply;
      } catch {
        fail(new HelperRpcError('internal', 'Helper sent invalid JSON'));
        return;
      }
      if (reply.id !== id) {
        fail(new HelperRpcError('internal', 'Helper reply id mismatch'));
        return;
      }
      if (reply.error) {
        fail(new HelperRpcError(reply.error.code, reply.error.message));
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.off('error', onError);
      socket.off('close', onClose);
      if (rest.length > 0) socket.unshift(rest);
      resolve({
        result: reply.result as RpcMethods[M]['result'],
        socket,
      });
    };
    const onError = (error: Error) =>
      fail(
        new HelperRpcError(
          'unreachable',
          `Helper socket error: ${error.message}`,
        ),
      );
    const onClose = () =>
      fail(new HelperRpcError('unreachable', 'Helper connection closed'));

    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
    socket.write(line);
  });
}
