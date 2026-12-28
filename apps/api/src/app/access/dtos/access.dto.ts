import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** The helper's limit; a longer list is a job for the firewall. */
export const MAX_ALLOWLIST_ENTRIES = 64;
/** The longest IPv6 CIDR ("ffff:...:ffff/128") is 43 characters; room for spaces. */
const MAX_ENTRY_LENGTH = 49;
const MAX_AUDIT_PAGE = 200;
const DEFAULT_AUDIT_PAGE = 50;
/** The helper reads at most 8 MB of the log; offsets past it find nothing. */
const MAX_AUDIT_OFFSET = 100_000;

/** PUT /access/allowlist */
export class SetAllowlistDto {
  @IsArray()
  @ArrayMaxSize(MAX_ALLOWLIST_ENTRIES)
  @IsString({ each: true })
  @MaxLength(MAX_ENTRY_LENGTH, { each: true })
  entries!: string[];
}

/** PUT /access/root-login */
export class SetRootLoginDto {
  /** true lets root log in to the panel; false refuses it. */
  @IsBoolean()
  allow!: boolean;
}

/** GET /access/audit */
export class AuditQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_AUDIT_PAGE)
  limit: number = DEFAULT_AUDIT_PAGE;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_AUDIT_OFFSET)
  offset: number = 0;

  /** Actions starting with this: "login", "recipe.", "account.". */
  @IsOptional()
  @IsString()
  @Matches(/^[a-zA-Z0-9._-]{0,64}$/, { message: 'action is an action name' })
  action?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[a-z_][a-z0-9_$-]{0,31}$|^$/, {
    message: 'user is not an account name',
  })
  user?: string;

  @IsOptional()
  // Query strings are text: "true"/"false" become booleans, anything else
  // stays a string and fails IsBoolean.
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  ok?: boolean;
}
