import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { sessionQueryOptions } from "@/features/auth/auth-hooks";

// Guest-only pages: someone already signed in goes straight to the dashboard.
export const Route = createFileRoute("/_guest")({
  beforeLoad: async ({ context }) => {
    const signedIn = await context.queryClient
      .ensureQueryData(sessionQueryOptions())
      .then(() => true)
      .catch(() => false);
    if (signedIn) throw redirect({ to: "/" });
  },
  component: Outlet,
});
