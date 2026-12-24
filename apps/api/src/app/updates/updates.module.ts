import { Module } from '@nestjs/common';
import { UpdatesController } from './controllers/updates.controller';
import { GithubReleaseSource } from './providers/github-release-source.provider';
import { RELEASE_SOURCE } from './providers/release-source.interface';
import { UpdateCheckService } from './services/update-check.service';
import { UpdatesService } from './services/updates.service';

/**
 * Updating the panel from the browser (Phase 5): a daily check for a new
 * release, and the update itself, run by the helper with the installer
 * `panelctl update` uses.
 */
@Module({
  controllers: [UpdatesController],
  providers: [
    { provide: RELEASE_SOURCE, useClass: GithubReleaseSource },
    UpdateCheckService,
    UpdatesService,
  ],
})
export class UpdatesModule {}
