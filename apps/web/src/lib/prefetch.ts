/**
 * Lets a route loader start loading a page's data without making
 * navigation wait for it. Awaiting it kept the old page on screen until the
 * slowest request answered (the setup catalog checks ~30 recipes on the
 * server), so a click felt dead for seconds. Every page shows its own
 * loading state instead, and hovering a link (defaultPreload: "intent")
 * still starts the requests early. prefetchQuery never rejects.
 */
export function inBackground(...started: Promise<unknown>[]): void {
  void Promise.all(started);
}
