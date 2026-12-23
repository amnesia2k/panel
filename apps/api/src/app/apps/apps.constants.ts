/** Same rule the helper uses for app names (InputSlug). */
export const APP_NAME_PATTERN = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;

/** Same rule the helper uses for account names. */
export const USERNAME_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;

/** The helper's limits (internal/recipes): a repository URL, a branch, a token. */
export const MAX_REPO_LENGTH = 300;
export const MAX_BRANCH_LENGTH = 100;
export const MAX_TOKEN_LENGTH = 512;

/** The most log lines one request reads. */
export const MAX_LOG_LINES = 2000;
export const DEFAULT_LOG_LINES = 300;

/** An app's .env file; the helper refuses more. */
export const MAX_ENV_FILE_BYTES = 65536;

/** Webhook headers: GitHub signs the body, GitLab sends the secret. */
export const GITHUB_SIGNATURE_HEADER = 'x-hub-signature-256';
export const GITLAB_TOKEN_HEADER = 'x-gitlab-token';
/** Longest header value the helper takes. */
export const MAX_HOOK_HEADER_LENGTH = 200;
