import { Body, Controller, Delete, Param, Post } from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  LspIdParamDto,
  SendLspDto,
  StartLspDto,
} from '../dtos/editor-lsp.dto';
import { EditorLspService } from '../services/editor-lsp.service';

/**
 * The code editor's language servers, for admins (as the editor is).
 * Messages from the server come over the stream socket (EditorLspGateway).
 */
@Controller('editor/lsp')
@MinRole('admin')
export class EditorLspController {
  constructor(private readonly lsp: EditorLspService) {}

  @Post()
  @ResponseMessage('Language server')
  start(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: StartLspDto,
  ) {
    return this.lsp.start(ticket, dto.dir, dto.server);
  }

  @Post(':id/messages')
  @ResponseMessage('Sent')
  send(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: LspIdParamDto,
    @Body() dto: SendLspDto,
  ) {
    return this.lsp.send(ticket, params.id, dto.lspMessages);
  }

  @Delete(':id')
  @ResponseMessage('Stopped')
  stop(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: LspIdParamDto,
  ) {
    return this.lsp.stop(ticket, params.id);
  }
}
