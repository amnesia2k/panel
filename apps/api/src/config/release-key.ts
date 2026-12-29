/**
 * The Ed25519 public key that signs every release's SHA256SUMS: the same
 * key as DEFAULT_RELEASE_PUBKEY_PEM in installer/install.sh (a test keeps
 * the two equal). The API checks driver packs with it (PLAN.md 5.9.3), so
 * a pack is trusted exactly as far as the release it belongs to.
 * [updates] release_pubkey in config.toml replaces it for a mirror.
 */
export const RELEASE_PUBKEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEACYsgcIcqEU1KiXFJ3BtMY0RmkG/dFudyuP9HIQeeXa8=
-----END PUBLIC KEY-----`;

/**
 * Where releases are downloaded from, in GitHub Releases' layout
 * (<base>/download/v<version>/<file>): DEFAULT_RELEASE_URL in install.sh.
 */
export const DEFAULT_RELEASE_URL = 'https://github.com/amnesia2k/panel/releases';
