import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

/** Database, label and type names: Neo4j allows up to 63 characters for a database. */
const MAX_NAME = 512;
/** A Cypher query this long is a paste gone wrong; the body limit is 500 KB anyway. */
const MAX_CYPHER_CHARS = 400_000;
/** Neo4j element ids look like 4:7c6f…:12. */
const MAX_ELEMENT_ID = 256;
/** SKIP beyond this is a page nobody reads; Cypher's SKIP still costs a scan. */
const MAX_SKIP = 1_000_000;

/** GET /databases/connections/:id/graph/schema?database= */
export class GraphSchemaQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_NAME)
  database?: string;
}

/** POST /databases/connections/:id/graph/items */
export class GraphItemsDto extends GraphSchemaQueryDto {
  @IsIn(['nodes', 'relationships'])
  kind!: 'nodes' | 'relationships';

  /** The label or relationship type. */
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_NAME)
  name!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SKIP)
  skip?: number;
}

/** POST /databases/connections/:id/graph/neighbours */
export class GraphNeighboursDto extends GraphSchemaQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_ELEMENT_ID)
  nodeId!: string;
}

/** POST /databases/connections/:id/graph/query */
export class GraphQueryDto extends GraphSchemaQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_CYPHER_CHARS)
  query!: string;

  /** Run in a WRITE transaction: a read-write connection, an admin and a fresh password. */
  @IsOptional()
  @IsBoolean()
  allowWrites?: boolean;

  /** The database's name, typed to confirm a destructive query. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_NAME)
  confirm?: string;
}
