import { Module } from '@nestjs/common';
import { SshAccessController } from './controllers/ssh-access.controller';
import { SshAccessService } from './services/ssh-access.service';

/**
 * SSH access (Phase 8 › 8.1): an account's keys, password login in force
 * per account, and "Check my login". Read-only: adding and removing keys
 * and the per-account choice go through the setup recipes.
 */
@Module({
  controllers: [SshAccessController],
  providers: [SshAccessService],
})
export class SshAccessModule {}
