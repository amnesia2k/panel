import type { LoggerService } from '@nestjs/common';
import {
  WinstonModule,
  utilities as nestWinstonModuleUtilities,
} from 'nest-winston';
import * as winston from 'winston';

/**
 * The one logger. Passed to NestFactory.create({ logger }) in main.ts, so every
 * `new Logger(ClassName.name)` goes through it.
 *
 * Console only, no log files: systemd sends stdout to journald, which already
 * rotates, and the unit's ProtectSystem=strict leaves nowhere to write files.
 * On a terminal it prints Nest-style lines; under systemd (no TTY) it prints
 * JSON, one event per line, so `journalctl -u panel-api -o cat | jq` works.
 *
 * Never log passwords, tickets, session ids or request bodies; log a
 * snake_case `event` and ids instead.
 */

const APP_NAME = 'panel-api';
const isTerminal = Boolean(process.stdout.isTTY);

const consoleFormat = isTerminal
  ? winston.format.combine(
      winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
      winston.format.ms(),
      nestWinstonModuleUtilities.format.nestLike(APP_NAME, {
        colors: !process.env.NO_COLOR,
        prettyPrint: true,
        processId: true,
        appName: true,
      }),
    )
  : winston.format.combine(
      winston.format.timestamp(),
      winston.format.errors({ stack: true }),
      winston.format.json(),
    );

export const winstonLogger: LoggerService = WinstonModule.createLogger({
  transports: [
    new winston.transports.Console({
      level: process.env.LOG_LEVEL || 'info',
      format: consoleFormat,
    }),
  ],
});
