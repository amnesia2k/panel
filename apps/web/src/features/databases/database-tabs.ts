import type { DataModel } from "./databases-contracts";

/** A connection page's tabs, in order (also its ?tab= values). */
export const DATABASE_TABS = ["browse", "query"] as const;
export type DatabaseTab = (typeof DATABASE_TABS)[number];

export const DATABASE_TAB_LABEL: Record<DatabaseTab, string> = {
  browse: "Browse",
  query: "Query",
};

/** Browse's table view: its rows or its structure. */
export const TABLE_VIEWS = ["rows", "structure"] as const;
export type TableView = (typeof TABLE_VIEWS)[number];

/** A key-value store's Query tab is a command console; the rest keep "Query". */
export function databaseTabLabel(tab: DatabaseTab, model: DataModel): string {
  if (tab === "query" && model === "key-value") return "Console";
  return DATABASE_TAB_LABEL[tab];
}
