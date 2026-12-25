import { Module } from '@nestjs/common';
import { JobsController } from './controllers/jobs.controller';
import { RecipesController } from './controllers/recipes.controller';
import { JobsService } from './services/jobs.service';
import { RecipesService } from './services/recipes.service';

/**
 * Guided setup (Phase 3): the recipe catalog, plans, and the jobs that
 * apply them. All state lives in the helper; this module is a thin,
 * authenticated window onto it.
 */
@Module({
  controllers: [RecipesController, JobsController],
  providers: [RecipesService, JobsService],
  // The live socket's streams read through it too.
  exports: [JobsService],
})
export class SetupModule {}
