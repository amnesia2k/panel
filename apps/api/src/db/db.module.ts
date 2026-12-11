import {
  Global,
  Inject,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { PANEL_CONFIG } from '../config/panel-config.module';
import type { PanelConfig } from '../config/panel-config.validation';
import { DATABASE, openDatabase } from './database';

/** Opens the SQLite database once and closes it on shutdown. */
@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      inject: [PANEL_CONFIG],
      useFactory: (config: PanelConfig): DatabaseSync =>
        openDatabase(config.storage.data_dir),
    },
  ],
  exports: [DATABASE],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly db: DatabaseSync) {}

  onApplicationShutdown(): void {
    this.db.close();
  }
}
