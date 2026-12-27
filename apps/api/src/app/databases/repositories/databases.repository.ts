import type {
  QueryHistoryEntry,
  SavedConnection,
  SavedQuery,
} from '../domain/connection';

/** DI token for DatabasesRepository. */
export const DATABASES_REPOSITORY = Symbol('DATABASES_REPOSITORY');

/** Saved connections, query history and saved queries. */
export interface DatabasesRepository {
  listConnections(serverId: string): SavedConnection[];
  findConnection(id: string): SavedConnection | undefined;
  /** Inserts or replaces by id. */
  saveConnection(connection: SavedConnection): void;
  /** Deletes the connection with its history and saved queries. */
  deleteConnection(id: string): boolean;

  /** Adds an entry and trims the account's history to `keep`. */
  addHistory(entry: Omit<QueryHistoryEntry, 'id'>, keep: number): void;
  /** Newest first. */
  listHistory(
    account: string,
    connectionId: string,
    limit: number,
  ): QueryHistoryEntry[];

  listSavedQueries(account: string, connectionId: string): SavedQuery[];
  saveQuery(query: SavedQuery): void;
  deleteSavedQuery(account: string, id: string): boolean;
}
