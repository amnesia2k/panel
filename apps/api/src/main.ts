import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { BODY_LIMIT_BYTES } from './config/app.constants';
import { configureApp } from './config/configure-app';
import { winstonLogger } from './config/logger.config';
import {
  loadPanelConfig,
  PanelConfigError,
  type PanelConfig,
} from './config/panel-config.validation';
import { parseTrustProxy, toFastifyTrustProxy } from './config/trust-proxy';

/** Exit code systemd shows when the config is wrong (not a crash). */
const EXIT_CONFIG_ERROR = 2;

function loadConfigOrExit(): PanelConfig {
  try {
    return loadPanelConfig();
  } catch (error: unknown) {
    if (!(error instanceof PanelConfigError)) throw error;
    // Synchronous write so the reason survives the exit (CODEBASE.md §5).
    process.stderr.write(`panel-api: ${error.message}\n`);
    process.exit(EXIT_CONFIG_ERROR);
  }
}

async function bootstrap() {
  const config = loadConfigOrExit();
  const https = config.tls.insecure_http
    ? undefined
    : {
        key: readFileSync(config.tls.key!),
        cert: readFileSync(config.tls.cert!),
      };

  const adapter = new FastifyAdapter({
    ...(https ? { https } : {}),
    trustProxy: toFastifyTrustProxy(parseTrustProxy(config.server.trust_proxy)),
    bodyLimit: BODY_LIMIT_BYTES,
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.forRoot(config),
    adapter,
    // rawBody: a webhook's signature covers the exact bytes GitHub sent.
    { logger: winstonLogger, rawBody: true },
  );
  const logger = new Logger('Bootstrap');
  if (!https)
    logger.warn(
      'tls.insecure_http is on: serving plain HTTP. Development only.',
    );

  await configureApp(app, config);
  await app.listen({ host: config.server.host, port: config.server.port });

  const scheme = https ? 'https' : 'http';
  logger.log(
    `Panel API on ${scheme}://${config.server.host}:${config.server.port}${config.server.base_path}/ (API at /api/v1)`,
  );
}

// A stray promise must not kill the process (Node exits on unhandled rejections).
process.on('unhandledRejection', (reason) => {
  winstonLogger.error(
    `Unhandled rejection: ${reason instanceof Error ? reason.name : 'UnknownError'}`,
  );
});

void bootstrap();
