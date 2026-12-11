import { Global, Module, type DynamicModule } from '@nestjs/common';
import type { PanelConfig } from './panel-config.validation';

/** DI token for the validated, frozen PanelConfig. */
export const PANEL_CONFIG = Symbol('PANEL_CONFIG');

/** Makes the config loaded in main.ts injectable everywhere. */
@Global()
@Module({})
export class PanelConfigModule {
  static forRoot(config: PanelConfig): DynamicModule {
    return {
      module: PanelConfigModule,
      providers: [{ provide: PANEL_CONFIG, useValue: config }],
      exports: [PANEL_CONFIG],
    };
  }
}
