import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { EditorLspGateway } from '../app/editor-lsp/gateway/editor-lsp.gateway';
import { LiveGateway } from '../app/realtime/gateway/live.gateway';
import { TerminalsGateway } from '../app/terminals/gateway/terminals.gateway';
import { AppExceptionFilter } from '../common/exceptions/app.exception-filter';
import { ResponseInterceptor } from '../common/interceptors/response.interceptor';
import { XssSanitizationPipe } from '../common/pipes/xss.pipe';
import { FILE_SAVE_BODY_LIMIT_BYTES } from './app.constants';
import { LiveAllowlist, registerIpAllowlist } from './ip-allowlist';
import type { PanelConfig } from './panel-config.validation';
import { serveWebApp } from './serve-web-app';

/** One year, the HSTS max-age browsers expect. */
const HSTS_MAX_AGE_SECONDS = 31_536_000;

/**
 * Everything between NestFactory.create and listen, in the playbook's order.
 * Shared by main.ts and the e2e tests so both run the same HTTP setup.
 */
export async function configureApp(
  app: NestFastifyApplication,
  config: PanelConfig,
): Promise<void> {
  const isHttps = !config.tls.insecure_http;

  // Before anything else, so a blocked IP never reaches a route.
  registerIpAllowlist(app, app.get(LiveAllowlist));

  // Routes are added at init, after this hook: only the editors' saves and
  // the file explorer's upload chunks get a bigger body than
  // BODY_LIMIT_BYTES. Nest has no per-route bodyLimit.
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRoute', (route) => {
      if (route.method === 'PUT' && route.url.endsWith('/files/content')) {
        route.bodyLimit = FILE_SAVE_BODY_LIMIT_BYTES;
      }
      if (
        route.method === 'PUT' &&
        route.url.endsWith('/files/explorer/content')
      ) {
        route.bodyLimit = FILE_SAVE_BODY_LIMIT_BYTES;
      }
      // A 1 MiB chunk is about 1.4 MB as base64 in JSON.
      if (
        route.method === 'PUT' &&
        route.url.endsWith('/files/explorer/uploads/:id/chunks/:index')
      ) {
        route.bodyLimit = FILE_SAVE_BODY_LIMIT_BYTES;
      }
      // The code editor hands a whole open file to its language server.
      if (route.method === 'POST' && route.url.endsWith('/editor/lsp/:id/messages')) {
        route.bodyLimit = FILE_SAVE_BODY_LIMIT_BYTES;
      }
    });

  // Prefix + URI versioning → {base}/api/v1/...
  app.setGlobalPrefix(`${config.server.base_path}/api`);
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  // No CORS: the web app is served from the same origin, so cross-origin
  // requests are never legitimate here.

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // Tailwind and React set inline style attributes.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        // Only meaningful over HTTPS; in development HTTP it would break loading.
        upgradeInsecureRequests: isHttps ? [] : null,
      },
    },
    hsts: isHttps
      ? { maxAge: HSTS_MAX_AGE_SECONDS, includeSubDomains: true }
      : false,
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
  });

  // Unsigned: the session cookie is a random id looked up server-side.
  await app.register(cookie);

  // XSS inspection first, then strict validation.
  app.useGlobalPipes(
    new XssSanitizationPipe(),
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      validationError: { target: false, value: false },
    }),
  );

  // One error shape, one success shape.
  app.useGlobalFilters(new AppExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor(app.get(Reflector)));

  app.enableShutdownHooks();

  // After the cookie plugin (the handshake reads the session cookie) and
  // before the web app, whose catch-all route would otherwise answer it.
  await app.get(LiveGateway).register(app, config.server.base_path);
  // Its own route on the same WebSocket plugin, which LiveGateway registers.
  app.get(EditorLspGateway).register(app, config.server.base_path);
  // The browser terminal's byte stream, likewise.
  app.get(TerminalsGateway).register(app, config.server.base_path);

  await serveWebApp(app, config);
}
