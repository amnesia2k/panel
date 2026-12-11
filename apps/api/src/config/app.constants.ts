/** Release version, stamped into the environment by the installer's systemd unit. */
export const APP_VERSION = process.env.PANEL_VERSION ?? 'dev';

/** Default config file location on an installed server. */
export const DEFAULT_CONFIG_PATH = '/etc/panel/config.toml';

/** Request body cap (CODEBASE.md §7). Larger bodies only on upload routes. */
export const BODY_LIMIT_BYTES = 500 * 1024;
