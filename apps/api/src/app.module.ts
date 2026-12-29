import { Module, type DynamicModule } from '@nestjs/common';
import { AuthModule } from './app/auth/auth.module';
import { MonitoringModule } from './app/monitoring/monitoring.module';
import { RealtimeModule } from './app/realtime/realtime.module';
import { SetupModule } from './app/setup/setup.module';
import { AppsModule } from './app/apps/apps.module';
import { FilesModule } from './app/files/files.module';
import { ServicesModule } from './app/services/services.module';
import { DockerModule } from './app/docker/docker.module';
import { LogsModule } from './app/logs/logs.module';
import { FirewallModule } from './app/firewall/firewall.module';
import { UpdatesModule } from './app/updates/updates.module';
import { SitesModule } from './app/sites/sites.module';
import { SshAccessModule } from './app/ssh-access/ssh-access.module';
import { ToolsModule } from './app/tools/tools.module';
import { AccessModule } from './app/access/access.module';
import { AlertsModule } from './app/alerts/alerts.module';
import { DatabasesModule } from './app/databases/databases.module';
import { EditorLspModule } from './app/editor-lsp/editor-lsp.module';
import { TerminalsModule } from './app/terminals/terminals.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { HelperModule } from './common/helper/helper.module';
import { PanelConfigModule } from './config/panel-config.module';
import type { PanelConfig } from './config/panel-config.validation';
import { DbModule } from './db/db.module';

/** Root module. The config is loaded in main.ts before Nest starts. */
@Module({})
export class AppModule {
  static forRoot(config: PanelConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        PanelConfigModule.forRoot(config),
        HelperModule,
        DbModule,
        AuthModule,
        MonitoringModule,
        RealtimeModule,
        SetupModule,
        SitesModule,
        AppsModule,
        FilesModule,
        ServicesModule,
        DockerModule,
        LogsModule,
        FirewallModule,
        SshAccessModule,
        ToolsModule,
        UpdatesModule,
        AccessModule,
        AlertsModule,
        DatabasesModule,
        EditorLspModule,
        TerminalsModule,
      ],
      controllers: [AppController],
      providers: [AppService],
    };
  }
}
