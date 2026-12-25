import {
  Body,
  Controller,
  Delete,
  Get,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  CreateFileDto,
  FileDirQueryDto,
  FilePathQueryDto,
  FileTargetQueryDto,
  RenameFileDto,
  SaveFileDto,
} from '../dtos/files.dto';
import { FilesService } from '../services/files.service';

/**
 * App folders, for admins: code can hold secrets, so viewers don't browse
 * it. The editor saves, creates, renames and deletes through the helper,
 * as the folder's owner.
 */
@Controller('files')
@MinRole('admin')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Get()
  @ResponseMessage('Folder retrieved')
  list(
    @CurrentSession('helperTicket') ticket: string,
    @Query() query: FilePathQueryDto,
  ) {
    return this.files.list(ticket, query.dir, query.path);
  }

  @Get('content')
  @ResponseMessage('File retrieved')
  read(
    @CurrentSession('helperTicket') ticket: string,
    @Query() query: FilePathQueryDto,
  ) {
    return this.files.read(ticket, query.dir, query.path);
  }

  @Put('content')
  @ResponseMessage('File saved')
  write(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: SaveFileDto,
  ) {
    return this.files.write(ticket, {
      dir: dto.dir,
      path: dto.path,
      content: dto.fileContent,
      baseSha256: dto.baseSha256,
    });
  }

  @Post()
  @ResponseMessage('Created')
  create(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: CreateFileDto,
  ) {
    return this.files.create(ticket, dto.dir, dto.path, dto.kind);
  }

  @Post('rename')
  @ResponseMessage('Renamed')
  rename(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: RenameFileDto,
  ) {
    return this.files.rename(ticket, dto.dir, dto.from, dto.to);
  }

  @Delete()
  @ResponseMessage('Deleted')
  remove(
    @CurrentSession('helperTicket') ticket: string,
    @Query() query: FileTargetQueryDto,
  ) {
    return this.files.delete(ticket, query.dir, query.path);
  }

  @Get('git')
  @ResponseMessage('Git status retrieved')
  git(
    @CurrentSession('helperTicket') ticket: string,
    @Query() query: FileDirQueryDto,
  ) {
    return this.files.git(ticket, query.dir);
  }

  @Get('git/head')
  @ResponseMessage('Committed version retrieved')
  gitHead(
    @CurrentSession('helperTicket') ticket: string,
    @Query() query: FileTargetQueryDto,
  ) {
    return this.files.gitHead(ticket, query.dir, query.path);
  }
}
