import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { RecipePage } from "@/features/setup/components/recipe-page";
import { useTools } from "../tools-hooks";

/**
 * A tool's settings recipe (for the logged-in account unless an admin picks
 * another), or the recipe that installs its official release.
 */
export function ToolSettingsPage({ toolId, release = false }: { toolId: string; release?: boolean }) {
  const tools = useTools();
  const session = useSession();
  if (tools.isPending || session.isPending) return <LoadingState />;
  if (tools.isError) return <ErrorState message={tools.error.message} />;
  const tool = tools.data.find((t) => t.id === toolId);
  const recipeId = release ? tool?.release : tool?.settings;
  if (!recipeId) return <ErrorState message={`Panel has nothing to set up for ${toolId} here.`} />;
  return (
    <RecipePage
      recipeId={recipeId}
      options={{ back: { to: "/tools", label: "Tools" }, start: !release && session.data ? { user: session.data.user } : undefined }}
    />
  );
}
