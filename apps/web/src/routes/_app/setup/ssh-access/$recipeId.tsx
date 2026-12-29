import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { SshRecipePage } from "@/features/ssh-access/components/ssh-recipe-page";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { inBackground } from "@/lib/prefetch";

/** The helper's limit on one public key line. */
const MAX_KEY_LINE = 8 * 1024;

/**
 * ?user=&key= for adding a key, ?user=&fingerprint= for removing one,
 * ?user= for password login. A public key is safe in a URL; the helper
 * checks every value again when it plans.
 */
const searchSchema = z.object({
  user: z.string().max(32).optional().catch(undefined),
  key: z.string().max(MAX_KEY_LINE).optional().catch(undefined),
  fingerprint: z.string().max(64).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/setup/ssh-access/$recipeId")({
  validateSearch: searchSchema,
  loader: ({ context: { queryClient }, params }) => inBackground(queryClient.prefetchQuery(recipeQueryOptions(params.recipeId))),
  head: () => ({ meta: [{ title: "SSH access | Panel" }] }),
  component: SshRecipeRoute,
});

function SshRecipeRoute() {
  const { recipeId } = Route.useParams();
  const { user, key, fingerprint } = Route.useSearch();
  return <SshRecipePage recipeId={recipeId} user={user} keyLine={key} fingerprint={fingerprint} />;
}
