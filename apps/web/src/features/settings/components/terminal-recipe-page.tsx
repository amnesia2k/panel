import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { RecipePage } from "@/features/setup/components/recipe-page";
import { useRecipe } from "@/features/setup/setup-hooks";
import { TERMINAL_ITEMS, terminalStart } from "../terminal-settings";
import { PromptPreview } from "./prompt-preview";

/** One of the account-and-terminal recipes, for the logged-in account unless an admin picks another. */
export function TerminalRecipePage({ recipeId }: { recipeId: string }) {
  const session = useSession();
  const recipe = useRecipe(recipeId);
  if (!TERMINAL_ITEMS.some((item) => item.recipe === recipeId)) {
    return <ErrorState message={`${recipeId} isn't one of the terminal settings.`} />;
  }
  if (session.isPending || recipe.isPending) return <LoadingState />;
  if (recipe.isError) return <ErrorState message={recipe.error.message} />;
  return (
    <RecipePage
      recipeId={recipeId}
      options={{
        back: { to: "/settings", label: "Settings", settingsTab: "terminal" },
        start: terminalStart(recipeId, session.data?.user, recipe.data.lastInputs),
        preview: recipeId === "terminal-profile" ? (values) => <PromptPreview values={values} /> : undefined,
      }}
    />
  );
}
