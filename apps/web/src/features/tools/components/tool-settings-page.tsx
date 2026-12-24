import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { RecipePage } from "@/features/setup/components/recipe-page";
import { useTools } from "../tools-hooks";

/** A tool's settings recipe, for the logged-in account unless an admin picks another. */
export function ToolSettingsPage({ toolId }: { toolId: string }) {
  const tools = useTools();
  const session = useSession();
  if (tools.isPending || session.isPending) return <LoadingState />;
  if (tools.isError) return <ErrorState message={tools.error.message} />;
  const tool = tools.data.find((t) => t.id === toolId);
  if (!tool?.settings) return <ErrorState message={`${toolId} has no settings Panel can change.`} />;
  return (
    <RecipePage
      recipeId={tool.settings}
      options={{ back: { to: "/tools", label: "Tools" }, start: session.data ? { user: session.data.user } : undefined }}
    />
  );
}
