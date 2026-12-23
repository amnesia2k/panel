import { useSession } from "@/features/auth/auth-hooks";
import { serverHost } from "./guide-context";
import { GUIDES } from "./guide-map";

interface RecipeGuideProps {
  recipeId: string;
  values: Record<string, unknown>;
}

/** The recipe's guide, with this server's address and the form's values filled in. */
export function RecipeGuide({ recipeId, values }: RecipeGuideProps) {
  const session = useSession();
  const Guide = GUIDES[recipeId];
  if (!Guide) return null;
  // Root in setup mode is about to stop using root: show the placeholder.
  const me = session.data && !session.data.setupOnly ? session.data.user : "your-username";
  return <Guide host={serverHost()} me={me} values={values} />;
}
