import { Inject, Injectable } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PANEL_CONFIG } from '../../../config/panel-config.module';
import type { PanelConfig } from '../../../config/panel-config.validation';
import { DEFAULT_RELEASE_URL } from '../../../config/release-key';
import { DriverPackError } from '../domain/driver-packs';

/** Where a release's files come from: GitHub Releases, a mirror, or a folder (CI). */
export interface DriverPackSource {
  /** A file of release `version`, at most maxBytes; throws DriverPackError (unavailable). */
  fetch(version: string, file: string, maxBytes: number): Promise<Buffer>;
}

/** DI token for the DriverPackSource. */
export const DRIVER_PACK_SOURCE = Symbol('DRIVER_PACK_SOURCE');

/** GitHub answers in seconds; a pack is a few MB even on a slow line. */
const DOWNLOAD_TIMEOUT_MS = 120_000;

/** Release file names: never a path. */
const FILE_NAME = /^[A-Za-z0-9._-]+$/;

function checkName(file: string): void {
  if (!FILE_NAME.test(file) || file.startsWith('.')) {
    throw new DriverPackError('unavailable', `Bad release file name ${file}.`);
  }
}

/**
 * The release's files over HTTPS, in GitHub Releases' layout
 * (<base>/download/v<version>/<file>): the same place the installer and
 * updates download from, or [updates] release_url for a mirror. Sends a
 * generic user agent and nothing about this server.
 */
@Injectable()
export class HttpDriverPackSource implements DriverPackSource {
  constructor(@Inject(PANEL_CONFIG) private readonly config: PanelConfig) {}

  async fetch(version: string, file: string, maxBytes: number): Promise<Buffer> {
    checkName(file);
    const base = (this.config.updates.release_url ?? DEFAULT_RELEASE_URL).replace(
      /\/+$/,
      '',
    );
    const url = `${base}/download/v${encodeURIComponent(version)}/${file}`;
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { 'User-Agent': 'panel-driver-packs' },
        redirect: 'follow',
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
    } catch {
      throw new DriverPackError(
        'unavailable',
        `The panel couldn't download ${file} from its release. Check that this server can reach ${new URL(base).host} over HTTPS.`,
      );
    }
    if (!response.ok || !response.body) {
      throw new DriverPackError(
        'unavailable',
        response.status === 404
          ? `Release ${version} has no ${file}. Driver packs ship from the release that adds them on; update the panel, or check the release page.`
          : `The release server answered ${response.status} for ${file}.`,
      );
    }
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > maxBytes) throw tooLarge(file);
    const chunks: Buffer[] = [];
    let size = 0;
    // Read with a cap, whatever Content-Length said.
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > maxBytes) throw tooLarge(file);
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
}

function tooLarge(file: string): DriverPackError {
  return new DriverPackError(
    'refused',
    `${file} is far larger than a driver pack can be, so it wasn't downloaded.`,
  );
}

/**
 * A release's files from a folder (<dir>/<file>): CI's integration tests
 * build the packs locally and install them through the same checks.
 */
export class DirectoryDriverPackSource implements DriverPackSource {
  constructor(private readonly dir: string) {}

  async fetch(_version: string, file: string, maxBytes: number): Promise<Buffer> {
    checkName(file);
    let data: Buffer;
    try {
      // Read, then check the size of what was read: no stat-then-read race.
      data = await readFile(join(this.dir, file));
    } catch {
      throw new DriverPackError('unavailable', `No ${file} in ${this.dir}.`);
    }
    if (data.length > maxBytes) throw tooLarge(file);
    return data;
  }
}
