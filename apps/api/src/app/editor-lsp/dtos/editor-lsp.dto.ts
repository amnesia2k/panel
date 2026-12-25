import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  LSP_ID_PATTERN,
  LSP_MAX_BATCH,
  LSP_MAX_MESSAGE_CHARS,
} from '../editor-lsp.constants';

/** Linux's PATH_MAX: no real path is longer. */
const MAX_PATH_LENGTH = 4096;

export const LSP_SERVERS = ['typescript', 'eslint'] as const;

/** POST /editor/lsp: start one language server for a folder. */
export class StartLspDto {
  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(/^\//, { message: 'dir must be an absolute path' })
  dir!: string;

  @IsIn(LSP_SERVERS)
  server!: (typeof LSP_SERVERS)[number];
}

/** :id in /editor/lsp/:id/... */
export class LspIdParamDto {
  @Matches(LSP_ID_PATTERN, { message: 'id must be what starting it returned' })
  id!: string;
}

/**
 * POST /editor/lsp/:id/messages. Each is one LSP JSON-RPC message as text;
 * the helper checks every one (what the editor may send, files inside the
 * folder). The field name lets code through the XSS pipe: messages carry
 * source files and are only ever handed to the language server.
 */
export class SendLspDto {
  @IsArray()
  @ArrayMaxSize(LSP_MAX_BATCH)
  @IsString({ each: true })
  @MinLength(2, { each: true })
  @MaxLength(LSP_MAX_MESSAGE_CHARS, { each: true })
  lspMessages!: string[];
}
