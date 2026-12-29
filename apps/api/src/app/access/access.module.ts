import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AccessController } from './controllers/access.controller';
import { AccessService } from './services/access.service';

/** Who may reach the panel, and the audit trail (Phase 6). */
@Module({
  imports: [AuthModule],
  controllers: [AccessController],
  providers: [AccessService],
})
export class AccessModule {}
