const DISMISS_KEY = "panel.setup.root-login-suggestion";

/** What turning root login off will do to open sessions, said before it happens. */
export function rootOffWarning(rootSessions: number, youAreRoot: boolean): string {
  if (youAreRoot) {
    return "You're logged in as root, so this logs you out too. Log back in as your admin account.";
  }
  if (rootSessions === 0) return "Root has no open panel sessions now.";
  return `This ends root's ${rootSessions} open panel session${rootSessions === 1 ? "" : "s"}.`;
}

/** The line shown after the change. */
export function rootLoginSavedMessage(allowRoot: boolean, endedSessions: number): string {
  if (allowRoot) return "Saved. Root may log in to the panel.";
  if (endedSessions === 0) return "Saved. Root can't log in to the panel any more.";
  return `Saved. Root can't log in to the panel any more, and ${endedSessions} root session${endedSessions === 1 ? " was" : "s were"} logged out.`;
}

interface SuggestionInput {
  isAdmin: boolean;
  allowRoot: boolean | undefined;
  /** The admin-user step is done: an admin account besides root exists. */
  adminUserDone: boolean;
  dismissed: boolean;
}

/**
 * Whether Server setup suggests turning root login off: only once the
 * wizard has made an admin account to log in as, never on its own, and
 * not again after "Not now".
 */
export function shouldSuggestRootOff({ isAdmin, allowRoot, adminUserDone, dismissed }: SuggestionInput): boolean {
  return isAdmin && allowRoot === true && adminUserDone && !dismissed;
}

/** Whether "Not now" was clicked in this browser. Storage can be blocked, so reads never throw. */
export function readSuggestionDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === "dismissed";
  } catch {
    return false;
  }
}

export function dismissSuggestion(): void {
  try {
    localStorage.setItem(DISMISS_KEY, "dismissed");
  } catch {
    // Private windows may block storage; the card stays hidden for this visit.
  }
}
