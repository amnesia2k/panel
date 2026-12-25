import { Module } from '@nestjs/common';
import { FirewallController } from './controllers/firewall.controller';
import { FirewallService } from './services/firewall.service';

/** UFW's rules: list, add and delete (Phase 5). */
@Module({
  controllers: [FirewallController],
  providers: [FirewallService],
})
export class FirewallModule {}
