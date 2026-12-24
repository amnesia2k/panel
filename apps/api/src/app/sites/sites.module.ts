import { Module } from '@nestjs/common';
import { SitesController } from './controllers/sites.controller';
import { SitesService } from './services/sites.service';

/**
 * Sites (Phase 4): the list of Nginx sites. Changes are site recipes, run
 * as setup jobs, so they get the same preview, rollback and undo.
 */
@Module({
  controllers: [SitesController],
  providers: [SitesService],
})
export class SitesModule {}
