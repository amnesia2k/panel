export const authKeys = {
  all: ["auth"] as const,
  status: () => [...authKeys.all, "status"] as const,
  session: () => [...authKeys.all, "session"] as const,
};
