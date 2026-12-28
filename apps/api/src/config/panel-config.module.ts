import { Global, Module, type DynamicModule } from '@nestjs/common';
import { LiveAllowlist } from './ip-allowlist';
import { LiveRootLogin } from './live-root-login';
import type { PanelConfig } from './panel-config.validation';

/** DI token for the validated, frozen PanelConfig. */
export const PANEL_CONFIG = Symbol('PANEL_CONFIG');

/**
 * Makes the config loaded in main.ts injectable everywhere, with the two
 * settings Settings › Access changes at run time (allowlist, root login).
 */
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
        {
          provide: LiveRootLogin,
          useValue: new LiveRootLogin(config.auth.allow_root),
        },
      ],
      exports: [PANEL_CONFIG, LiveAllowlist, LiveRootLogin],
    };
  }
}
