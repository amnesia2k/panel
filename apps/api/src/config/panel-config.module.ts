import { Global, Module, type DynamicModule } from '@nestjs/common';
import { LiveAllowlist } from './ip-allowlist';
import type { PanelConfig } from './panel-config.validation';

/** DI token for the validated, frozen PanelConfig. */
export const PANEL_CONFIG = Symbol('PANEL_CONFIG');

/** Makes the config loaded in main.ts (and the live allowlist) injectable everywhere. */
@Global()
@Module({})
export class PanelConfigModule {
  static forRoot(config: PanelConfig): DynamicModule {
    return {
      module: PanelConfigModule,
      providers: [
        { provide: PANEL_CONFIG, useValue: config },
        // Starts from the file; Settings › Access changes it at run time.
        {
          provide: LiveAllowlist,
          useValue: new LiveAllowlist(config.access.ip_allowlist),
        },
      ],
      exports: [PANEL_CONFIG, LiveAllowlist],
    };
  }
}
