import type { DatabaseEngine } from './database-engine';
import type { DocumentEngine } from './document-engine';
import type { KeyValueEngine } from './key-value-engine';

/** Any adapter, of any data model; services narrow it by `model`. */
export type AnyEngine = DatabaseEngine | KeyValueEngine | DocumentEngine;

export function isRelational(engine: AnyEngine): engine is DatabaseEngine {
  return engine.model === 'relational';
}

export function isKeyValue(engine: AnyEngine): engine is KeyValueEngine {
  return engine.model === 'key-value';
}

export function isDocument(engine: AnyEngine): engine is DocumentEngine {
  return engine.model === 'document';
}
