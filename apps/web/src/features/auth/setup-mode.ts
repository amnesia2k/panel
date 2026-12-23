/**
 * Setup mode (a fresh server with no admin account besides root): root
 * logs in once, creates the admin account, and the helper then logs root
 * out for good. The name of the account just created is kept for this tab,
 * so the login screen can say who to log in as next.
 */
const SETUP_USER_KEY = "panel.setup-user";

export function rememberSetupUser(username: string): void {
  try {
    sessionStorage.setItem(SETUP_USER_KEY, username);
  } catch {
    // Storage off (private mode): the login screen just won't name the user.
  }
}

export function readSetupUser(): string | undefined {
  try {
    return sessionStorage.getItem(SETUP_USER_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function forgetSetupUser(): void {
  try {
    sessionStorage.removeItem(SETUP_USER_KEY);
  } catch {
    // Nothing stored.
  }
}
