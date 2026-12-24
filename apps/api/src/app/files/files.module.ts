import { Module } from '@nestjs/common';
import { FilesController } from './controllers/files.controller';
import { FilesService } from './services/files.service';

/** Browsing app folders from the Apps page, read-only (Phase 5). */
@Module({
  controllers: [FilesController],
  providers: [FilesService],
})
export class FilesModule {}
