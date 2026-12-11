import { DatabaseSync } from 'node:sqlite';
import type { RpcMethodName, RpcMethods } from '@panel/protocol';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import type { HelperRpc } from '../../../common/helper/helper-rpc.interface';
import type { PanelConfig } from '../../../config/panel-config.validation';
import { migrate } from '../../../db/database';
import { MIGRATIONS } from '../../../db/migrations';
import { SqliteSessionsRepository } from '../repositories/sqlite-sessions.repository';

type Handler = (params: unknown, ticket?: string) => unknown;

/** A helper double: each method answers from a handler, or throws. */
export class FakeHelper implements HelperRpc {
  readonly calls: {
    method: RpcMethodName;
    params: unknown;
    ticket?: string;
  }[] = [];
  private readonly handlers = new Map<RpcMethodName, Handler>();

  on<M extends RpcMethodName>(
    method: M,
    handler: (
      params: RpcMethods[M]['params'],
      ticket?: string,
    ) => RpcMethods[M]['result'],
  ): this {
    this.handlers.set(method, handler as Handler);
    return this;
  }

  fail(
    method: RpcMethodName,
    code: HelperRpcError['code'],
    message = 'failed',
  ): this {
    this.handlers.set(method, () => {
      throw new HelperRpcError(code, message);
    });
    return this;
  }

  call<M extends RpcMethodName>(
    method: M,
    params: RpcMethods[M]['params'],
    ticket?: string,
  ): Promise<RpcMethods[M]['result']> {
    this.calls.push({ method, params, ticket });
    const handler = this.handlers.get(method);
    if (!handler)
      return Promise.reject(new HelperRpcError('unknown_method', method));
    try {
      return Promise.resolve(
        handler(params, ticket) as RpcMethods[M]['result'],
      );
    } catch (error: unknown) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  close(): void {}
}

/** A sessions repository over an in-memory database with the real schema. */
export function memoryRepository(): SqliteSessionsRepository {
  const db = new DatabaseSync(':memory:');
  migrate(db, MIGRATIONS);
  return new SqliteSessionsRepository(db);
}

export const TEST_CONFIG = {
  tls: { insecure_http: false },
} as PanelConfig;
