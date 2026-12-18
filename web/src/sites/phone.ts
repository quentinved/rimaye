// The iPhone app (ios/), when this page runs inside it: the app serves it at versant://map/ with its API, and keeps
// the tiles of the areas people download for the days without network. The sites below are asked through the app,
// which answers from those areas first; their terms allow keeping their tiles (ios/Versant/Offline/Tiles.swift).
export const KEPT: ReadonlySet<string> = new Set([
  'tiles.mapterhorn.com',
  'data.geopf.fr',
  'wmts.geo.admin.ch',
  'tiles.openfreemap.org',
]);
const APP = 'versant://map';
// The address people know the map by: a link shared from inside the app opens there.
const PUBLIC = 'https://versant.quentinvedrenne.com';

// True when the page runs inside the iPhone app; in its terrain worker too, whose address is the page's.
const inApp: boolean = globalThis.location?.protocol === 'versant:';

/** Where to ask for a tile: through the app for the sites it keeps, the site itself everywhere else. */
export function viaApp(url: string): string {
  if (!inApp || !url.startsWith('https://')) return url;
  return KEPT.has(new URL(url).host) ? `${APP}/net/${url.slice('https://'.length)}` : url;
}

// The app's handlers (ios/Versant/MapScreen.swift); an app build from before one has no such handler.
type Handler = { postMessage(message: unknown): void };
const handlers = (globalThis as { webkit?: { messageHandlers?: { offline?: Handler; follow?: Handler } } }).webkit
  ?.messageHandlers;
const offlineSheet = handlers?.offline;
const follow = handlers?.follow;

/** Opens the app's Offline sheet, to keep the area the map shows for the days without network; null outside it. */
export const keepOffline: (() => void) | null = offlineSheet ? () => offlineSheet.postMessage('open') : null;

/** Hands a line, as GPX, to the app's Record tab, ready to start; null outside the app. `ref` is the itinerary's
 * "source/kind/id", or "line" for one drawn with Plan. */
export const followInApp: ((gpx: string, title: string, ref: string) => void) | null = follow
  ? (gpx, title, ref) => follow.postMessage({ gpx, title, ref })
  : null;

/** An address of this page as anyone can open it; inside the app the page's own is versant://map/... */
export const shareable = (href: string = location.href): string =>
  inApp && href.startsWith(APP) ? PUBLIC + href.slice(APP.length) : href;
