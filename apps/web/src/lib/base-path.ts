/**
 * The panel's base path (e.g. "/p-7f3a9c"), read from the <base href> the
 * API writes into index.html. Random per install, so it is never hard-coded.
 * Returns "" when the app is served at the root.
 */
export function readBasePath(baseHref: string | null | undefined): string {
  if (!baseHref) return "";
  const path = new URL(baseHref, "http://panel.invalid").pathname;
  return path.replace(/\/+$/, "");
}

/** Base path of the running page. */
export function basePath(): string {
  return readBasePath(document.querySelector("base")?.getAttribute("href"));
}
