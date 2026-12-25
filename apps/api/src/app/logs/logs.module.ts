import { Module } from '@nestjs/common';
import { LogsController } from './controllers/logs.controller';
import { LogsService } from './services/logs.service';

/** The journal, log files and scheduled jobs (Phase 5). */
@Module({
  controllers: [LogsController],
  providers: [LogsService],
  // The live socket's streams read through it too.
  exports: [LogsService],
})
export class LogsModule {}
