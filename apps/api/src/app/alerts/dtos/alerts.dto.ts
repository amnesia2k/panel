import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  ALERT_CHANNEL_KINDS,
  ALERT_RULE_KINDS,
  CPU_MINUTES_MAX,
  CPU_MINUTES_MIN,
  PERCENT_MAX,
  PERCENT_MIN,
  SMTP_SECURITY,
  type AlertChannelKind,
  type AlertRuleKind,
  type SmtpSecurity,
} from '../alerts.constants';

const NAME_MAX = 80;
/** A mount, unit, container or domain: no spaces, no markup. */
const TARGET_PATTERN = /^[A-Za-z0-9_.@:/-]*$/;
const TARGET_MAX = 253;
/** A random UUID, as the API makes them. */
const ID_PATTERN = /^[0-9a-f-]{36}$/;
/** A host name or IP address. */
const HOST_PATTERN = /^[A-Za-z0-9.:-]+$/;
/** Telegram: a numeric chat id (groups are negative) or @channelname. */
const CHAT_ID_PATTERN = /^(?:-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/;
const MAX_RECIPIENTS = 5;
/** Longest password, bot token or webhook URL accepted. */
const SECRET_MAX = 2048;

/** /alerts/rules/:id and /alerts/channels/:id */
export class AlertIdParamDto {
  @IsString()
  @Matches(ID_PATTERN, { message: 'id is not an alert id' })
  id!: string;
}

/** POST /alerts/rules, PUT /alerts/rules/:id */
export class SaveAlertRuleDto {
  @IsIn(ALERT_RULE_KINDS)
  kind!: AlertRuleKind;

  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(PERCENT_MIN)
  @Max(PERCENT_MAX)
  threshold?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(CPU_MINUTES_MIN)
  @Max(CPU_MINUTES_MAX)
  durationMinutes?: number;

  @IsOptional()
  @IsString()
  @MaxLength(TARGET_MAX)
  @Matches(TARGET_PATTERN, {
    message: 'target is a mount, unit, container or domain, with no spaces',
  })
  target?: string;

  @IsBoolean()
  enabled!: boolean;
}

/**
 * POST /alerts/channels, PUT /alerts/channels/:id. One flat shape for the
 * three kinds; the service checks the fields each kind needs. `secret` is
 * the SMTP password, the bot token or the webhook URL; left out on an
 * update, the stored one is kept.
 */
export class SaveAlertChannelDto {
  @IsIn(ALERT_CHANNEL_KINDS)
  kind!: AlertChannelKind;

  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX)
  name!: string;

  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(TARGET_MAX)
  @Matches(HOST_PATTERN, { message: 'host is not a host name' })
  host?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsOptional()
  @IsIn(SMTP_SECURITY)
  security?: SmtpSecurity;

  @IsOptional()
  @IsString()
  @MaxLength(TARGET_MAX)
  username?: string;

  @IsOptional()
  @IsEmail()
  from?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECIPIENTS)
  @IsEmail({}, { each: true })
  to?: string[];

  @IsOptional()
  @IsString()
  @Matches(CHAT_ID_PATTERN, {
    message: 'chatId is a number or @channelname',
  })
  chatId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(SECRET_MAX)
  secret?: string;
}
