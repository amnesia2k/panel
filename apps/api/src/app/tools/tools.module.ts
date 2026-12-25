import { Module } from '@nestjs/common';
import { ToolsController } from './controllers/tools.controller';
import { ToolsService } from './services/tools.service';

/** Command-line tools, one card each (Phase 5). */
@Module({
  controllers: [ToolsController],
  providers: [ToolsService],
})
export class ToolsModule {}
