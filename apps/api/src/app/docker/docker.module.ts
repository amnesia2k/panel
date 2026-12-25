import { Module } from '@nestjs/common';
import { DockerController } from './controllers/docker.controller';
import { DockerService } from './services/docker.service';

/** Docker's containers, images, volumes and networks (Phase 5). */
@Module({
  controllers: [DockerController],
  providers: [DockerService],
  // The live socket's streams read through it too.
  exports: [DockerService],
})
export class DockerModule {}
