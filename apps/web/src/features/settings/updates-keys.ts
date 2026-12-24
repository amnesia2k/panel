/** Query keys for Settings → Updates. */
export const updatesKeys = {
  all: ["updates"] as const,
  overview: () => [...updatesKeys.all, "overview"] as const,
  status: () => [...updatesKeys.all, "status"] as const,
};
