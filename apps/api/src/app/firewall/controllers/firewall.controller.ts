import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
} from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  AddFirewallRuleDto,
  FirewallRuleNumberParamDto,
} from '../dtos/firewall.dto';
import { FirewallService } from '../services/firewall.service';

/** UFW's rules. Anyone signed in sees them; only admins change them. */
@Controller('firewall/rules')
export class FirewallController {
  constructor(private readonly firewall: FirewallService) {}

  @Get()
  @MinRole('viewer')
  @ResponseMessage('Firewall rules retrieved')
  rules(@CurrentSession('helperTicket') ticket: string) {
    return this.firewall.rules(ticket);
  }

  @Post()
  @MinRole('admin')
  @ResponseMessage('Rule added')
  add(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: AddFirewallRuleDto,
  ) {
    return this.firewall.add(ticket, dto);
  }

  @Delete(':number')
  @MinRole('admin')
  @ResponseMessage('Rule deleted')
  remove(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: FirewallRuleNumberParamDto,
  ) {
    return this.firewall.remove(ticket, params.number);
  }
}
