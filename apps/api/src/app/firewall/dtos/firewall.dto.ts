import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** POST /firewall/rules. The helper checks `from` is an address or CIDR. */
export class AddFirewallRuleDto {
  @IsIn(['allow', 'deny', 'limit'])
  action!: 'allow' | 'deny' | 'limit';

  @IsInt()
  @Min(1)
  @Max(65535)
  port!: number;

  @IsIn(['tcp', 'udp', 'any'])
  proto!: 'tcp' | 'udp' | 'any';

  @IsOptional()
  @IsString()
  @MaxLength(64)
  from?: string;
}

/** :number in DELETE /firewall/rules/:number */
export class FirewallRuleNumberParamDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  number!: number;
}
