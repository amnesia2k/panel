import { Controller, Get } from '@nestjs/common';
import { AppService, type PanelHealth } from './app.service';
import { Public } from './common/decorators/auth.decorators';
import { SkipResponseEnvelope } from './common/interceptors/response.interceptor';

/** Health and liveness probes. Unwrapped, so monitors read them directly. */
@Public()
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  /** API status plus whether the privileged helper answers. */
  @Get('health')
  @SkipResponseEnvelope()
  getHealth(): Promise<PanelHealth> {
    return this.appService.getHealth();
  }

  /** Fails only when the process itself is wedged. */
  @Get('liveness')
  @SkipResponseEnvelope()
  getLiveness(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
