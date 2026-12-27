import type { DataModel } from "./databases-contracts";

/** A connection page's tabs, in order (also its ?tab= values). */
export const DATABASE_TABS = ["browse", "query", "overview", "activity", "users"] as const;
export type DatabaseTab = (typeof DATABASE_TABS)[number];

export const DATABASE_TAB_LABEL: Record<DatabaseTab, string> = {
  browse: "Browse",
  query: "Query",
  overview: "Overview",
  activity: "Activity",
  users: "Users",
};

/** What the engine fills (GET .../health-tabs); undefined while it loads. */
export interface HealthTabFlags {
  overview: boolean;
  activity: boolean;
  users: boolean;
}

/**
 * The tabs shown for a connection: Browse and Query always, a health tab
 * only when the engine fills it, and Activity and Users only for admins
 * (another session's statement can carry its data).
 */
export function visibleDatabaseTabs(flags: HealthTabFlags | undefined, isAdmin: boolean): DatabaseTab[] {
  return DATABASE_TABS.filter((tab) => {
    if (tab === "browse" || tab === "query") return true;
    if (!flags) return false;
    if (tab === "overview") return flags.overview;
    return isAdmin && flags[tab];
  });
}

/** Browse's table view: its rows or its structure. */
export const TABLE_VIEWS = ["rows", "structure"] as const;
export type TableView = (typeof TABLE_VIEWS)[number];

/** A key-value store's Query tab is a command console; the rest keep "Query". */
export function databaseTabLabel(tab: DatabaseTab, model: DataModel): string {
  if (tab === "query" && model === "key-value") return "Console";
  return DATABASE_TAB_LABEL[tab];
}
