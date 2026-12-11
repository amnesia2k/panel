import type { RpcError } from '@panel/protocol';

/** Why a helper call failed: the helper's own error code, or a transport failure. */
export type HelperRpcErrorCode = RpcError['code'] | 'unreachable';

/** A failed helper call. Services translate the code into an HTTP error. */
export class HelperRpcError extends Error {
  override readonly name = 'HelperRpcError';

  constructor(
    readonly code: HelperRpcErrorCode,
    message: string,
  ) {
    super(message);
  }
}
