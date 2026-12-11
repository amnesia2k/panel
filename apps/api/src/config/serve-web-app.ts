import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ErrorCodes } from '../common/exceptions/error-codes.enum';
import type { PanelConfig } from './panel-config.validation';

/** Written into index.html by the web build; replaced with the real base path. */
const BASE_PATH_PLACEHOLDER = '/__PANEL_BASE__/';

/**
 * Serves the built web app under the base path.
 *
 * The base path is random per install, so the web build can't know it.
 * index.html carries a placeholder <base href> that is filled in here, and
 * index.html is never served raw. Any non-API path under the base falls back
 * to index.html so reloading a client-side route works.
 */
export async function serveWebApp(
  app: NestFastifyApplication,
  config: PanelConfig,
): Promise<void> {
  const staticDir = config.web.static_dir;
  if (!staticDir || !existsSync(join(staticDir, 'index.html'))) return;

  const base = config.server.base_path;
  const indexHtml = readFileSync(
    join(staticDir, 'index.html'),
    'utf8',
  ).replaceAll(BASE_PATH_PLACEHOLDER, `${base}/`);

  await app.register(fastifyStatic, {
    root: staticDir,
    prefix: `${base}/`,
    wildcard: false,
    index: false,
    allowedPath: (pathName) => pathName !== '/index.html',
  });

  const fastify = app.getHttpAdapter().getInstance();
  fastify.get(base, (_request, reply) => reply.redirect(`${base}/`));
  // Exact static file routes win over this wildcard in Fastify's router.
  fastify.get(`${base}/*`, (request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    if (path.startsWith(`${base}/api/`)) {
      return reply.code(404).send({
        status: 'error',
        message: 'Not Found',
        // Same shape as AppExceptionFilter: this route sits outside Nest, so
        // the filter never sees an unknown GET under /api.
        data: {
          statusCode: 404,
          code: ErrorCodes.RESOURCE_NOT_FOUND,
          timestamp: new Date().toISOString(),
          path,
        },
      });
    }
    return reply
      .type('text/html; charset=utf-8')
      .header('cache-control', 'no-cache')
      .send(indexHtml);
  });
}
