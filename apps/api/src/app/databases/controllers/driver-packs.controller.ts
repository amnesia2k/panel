import { Controller, Get, Header, Param, Post } from '@nestjs/common';
import { MinRole } from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { driverPackHttpException } from '../domain/database-exception';
import { DriverPackError } from '../domain/driver-packs';
import { DriverPackParamDto } from '../dtos/driver-packs.dto';
import { DriverPacksService } from '../services/driver-packs.service';

/**
 * Driver packs (PLAN.md 5.9.3): which are installed, and installing one.
 * Anyone may see the list (the page says "ask an admin"); only admins
 * install, since it downloads code the API then runs. Every pack is
 * checked against the release's signed SHA256SUMS before it is unpacked.
 */
@Controller('databases/driver-packs')
export class DriverPacksController {
  constructor(private readonly packs: DriverPacksService) {}

  @Get()
  @MinRole('viewer')
  @Header('Cache-Control', 'no-store')
  @ResponseMessage('Driver packs retrieved')
  list() {
    return this.packs.status();
  }

  @Post(':name/install')
  @MinRole('admin')
  @ResponseMessage('Driver installed')
  async install(@Param() params: DriverPackParamDto) {
    try {
      return await this.packs.install(params.name);
    } catch (error) {
      if (error instanceof DriverPackError) throw driverPackHttpException(error);
      throw error;
    }
  }
}
