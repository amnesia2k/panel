import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { ListeningPorts } from "@/features/apps/components/listening-ports";
import { RecipePage, type FinalEditOptions, type RecipeFormOptions } from "@/features/setup/components/recipe-page";
import type { FormValues } from "@/features/setup/recipe-form";
import {
  CUSTOM_CONFIG_INPUT,
  SITE_RECIPE,
  SITE_REMOVE_RECIPE,
  SITE_RENEW_RECIPE,
  defaultFileName,
  isSiteFieldHidden,
  plannedConfig,
  siteInputs,
  type AdoptStart,
} from "../site-form";
import type { SiteEntry, SiteSettings } from "../sites-contracts";
import { useSites } from "../sites-hooks";

const BACK = { to: "/sites", label: "Sites" } as const;

/**
 * The site form's last step: the Nginx configuration the preview ends
 * with, to change before applying (headers a CDN wants, a rate limit).
 */
function configStep(current?: string): FinalEditOptions {
  return {
    input: CUSTOM_CONFIG_INPUT,
    title: "Edit the configuration",
    description: (
      <>
        This is the file Nginx will serve the site from. Add or remove what you need, then continue to see the preview again.
        Keep the <code>/.well-known/acme-challenge/</code> location: Let's Encrypt renews the certificate through it. If nginx -t
        or the check at the end fails, the whole job is undone.
      </>
    ),
    language: "nginx",
    draft: plannedConfig,
    current,
  };
}

/** The file name field shows the name the helper picks when it is left empty. */
function fileNamePlaceholder(name: string, values: FormValues): string | undefined {
  return name === "file_name" && typeof values.domain === "string" ? defaultFileName(values.domain) || undefined : undefined;
}

/**
 * Add a site: the site recipe's form, with fields hidden until they apply.
 * From an app's page, the port comes filled in; from "Adopt", the domain
 * of a site set up outside the panel, to take it over.
 */
export function NewSitePage({ port, adopt }: { port?: number; adopt?: AdoptStart }) {
  return (
    <RecipePage
      recipeId={SITE_RECIPE}
      options={{
        title: adopt ? `Take over ${adopt.domain}` : "Add a site",
        description: adopt
          ? "The panel replaces this domain's existing Nginx configuration with its own. Check the preview: it shows the old file going and the new one, and undo puts the old one back."
          : undefined,
        back: BACK,
        // A new site starts from the recipe's defaults, never the last site's answers.
        start: adopt
          ? {
              domain: adopt.domain,
              www: adopt.www,
              aliases: adopt.aliases,
              replace_existing: true,
              ...(adopt.port === undefined ? {} : { upstream: "port", port: adopt.port }),
            }
          : port === undefined
            ? {}
            : { upstream: "port", port },
        locked: adopt ? ["domain", "replace_existing"] : undefined,
        isHidden: isSiteFieldHidden,
        placeholderFor: fileNamePlaceholder,
        finalEdit: configStep(),
        intro: <ListeningPorts />,
      }}
    />
  );
}

/** Change a site the panel made: the same form, filled in from its Nginx file. */
export function EditSitePage({ domain }: { domain: string }) {
  return (
    <ManagedSite domain={domain}>
      {(settings, entry) => (
        <RecipePage
          recipeId={SITE_RECIPE}
          options={{
            title: `Edit ${settings.domain}`,
            description: `Change how the site is served (${entry.file}). The preview shows the lines that change before anything is applied.`,
            back: BACK,
            start: siteInputs(settings, entry.config),
            locked: ["domain"],
            // A site keeps its file name.
            isHidden: (name, values) => name === "file_name" || isSiteFieldHidden(name, values),
            finalEdit: configStep(entry.config),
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

/** Renew a site's certificate now. */
export function RenewSitePage({ domain }: { domain: string }) {
  return (
    <ManagedSite domain={domain}>
      {(settings) => (
        <RecipePage
          recipeId={SITE_RENEW_RECIPE}
          options={{ title: `Renew the certificate for ${settings.domain}`, back: BACK, start: { domain: settings.domain }, locked: ["domain"] }}
        />
      )}
    </ManagedSite>
  );
}

/** Finds the panel's site for a domain, or explains why there isn't one. */
function ManagedSite({ domain, children }: { domain: string; children: (settings: SiteSettings, entry: SiteEntry) => ReactNode }) {
  const sites = useSites();
  if (sites.isPending) return <LoadingState />;
  if (sites.isError) return <ErrorState message={sites.error.message} />;
  const entry = sites.data.sites.find((s) => s.managed && s.settings?.domain === domain);
  const settings = entry?.settings;
  if (!entry || !settings) {
    return (
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        <Link to="/sites" className="flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft aria-hidden className="h-4 w-4" />
          Sites
        </Link>
        <ErrorState message={`The panel has no site for ${domain}. It may have been deleted, or set up outside the panel.`} />
      </div>
    );
  }
  return children(settings, entry);
}
