import {
  Global,
  Inject,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { PANEL_CONFIG } from '../../config/panel-config.module';
import type { PanelConfig } from '../../config/panel-config.validation';
import {
  HELPER_RPC,
  HELPER_RPC_CONNECT,
  type HelperRpc,
  type HelperRpcConnect,
} from './helper-rpc.interface';
import { SocketHelperRpcProvider } from './providers/socket-helper-rpc.provider';

/** The one place that picks how the API reaches panel-helper. */
@Global()
@Module({
  providers: [
    {
      provide: HELPER_RPC,
      inject: [PANEL_CONFIG],
      useFactory: (config: PanelConfig): HelperRpc =>
        new SocketHelperRpcProvider(
          config.helper.socket,
          config.helper.timeout_ms,
        ),
    },
    {
      provide: HELPER_RPC_CONNECT,
      inject: [PANEL_CONFIG],
      useFactory:
        (config: PanelConfig): HelperRpcConnect =>
        () =>
          new SocketHelperRpcProvider(
            config.helper.socket,
            config.helper.timeout_ms,
          ),
    },
  ],
  exports: [HELPER_RPC, HELPER_RPC_CONNECT],
})
export class HelperModule implements OnApplicationShutdown {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  onApplicationShutdown(): void {
    this.helper.close();
  }
}
