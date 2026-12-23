import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { ListeningPorts } from "@/features/apps/components/listening-ports";
import { RecipePage, type RecipeFormOptions } from "@/features/setup/components/recipe-page";
import { SITE_RECIPE, SITE_REMOVE_RECIPE, isSiteFieldHidden, siteInputs } from "../site-form";
import type { SiteSettings } from "../sites-contracts";
import { useSites } from "../sites-hooks";

const BACK = { to: "/sites", label: "Sites" } as const;

/**
 * Add a site: the site recipe's form, with fields hidden until they apply.
 * From an app's page, the port comes filled in.
 */
export function NewSitePage({ port }: { port?: number }) {
  return (
    <RecipePage
      recipeId={SITE_RECIPE}
      options={{
        title: "Add a site",
        back: BACK,
        // A new site starts from the recipe's defaults, never the last site's answers.
        start: port === undefined ? {} : { upstream: "port", port },
        isHidden: isSiteFieldHidden,
        intro: <ListeningPorts />,
      }}
    />
  );
}

/** Change a site the panel made: the same form, filled in from its Nginx file. */
export function EditSitePage({ domain }: { domain: string }) {
  return (
    <ManagedSite domain={domain}>
      {(settings) => (
        <RecipePage
          recipeId={SITE_RECIPE}
          options={{
            title: `Edit ${settings.domain}`,
            description: "Change how the site is served. The preview shows the lines that change before anything is applied.",
            back: BACK,
            start: siteInputs(settings),
            locked: ["domain"],
            isHidden: isSiteFieldHidden,
          }}
        />
      )}
    </ManagedSite>
  );
}

/** Delete a site the panel made. */
export function DeleteSitePage({ domain }: { domain: string }) {
  return (
    <ManagedSite domain={domain}>
      {(settings) => {
        const options: RecipeFormOptions = {
          title: `Delete ${settings.domain}`,
          back: BACK,
          start: { domain: settings.domain, delete_cert: false },
          locked: ["domain"],
        };
        return <RecipePage recipeId={SITE_REMOVE_RECIPE} options={options} />;
      }}
    </ManagedSite>
  );
}

/** Finds the panel's site for a domain, or explains why there isn't one. */
function ManagedSite({ domain, children }: { domain: string; children: (settings: SiteSettings) => ReactNode }) {
  const sites = useSites();
  if (sites.isPending) return <LoadingState />;
  if (sites.isError) return <ErrorState message={sites.error.message} />;
  const settings = sites.data.sites.find((s) => s.managed && s.settings?.domain === domain)?.settings;
  if (!settings) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <Link to="/sites" className="flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft aria-hidden className="h-4 w-4" />
          Sites
        </Link>
        <ErrorState message={`The panel has no site for ${domain}. It may have been deleted, or set up outside the panel.`} />
      </div>
    );
  }
  return children(settings);
}
