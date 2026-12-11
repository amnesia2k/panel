import { createFileRoute, redirect } from "@tanstack/react-router";
import { AppShell } from "@/components/layout/app-shell";
import { sessionQueryOptions } from "@/features/auth/auth-hooks";
import { ApiRequestError } from "@/lib/api/request";

const UNAUTHORIZED = 401;

// Signed-in pages. This is a UX guard only; the API checks every request.
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    try {
      await context.queryClient.ensureQueryData(sessionQueryOptions());
    } catch (error: unknown) {
      if (error instanceof ApiRequestError && error.status === UNAUTHORIZED) {
        throw redirect({ to: "/login", search: { next: location.href } });
      }
      throw error;
    }
  },
  component: AppShell,
});
