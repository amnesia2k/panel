import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/layout/app-shell";

// Pathless layout for signed-in pages. The login guard (beforeLoad) arrives
// with sessions in phase 1.
export const Route = createFileRoute("/_app")({
  component: AppShell,
});
