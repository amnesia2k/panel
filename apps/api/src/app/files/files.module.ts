import { Module } from '@nestjs/common';
import { ExplorerController } from './controllers/explorer.controller';
import { FilePinsController } from './controllers/file-pins.controller';
import { FilesController } from './controllers/files.controller';
import { FILE_PINS_REPOSITORY } from './repositories/file-pins.repository';
import { SqliteFilePinsRepository } from './repositories/sqlite-file-pins.repository';
import { ExplorerDownloadsService } from './services/explorer-downloads.service';
import { ExplorerService } from './services/explorer.service';
import { FilePinsService } from './services/file-pins.service';
import { FilesService } from './services/files.service';

/**
 * Files: the app folder browser and code editor (Phase 5), and the file
 * explorer for the whole server (Phase 8.3).
 */
@Module({
  controllers: [FilesController, ExplorerController, FilePinsController],
  providers: [
    { provide: FILE_PINS_REPOSITORY, useClass: SqliteFilePinsRepository },
    FilesService,
    ExplorerService,
    ExplorerDownloadsService,
    FilePinsService,
  ],
})
export class FilesModule {}
