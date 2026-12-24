import { Controller, Get, Query } from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { FilePathQueryDto } from '../dtos/files.dto';
import { FilesService } from '../services/files.service';

/**
 * App folders, read-only, for admins: code can hold secrets, so viewers
 * don't browse it. Writing (an editor, Git commit and push) comes later.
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
}
