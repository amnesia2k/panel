/** "v0.5.1" for a release; a build from a checkout says so in words. */
export function formatPanelVersion(version: string): string {
  return /^\d/.test(version) ? `v${version}` : `${version} build`;
}
