import { RecipePage } from "@/features/setup/components/recipe-page";
import { TOOL_RECIPE, TOOL_REMOVE_RECIPE } from "../tools-format";

/** Installing or removing one tool: the tool recipe's form with the tool filled in and locked. */
export function ToolRecipePage({ toolId, remove }: { toolId: string; remove: boolean }) {
  return (
    <RecipePage
      recipeId={remove ? TOOL_REMOVE_RECIPE : TOOL_RECIPE}
      options={{
        title: remove ? `Remove ${toolId}` : `Install ${toolId}`,
        back: { to: "/tools", label: "Tools" },
        start: { tool: toolId },
        locked: ["tool"],
      }}
    />
  );
}
