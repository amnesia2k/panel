/** The Logs page's tabs, in order (also its ?tab= values). */
export const LOG_TABS = ["journal", "files", "scheduled"] as const;
export type LogTab = (typeof LOG_TABS)[number];
