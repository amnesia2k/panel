/** The Settings page's tabs, in order (also its ?tab= values). */
export const SETTINGS_TABS = ["account", "terminal", "accounts", "access", "audit", "server-updates", "updates"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

export const SETTINGS_TAB_LABEL: Record<SettingsTab, string> = {
  account: "Your account",
  terminal: "Terminal",
  accounts: "Other accounts",
  access: "Access",
  audit: "Audit log",
  "server-updates": "Server updates",
  updates: "Panel updates",
};

const ADMIN_ONLY: ReadonlySet<SettingsTab> = new Set(["accounts", "access", "audit"]);

/**
 * The tabs this session may open. Root's setup session can only create the
 * admin account, so it sees Updates alone, as the page showed before tabs.
 */
export function visibleSettingsTabs(isAdmin: boolean, setupOnly: boolean): SettingsTab[] {
  if (setupOnly) return ["updates"];
  return SETTINGS_TABS.filter((tab) => isAdmin || !ADMIN_ONLY.has(tab));
}

/** The tab to show: the asked one when this session may open it, else the first it may. */
export function activeSettingsTab(asked: SettingsTab, visible: readonly SettingsTab[]): SettingsTab {
  return visible.includes(asked) ? asked : (visible[0] ?? "updates");
}
