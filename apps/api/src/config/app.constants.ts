import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * A version as the installer accepts it (valid_version in install.sh):
 * "0.5.1", "0.6.0-rc.1", or a test build's "0.5.1.upgrade".
 */
const RELEASE_VERSION = /^[0-9][0-9A-Za-z.+-]{0,63}$/;

/**
 * How many folders up from this file the release root is: dist/config in
 * <release>/api/apps/api, plus slack for a deeper build layout.
 */
const MAX_LEVELS_UP = 8;

/**
 * The running release's version, from the VERSION file at the root of the
 * release (<release>/VERSION, written by the release build). Nothing ever
 * set PANEL_VERSION on an installed server, so every panel reported "dev"
 * and never saw an update; the file is always there. PANEL_VERSION still
 * wins, for tests and dev; a checkout has no VERSION file and stays "dev".
 */
export function readAppVersion(env = process.env.PANEL_VERSION, from = __dirname): string {
  if (env) return env;
  let dir = from;
  for (let i = 0; i < MAX_LEVELS_UP; i++) {
    try {
      const version = readFileSync(join(dir, 'VERSION'), 'utf8').trim();
      if (RELEASE_VERSION.test(version)) return version;
    } catch {
      // No VERSION here: keep climbing.
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return 'dev';
}

/** Release version: the release's VERSION file, PANEL_VERSION, or "dev". */
export const APP_VERSION = readAppVersion();

/** Default config file location on an installed server. */
export const DEFAULT_CONFIG_PATH = '/etc/panel/config.toml';

/** Request body cap (CODEBASE.md §7). Larger bodies only on upload routes. */
export const BODY_LIMIT_BYTES = 500 * 1024;

/**
 * Body cap for saving a file from the editor (PUT /files/content): the
 * helper saves files up to 1 MB, and JSON escaping makes the body bigger
 * than the file (quotes, backslashes and tabs double).
 */
export const FILE_SAVE_BODY_LIMIT_BYTES = 3 * 1024 * 1024;
