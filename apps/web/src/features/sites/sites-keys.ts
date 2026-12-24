/** Query keys for Sites. */
export const sitesKeys = {
  all: ["sites"] as const,
  list: () => [...sitesKeys.all, "list"] as const,
};
