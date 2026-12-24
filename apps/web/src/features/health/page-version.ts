/**
 * The panel version this browser tab was opened against: the first one
 * /health reported after the page loaded. The page is one bundle loaded
 * once, so after an update the tab keeps running the old screens until it
 * is reloaded; logging out and in doesn't fetch them. Comparing what the
 * server runs now with this tells the tab it is out of date.
 */
const pageLoad: { version?: string } = {};

/** Remembers the first version seen; later calls keep the first. */
export function rememberPageVersion(version: string | undefined): void {
  if (version && pageLoad.version === undefined) pageLoad.version = version;
}

/** The version the tab was opened against, once known. */
export function pageVersion(): string | undefined {
  return pageLoad.version;
}

/** True when the server now runs a different version than the tab was opened against. */
export function isStalePage(openedWith: string | undefined, running: string | undefined): boolean {
  return Boolean(openedWith && running && openedWith !== running);
}
