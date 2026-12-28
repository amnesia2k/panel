import type { FinalEditOptions } from "@/features/setup/components/recipe-page";
import type { FormValues } from "@/features/setup/recipe-form";
import { CUSTOM_CONFIG_INPUT, defaultFileName, plannedConfig } from "../site-form";

/**
 * The site form's last step: the Nginx configuration the preview ends
 * with, to change before applying (headers a CDN wants, a rate limit).
 */
export function configStep(current?: string): FinalEditOptions {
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
export function fileNamePlaceholder(name: string, values: FormValues): string | undefined {
  return name === "file_name" && typeof values.domain === "string" ? defaultFileName(values.domain) || undefined : undefined;
}
