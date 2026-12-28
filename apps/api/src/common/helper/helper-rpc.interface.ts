import type { Socket } from 'node:net';
import type { RpcMethodName, RpcMethods } from '@panel/protocol';

/** DI token for the HelperRpc implementation. */
export const HELPER_RPC = Symbol('HELPER_RPC');

/**
 * DI token for a function that opens a new, separate helper connection.
 * The shared one answers calls in order, so a long poll on it (the code
 * editor's language server stream) would hold up every other request.
 */
export const HELPER_RPC_CONNECT = Symbol('HELPER_RPC_CONNECT');
export type HelperRpcConnect = () => HelperRpc;

/**
 * How the API asks panel-helper (root) to do something. Services depend on
 * this interface only, so tests pass a fake and nothing else knows there is
 * a Unix socket underneath.
 */
export interface HelperRpc {
  /** Calls one declared helper method. Rejects with HelperRpcError. */
  call<M extends RpcMethodName>(
    method: M,
    params: RpcMethods[M]['params'],
    ticket?: string,
  ): Promise<RpcMethods[M]['result']>;

  /** Closes the connection and fails anything still queued. */
  close(): void;
}

/**
 * DI token for opening a raw byte stream to the helper: one call on a
 * fresh connection, after whose answer the connection carries bytes
 * (terminal.attach, the browser terminal).
 */
export const HELPER_STREAM_CONNECT = Symbol('HELPER_STREAM_CONNECT');

/** An answered call whose connection now carries raw bytes, paused. */
export interface HelperStream<R> {
  result: R;
  socket: Socket;
}

export type HelperStreamConnect = <M extends RpcMethodName>(
  method: M,
  params: RpcMethods[M]['params'],
  ticket: string,
) => Promise<HelperStream<RpcMethods[M]['result']>>;
