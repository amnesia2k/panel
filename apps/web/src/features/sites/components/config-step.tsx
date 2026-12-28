import type { FinalEditOptions } from "@/features/setup/components/recipe-page";
import type { FormValues } from "@/features/setup/recipe-form";
import { CUSTOM_CONFIG_INPUT, defaultFileName, plannedConfig } from "../site-form";

/**
 * The site form's last step: the Nginx configuration the preview ends
 * with, to change before applying (headers a CDN wants, a rate limit).
 */
export function configStep(current?: string, panel = false): FinalEditOptions {
  return {
    input: CUSTOM_CONFIG_INPUT,
    title: "Edit the configuration",
    description: panel ? (
      <>
        This is the file Nginx will serve the panel from, HTTPS included: the certificate is got first, so the panel is never
        served over plain http://. Add what you need (Cloudflare&apos;s <code>real_ip_header</code> lines, say), then continue to
        see the preview again. If nginx -t or the check at the end fails, the whole job is undone.
      </>
    ) : (
      <>
        This is the file Nginx will serve the site from, as you would write it before running certbot. Add or remove what you
        need, then continue to see the preview again. Leave HTTPS out: certbot adds the certificate&apos;s lines and the http://
        redirect when you apply. If nginx -t or the check at the end fails, the whole job is undone.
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
