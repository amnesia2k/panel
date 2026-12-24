/** One published release of the panel. */
export interface PanelRelease {
  version: string;
  notes: string;
  url: string;
  publishedAt: string;
}

/** Where the newest release is looked up. GitHub today; swappable. */
export interface ReleaseSource {
  latest(): Promise<PanelRelease>;
}

export const RELEASE_SOURCE = Symbol('RELEASE_SOURCE');
