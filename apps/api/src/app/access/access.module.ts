import { Module } from '@nestjs/common';
import { AccessController } from './controllers/access.controller';
import { AccessService } from './services/access.service';

/** Who may reach the panel, and the audit trail (Phase 6). */
@Module({
  controllers: [AccessController],
  providers: [AccessService],
})
export class AccessModule {}
