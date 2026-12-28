import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TerminalsController } from './controllers/terminals.controller';
import { TerminalsGateway } from './gateway/terminals.gateway';
import { TerminalsService } from './services/terminals.service';

/**
 * The browser terminal (Phase 8, PLAN.md 5.12): the logged-in account's
 * own login shell, run by the helper in a PTY. Its stream route is added by
 * configureApp through TerminalsGateway.
 */
@Module({
  imports: [AuthModule],
  controllers: [TerminalsController],
  providers: [TerminalsService, TerminalsGateway],
  exports: [TerminalsGateway],
})
export class TerminalsModule {}
