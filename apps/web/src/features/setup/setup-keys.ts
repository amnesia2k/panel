/** Query keys for guided setup. */
export const setupKeys = {
  all: ["setup"] as const,
  recipes: () => [...setupKeys.all, "recipes"] as const,
  recipe: (id: string) => [...setupKeys.all, "recipe", id] as const,
  jobs: () => [...setupKeys.all, "jobs"] as const,
};
