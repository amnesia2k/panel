import type { DatabaseEngine } from './database-engine';
import type { DocumentEngine } from './document-engine';
import type { GraphEngine } from './graph-engine';
import type { KeyValueEngine } from './key-value-engine';
import type { SearchEngine } from './search-engine';
import type { TimeSeriesEngine } from './time-series-engine';

/** Any adapter, of any data model; services narrow it by `model`. */
export type AnyEngine =
  | DatabaseEngine
  | KeyValueEngine
  | DocumentEngine
  | SearchEngine
  | TimeSeriesEngine
  | GraphEngine;

export function isRelational(engine: AnyEngine): engine is DatabaseEngine {
  return engine.model === 'relational';
}

export function isKeyValue(engine: AnyEngine): engine is KeyValueEngine {
  return engine.model === 'key-value';
}

export function isDocument(engine: AnyEngine): engine is DocumentEngine {
  return engine.model === 'document';
}

export function isSearch(engine: AnyEngine): engine is SearchEngine {
  return engine.model === 'search';
}

export function isTimeSeries(engine: AnyEngine): engine is TimeSeriesEngine {
  return engine.model === 'time-series';
}

export function isGraph(engine: AnyEngine): engine is GraphEngine {
  return engine.model === 'graph';
}
