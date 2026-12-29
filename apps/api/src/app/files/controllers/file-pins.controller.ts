import { Body, Controller, Delete, Get, Post, Query } from '@nestjs/common';
import { CurrentSession } from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { FilePinDto } from '../dtos/explorer.dto';
import { FilePinsService } from '../services/file-pins.service';

/** The file explorer's pinned folders, each account its own. */
@Controller('files/pins')
export class FilePinsController {
  constructor(private readonly pins: FilePinsService) {}

  @Get()
  @ResponseMessage('Pins retrieved')
  list(@CurrentSession('username') username: string) {
    return this.pins.list(username);
  }

  @Post()
  @ResponseMessage('Folder pinned')
  add(
    @CurrentSession('username') username: string,
    @Body() dto: FilePinDto,
  ) {
    return this.pins.add(username, dto.path);
  }

  @Delete()
  @ResponseMessage('Folder unpinned')
  remove(
    @CurrentSession('username') username: string,
    @Query() q: FilePinDto,
  ) {
    return this.pins.remove(username, q.path);
  }
}
