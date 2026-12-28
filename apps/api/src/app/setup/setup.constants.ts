/** Same rule the helper uses for recipe ids (internal/recipes/recipe.go). */
export const RECIPE_ID_PATTERN = /^[a-z][a-z0-9-]{1,40}$/;

/** Job ids are the start time plus 6 hex digits: 20261222-140501-a1b2c3. */
export const JOB_ID_PATTERN = /^\d{8}-\d{6}-[0-9a-f]{6}$/;

/** Same rule the helper uses for input names. */
export const INPUT_NAME_PATTERN = /^[a-z][a-z0-9_]{0,30}$/;

/**
 * Generous caps on a recipe form, far above any recipe in the catalog. They
 * only stop a client from sending the helper megabytes to reject.
 */
export const MAX_INPUTS = 32;
/** An RSA SSH key line (~750), a Git token (≤512) or an app command (≤500). */
export const MAX_INPUT_STRING_LENGTH = 1024;
/**
 * Inputs allowed to be longer, by name. custom_config is a site's whole
 * Nginx configuration as the admin edited it (the helper caps it at 64 KiB).
 */
export const LONG_INPUT_LENGTHS: Readonly<Record<string, number>> = {
  custom_config: 64 * 1024,
};
export const MAX_INPUT_LIST_LENGTH = 64;

/** Plan fingerprints are hex SHA-256. */
export const PLAN_HASH_PATTERN = /^[0-9a-f]{64}$/;
