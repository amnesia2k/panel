import { Module } from '@nestjs/common';
import { DatabasesModule } from '../databases/databases.module';
import { SavedDatabaseProbe } from '../databases/services/saved-database-probe.service';
import { MonitoringModule } from '../monitoring/monitoring.module';
import { AlertsController } from './controllers/alerts.controller';
import { ALERT_SENDER } from './providers/alert-sender.interface';
import { ChannelAlertSender } from './providers/channel-alert-sender.provider';
import { DATABASE_PROBE } from './providers/database-probe.interface';
import { HttpSiteProbe } from './providers/http-site-probe.provider';
import { SITE_PROBE } from './providers/site-probe.interface';
import { ALERTS_REPOSITORY } from './repositories/alerts.repository';
import { SqliteAlertsRepository } from './repositories/sqlite-alerts.repository';
import { AlertCheckerService } from './services/alert-checker.service';
import { AlertDeliveryService } from './services/alert-delivery.service';
import { AlertsService } from './services/alerts.service';

/**
 * Alerts (Phase 6): rules checked once a minute in-process, sent by email,
 * Telegram or webhook when a problem starts and when it clears.
 */
@Module({
  imports: [MonitoringModule, DatabasesModule],
  controllers: [AlertsController],
  providers: [
    { provide: ALERTS_REPOSITORY, useClass: SqliteAlertsRepository },
    { provide: ALERT_SENDER, useClass: ChannelAlertSender },
    { provide: SITE_PROBE, useClass: HttpSiteProbe },
    { provide: DATABASE_PROBE, useExisting: SavedDatabaseProbe },
    AlertDeliveryService,
    AlertCheckerService,
    AlertsService,
  ],
})
export class AlertsModule {}
