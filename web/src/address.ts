// The addresses of the site's own pages (server/src/page.rs), read by the page and by its service worker.

/** The route a page of its own is about, as `?doc=` names it: `/itineraire/c2c-42/couloir-couturier` is
 *  `c2c/route/42`. Null anywhere else. */
export function routeOfPath(path: string): string | null {
  const [, source, id] = /^\/itineraire\/([a-z0-9]+)-(\d+)(?:\/|$)/.exec(path) ?? [];
  return source && id ? `${source}/route/${id}` : null;
}
