import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { EditorLspController } from './controllers/editor-lsp.controller';
import { EditorLspGateway } from './gateway/editor-lsp.gateway';
import { EditorLspService } from './services/editor-lsp.service';

/**
 * The code editor's language servers (Phase 6, layer 3): the project's own
 * TypeScript and ESLint, run by the helper as the folder's owner. Its
 * stream route is added by configureApp through EditorLspGateway.
 */
@Module({
  imports: [AuthModule],
  controllers: [EditorLspController],
  providers: [EditorLspService, EditorLspGateway],
  exports: [EditorLspGateway],
})
export class EditorLspModule {}
