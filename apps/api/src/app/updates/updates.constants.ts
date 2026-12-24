/**
 * The project's newest release, from GitHub's API. The same project the
 * installer downloads from (DEFAULT_RELEASE_URL in installer/install.sh).
 */
export const LATEST_RELEASE_API =
  'https://api.github.com/repos/amnesia2k/panel/releases/latest';

/** How often the API checks for a new release: once a day. */
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The first check waits for the API to settle after a start or update. */
export const FIRST_CHECK_DELAY_MS = 60 * 1000;

/** GitHub answers in well under a second; anything slower is a failure. */
export const RELEASE_FETCH_TIMEOUT_MS = 10 * 1000;

/** Release notes are cut to this many characters for the page. */
export const MAX_RELEASE_NOTES = 20_000;

/** The installer's valid_version: what a release version may look like. */
export const VERSION_PATTERN = /^[0-9][0-9A-Za-z.+-]{0,63}$/;
