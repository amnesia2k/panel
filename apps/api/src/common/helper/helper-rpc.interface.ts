import type { RpcMethodName, RpcMethods } from '@panel/protocol';

/** DI token for the HelperRpc implementation. */
export const HELPER_RPC = Symbol('HELPER_RPC');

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
