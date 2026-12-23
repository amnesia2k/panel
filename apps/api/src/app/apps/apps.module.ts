import { Module } from '@nestjs/common';
import { AppsController } from './controllers/apps.controller';
import { GitController } from './controllers/git.controller';
import { PortsController } from './controllers/ports.controller';
import { WebhookController } from './controllers/webhook.controller';
import { AppsService } from './services/apps.service';

/**
 * Apps (Phase 4): Git access, the deployed apps' status, logs, .env and
 * webhook. Deploys are the app recipe, run as setup jobs, so they get the
 * same preview, rollback and history as every other change.
 */
@Module({
  controllers: [AppsController, GitController, PortsController, WebhookController],
  providers: [AppsService],
})
export class AppsModule {}
