import { z } from "zod";
import { cellSchema } from "./databases-contracts";

// Search engines (Elasticsearch, OpenSearch), 7.5. Documents arrive as JSON text.

const indexHealthSchema = z.enum(["green", "yellow", "red", "unknown"]);
export type IndexHealth = z.infer<typeof indexHealthSchema>;

export const searchTreeSchema = z.object({
  indices: z.array(
    z.object({
      name: z.string(),
      health: indexHealthSchema,
      status: z.string(),
      docs: z.number().nullable(),
      bytes: z.number().nullable(),
      primaries: z.number().nullable(),
      replicas: z.number().nullable(),
      aliases: z.array(z.string()),
      hidden: z.boolean(),
    }),
  ),
  clusterHealth: indexHealthSchema,
});
export type SearchTree = z.infer<typeof searchTreeSchema>;
export type SearchIndex = SearchTree["indices"][number];

export const searchIndexInfoSchema = z.object({
  name: z.string(),
  docs: z.number().nullable(),
  mapping: z.string(),
  settings: z.string(),
  fields: z.array(z.string()),
});
export type SearchIndexInfo = z.infer<typeof searchIndexInfoSchema>;

const searchHitSchema = z.object({
  id: z.string(),
  index: z.string(),
  score: z.number().nullable(),
  json: z.string(),
  truncated: z.boolean(),
  /** "seq_no:primary_term": a change is refused if the document moved on since. */
  version: z.string(),
});
export type SearchHit = z.infer<typeof searchHitSchema>;

export const searchPageSchema = z.object({
  hits: z.array(searchHitSchema),
  total: z.number().nullable(),
  totalExact: z.boolean(),
  nextCursor: z.string().nullable(),
});
export type SearchPage = z.infer<typeof searchPageSchema>;

export const searchQueryRunSchema = z.object({
  hits: z.array(searchHitSchema),
  total: z.number().nullable(),
  totalExact: z.boolean(),
  aggregations: z.string().nullable(),
  tookMs: z.number().nullable(),
  durationMs: z.number(),
});
export type SearchQueryRun = z.infer<typeof searchQueryRunSchema>;

/** A change to search documents (POST .../search/changes). documentJson: the API lets that field hold markup. */
export type SearchChangeRequest = { index: string } & (
  | { kind: "search.replace"; documentId: string; version: string; documentJson: string }
  | { kind: "search.insert"; documentId: string; documentJson: string }
  | { kind: "search.delete"; documents: { id: string; version: string }[] }
);

// Time-series databases (InfluxDB 2), 7.5.

export const tsTreeSchema = z.object({
  org: z.string(),
  buckets: z.array(z.object({ name: z.string(), retentionSeconds: z.number().nullable(), system: z.boolean() })),
});
export type TsTree = z.infer<typeof tsTreeSchema>;

export const tsMeasurementsSchema = z.array(z.string());

export const tsMeasurementSchema = z.object({
  bucket: z.string(),
  measurement: z.string(),
  fields: z.array(z.string()),
  tags: z.array(z.string()),
});
export type TsMeasurementInfo = z.infer<typeof tsMeasurementSchema>;

const tsTableShape = {
  columns: z.array(z.string()),
  rows: z.array(z.array(cellSchema)),
  truncated: z.array(z.tuple([z.number(), z.number()])),
  hasMore: z.boolean(),
};

export const tsTableSchema = z.object(tsTableShape);
export type TsTable = z.infer<typeof tsTableSchema>;

export const tsQueryRunSchema = z.object({ ...tsTableShape, durationMs: z.number(), wrote: z.boolean() });
export type TsQueryRun = z.infer<typeof tsQueryRunSchema>;

export const TS_LANGUAGES = ["flux", "influxql"] as const;
export type TsLanguage = (typeof TS_LANGUAGES)[number];

export const TS_PRECISIONS = ["s", "ms", "us", "ns"] as const;
export type TsPrecision = (typeof TS_PRECISIONS)[number];

/** A write or delete of points (POST .../time-series/changes). lineProtocol: the API lets that field hold markup. */
export type TsChangeRequest = { bucket: string } & (
  | { kind: "points.write"; lineProtocol: string; precision: TsPrecision }
  | { kind: "points.delete"; start: string; stop: string; predicate: string }
);
