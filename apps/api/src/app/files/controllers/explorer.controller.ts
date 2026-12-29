import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  ExplorerChmodDto,
  ExplorerChownDto,
  ExplorerChunkDto,
  ExplorerChunkParamDto,
  ExplorerCompleteQueryDto,
  ExplorerCompressDto,
  ExplorerConfirmDto,
  ExplorerDownloadDto,
  ExplorerExtractDto,
  ExplorerJobParamDto,
  ExplorerListQueryDto,
  ExplorerMakeDto,
  ExplorerMoveDto,
  ExplorerPathDto,
  ExplorerSaveDto,
  ExplorerSearchQueryDto,
  ExplorerUploadStartDto,
} from '../dtos/explorer.dto';
import { ExplorerDownloadsService } from '../services/explorer-downloads.service';
import { ExplorerService } from '../services/explorer.service';

/** Downloads are private files: never kept by a browser or proxy cache. */
const NO_STORE = 'no-store';

/**
 * The file explorer (PLAN.md 5.11). Reads are for every logged-in account
 * and run as that account, so a viewer sees what `ls` shows them over SSH;
 * changes are for admins. The helper enforces both again, and asks for the
 * password (1006) before secrets, folder downloads, deletes and View as root.
 * POSTs that change or start something answer 200; make and an upload's
 * start, which create something, answer 201.
 */
@Controller('files/explorer')
export class ExplorerController {
  constructor(
    private readonly explorer: ExplorerService,
    private readonly downloads: ExplorerDownloadsService,
  ) {}

  @Get('ls')
  @ResponseMessage('Folder listed')
  list(
    @CurrentSession('helperTicket') ticket: string,
    @Query() q: ExplorerListQueryDto,
  ) {
    return this.explorer.call(
      'files.ls',
      { path: q.path, mode: q.mode, offset: q.offset, limit: q.limit },
      ticket,
    );
  }

  @Get('info')
  @ResponseMessage('Info retrieved')
  info(
    @CurrentSession('helperTicket') ticket: string,
    @Query() q: ExplorerPathDto,
  ) {
    return this.explorer.call(
      'files.stat',
      { path: q.path, mode: q.mode },
      ticket,
    );
  }

  @Get('content')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('File retrieved')
  content(
    @CurrentSession('helperTicket') ticket: string,
    @Query() q: ExplorerPathDto,
  ) {
    return this.explorer.call(
      'files.cat',
      { path: q.path, mode: q.mode },
      ticket,
    );
  }

  @Put('content')
  @MinRole('admin')
  @ResponseMessage('File saved')
  save(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ExplorerSaveDto,
  ) {
    return this.explorer.call(
      'files.save',
      {
        path: dto.path,
        mode: dto.mode,
        content: dto.fileContent,
        baseSha256: dto.baseSha256,
        confirm: dto.confirm,
      },
      ticket,
    );
  }

  @Get('complete')
  @ResponseMessage('Completions retrieved')
  complete(
    @CurrentSession('helperTicket') ticket: string,
    @Query() q: ExplorerCompleteQueryDto,
  ) {
    return this.explorer.call(
      'files.complete',
      { path: q.path, mode: q.mode },
      ticket,
    );
  }

  @Get('search')
  @ResponseMessage('Search finished')
  search(
    @CurrentSession('helperTicket') ticket: string,
    @Query() q: ExplorerSearchQueryDto,
  ) {
    return this.explorer.call(
      'files.search',
      { path: q.path, mode: q.mode, query: q.query },
      ticket,
    );
  }

  @Post('sizes')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Counting folder sizes')
  sizes(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ExplorerPathDto,
  ) {
    return this.explorer.call(
      'files.sizes',
      { path: dto.path, mode: dto.mode },
      ticket,
    );
  }

  @Get('jobs/:id')
  @ResponseMessage('Job retrieved')
  job(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: ExplorerJobParamDto,
  ) {
    return this.explorer.call('files.job', { jobId: params.id }, ticket);
  }

  @Delete('jobs/:id')
  @ResponseMessage('Job stopped')
  cancelJob(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: ExplorerJobParamDto,
  ) {
    return this.explorer.call('files.jobCancel', { jobId: params.id }, ticket);
  }

  /** What a delete would remove: counts, the largest files, and whether a backup is kept. */
  @Get('preview')
  @ResponseMessage('Preview ready')
  preview(
    @CurrentSession('helperTicket') ticket: string,
    @Query() q: ExplorerPathDto,
  ) {
    return this.explorer.call(
      'files.preview',
      { path: q.path, mode: q.mode },
      ticket,
    );
  }

  @Post('make')
  @MinRole('admin')
  @ResponseMessage('Created')
  make(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ExplorerMakeDto,
  ) {
    return this.explorer.call(
      'files.make',
      { path: dto.path, mode: dto.mode, kind: dto.kind, confirm: dto.confirm },
      ticket,
    );
  }

  @Post('move')
  @HttpCode(HttpStatus.OK)
  @MinRole('admin')
  @ResponseMessage('Moved')
  move(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ExplorerMoveDto,
  ) {
    return this.explorer.call(
      'files.move',
      { from: dto.from, to: dto.to, mode: dto.mode, confirm: dto.confirm },
      ticket,
    );
  }

  @Post('copy')
  @HttpCode(HttpStatus.OK)
  @MinRole('admin')
  @ResponseMessage('Copying')
  copy(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ExplorerMoveDto,
  ) {
    return this.explorer.call(
      'files.copy',
      { from: dto.from, to: dto.to, mode: dto.mode, confirm: dto.confirm },
      ticket,
    );
  }

  @Post('remove')
  @HttpCode(HttpStatus.OK)
  @MinRole('admin')
  @ResponseMessage('Deleted')
  remove(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ExplorerConfirmDto,
  ) {
    return this.explorer.call(
      'files.remove',
      { path: dto.path, mode: dto.mode, confirm: dto.confirm },
      ticket,
    );
  }

  @Post('chmod')
  @HttpCode(HttpStatus.OK)
  @MinRole('admin')
  @ResponseMessage('Permissions changed')
  chmod(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ExplorerChmodDto,
  ) {
    return this.explorer.call(
      'files.chmod',
      {
        path: dto.path,
        mode: dto.mode,
        perm: dto.perm,
        recursive: dto.recursive,
        confirm: dto.confirm,
      },
      ticket,
    );
  }

  @Post('chown')
  @HttpCode(HttpStatus.OK)
  @MinRole('admin')
  @ResponseMessage('Owner changed')
  chown(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ExplorerChownDto,
  ) {
    return this.explorer.call(
      'files.chown',
      {
        path: dto.path,
        mode: dto.mode,
        owner: dto.owner,
        group: dto.group,
        recursive: dto.recursive,
        confirm: dto.confirm,
      },
      ticket,
    );
  }

  @Post('uploads')
  @MinRole('admin')
  @ResponseMessage('Upload started')
  startUpload(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ExplorerUploadStartDto,
  ) {
    return this.explorer.call(
      'files.uploadStart',
      {
        dir: dto.dir,
        name: dto.name,
        size: dto.size,
        mode: dto.mode,
        replace: dto.replace,
      },
      ticket,
    );
  }

  @Put('uploads/:id/chunks/:index')
  @MinRole('admin')
  @ResponseMessage('Chunk received')
  uploadChunk(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: ExplorerChunkParamDto,
    @Body() dto: ExplorerChunkDto,
  ) {
    return this.explorer.call(
      'files.uploadChunk',
      { uploadId: params.id, index: params.index, data: dto.data },
      ticket,
    );
  }

  @Post('uploads/:id/finish')
  @HttpCode(HttpStatus.OK)
  @MinRole('admin')
  @ResponseMessage('Upload finishing')
  finishUpload(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: ExplorerJobParamDto,
  ) {
    return this.explorer.call(
      'files.uploadFinish',
      { uploadId: params.id },
      ticket,
    );
  }

  @Delete('uploads/:id')
  @MinRole('admin')
  @ResponseMessage('Upload cancelled')
  cancelUpload(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: ExplorerJobParamDto,
  ) {
    return this.explorer.call(
      'files.uploadCancel',
      { uploadId: params.id },
      ticket,
    );
  }

  @Post('downloads')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Download ready')
  startDownload(
    @CurrentSession() session: RequestSession,
    @Body() dto: ExplorerDownloadDto,
  ) {
    return this.downloads.start(session, {
      path: dto.path,
      mode: dto.mode,
      format: dto.format,
      // The DTO checks there is at least one name, as compress does.
      ...(dto.names ? { names: dto.names as [string, ...string[]] } : {}),
    });
  }

  /** The file or packed folder, streamed. Once per download. */
  @Get('downloads/:id')
  @Header('Cache-Control', NO_STORE)
  download(
    @CurrentSession() session: RequestSession,
    @Param() params: ExplorerJobParamDto,
  ): StreamableFile {
    return this.downloads.download(session, params.id);
  }

  @Post('compress')
  @HttpCode(HttpStatus.OK)
  @MinRole('admin')
  @ResponseMessage('Compressing')
  compress(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ExplorerCompressDto,
  ) {
    return this.explorer.call(
      'files.compress',
      {
        dir: dto.dir,
        // @ArrayMinSize(1) checked it has one.
        names: dto.names as [string, ...string[]],
        mode: dto.mode,
        name: dto.name,
        format: dto.format,
      },
      ticket,
    );
  }

  @Post('extract')
  @HttpCode(HttpStatus.OK)
  @MinRole('admin')
  @ResponseMessage('Extracting')
  extract(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ExplorerExtractDto,
  ) {
    return this.explorer.call(
      'files.extract',
      { path: dto.path, mode: dto.mode, dest: dto.dest },
      ticket,
    );
  }

  /** The logged-in account, the server's accounts and groups (for ~user and chown), and the upload limits. */
  @Get('accounts')
  @ResponseMessage('Accounts retrieved')
  accounts(@CurrentSession('helperTicket') ticket: string) {
    return this.explorer.call('files.accounts', {}, ticket);
  }

  @Get('root')
  @ResponseMessage('View as root status')
  rootStatus(@CurrentSession('helperTicket') ticket: string) {
    return this.explorer.call('files.rootStatus', {}, ticket);
  }

  /** View as root for 15 minutes: admins, password typed in the last 5 minutes, audited. */
  @Post('root')
  @HttpCode(HttpStatus.OK)
  @MinRole('admin')
  @ResponseMessage('View as root is on')
  rootOn(@CurrentSession('helperTicket') ticket: string) {
    return this.explorer.call('files.rootOn', {}, ticket);
  }

  @Delete('root')
  @MinRole('admin')
  @ResponseMessage('View as root is off')
  rootOff(@CurrentSession('helperTicket') ticket: string) {
    return this.explorer.call('files.rootOff', {}, ticket);
  }
}
