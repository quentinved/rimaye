// The service worker of the offline areas (offline-areas.ts), built by build.ts as /sw.js. It stands between the
// page and the network, which is why it calls fetch outside web/src/sites: it passes the page's own requests on,
// and answers them from what this browser keeps when there is no network. The page itself and the files it loads,
// the tiles an area kept, the area's itineraries and the itinerary pages opened. Registered only once someone keeps
// an area, and never inside the iPhone app, which keeps its own (ios/Versant/Offline/PageServer.swift).
import { routeOfPath } from './address.ts';
import { AREAS, PAGES, TILES, bboxIn, keepable, keyOf, NAMES_TILEJSON, offlineAnswer } from './offline.ts';
import type { AreaPack, KeptPack } from './offline.ts';

// build.ts: the page and every file it loads at start, by their hashed names, and the build they belong to.
declare const SHELL: readonly string[];
declare const BUILD: string;

interface ExtendableEvent extends Event {
  waitUntil(work: Promise<unknown>): void;
}
interface FetchEvent extends ExtendableEvent {
  readonly request: Request;
  respondWith(answer: Response | Promise<Response>): void;
}
interface WorkerScope {
  addEventListener(type: 'install' | 'activate' | 'message', listener: (e: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (e: FetchEvent) => void): void;
  skipWaiting(): Promise<void>;
  readonly clients: { claim(): Promise<void> };
}
const worker = globalThis as unknown as WorkerScope;
const SHELL_CACHE = `shell-${BUILD}`;
/** The itinerary pages opened last, kept whole to open again with no network: as many as on the phone. */
const PAGES_KEPT = 300;
const NO_NETWORK = 'pas de réseau, et rien de gardé hors ligne ici';

worker.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => worker.skipWaiting()),
  );
});

worker.addEventListener('activate', (e) => {
  const old = (names: string[]): Promise<boolean[]> =>
    Promise.all(names.filter((n) => n.startsWith('shell-') && n !== SHELL_CACHE).map((n) => caches.delete(n)));
  e.waitUntil(
    caches
      .keys()
      .then(old)
      .then(() => worker.clients.claim()),
  );
});

// The page says when it kept or removed an area: the itineraries are read again at the next call.
let packs: Promise<KeptPack[]> | null = null;
worker.addEventListener('message', () => {
  packs = null;
});

async function readPacks(): Promise<KeptPack[]> {
  const cache = await caches.open(AREAS);
  const kept = await Promise.all(
    (await cache.keys()).map(async (req) => {
      const bounds = bboxIn(req.url);
      const pack = (await (await cache.match(req))?.json().catch(() => null)) as AreaPack | null;
      return bounds && pack ? { bounds, pack } : null;
    }),
  );
  return kept.filter((p) => p !== null);
}

/** The network, given up after `ms`: in the mountains a phone often has a signal that carries nothing. */
async function network(req: Request, ms: number): Promise<Response> {
  const timer = new AbortController();
  const id = setTimeout(() => timer.abort(), ms);
  try {
    return await fetch(req, { signal: timer.signal });
  } finally {
    clearTimeout(id);
  }
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function api(req: Request, url: URL): Promise<Response> {
  const page = /^\/api\/(doc|place)\//.test(url.pathname);
  try {
    // No time limit here: some answers take long to work out (a confidence reading, a trip of several days).
    const res = await fetch(req);
    if (page && res.ok) void keepPage(req, res.clone());
    return res;
  } catch (err) {
    // The page let go of it (the map moved on): no network to stand in for.
    if (req.signal.aborted) throw err;
    const kept = page ? await (await caches.open(PAGES)).match(req) : undefined;
    if (kept) return kept;
    packs ??= readPacks();
    const answer = offlineAnswer(url.pathname, url.searchParams, await packs);
    return answer === null ? json({ error: NO_NETWORK }, 503) : json(answer);
  }
}

async function keepPage(req: Request, res: Response): Promise<void> {
  const cache = await caches.open(PAGES);
  await cache.delete(req); // put again at the end: the cache lists its entries oldest first
  await cache.put(req, res);
  const all = await cache.keys();
  await Promise.all(all.slice(0, Math.max(0, all.length - PAGES_KEPT)).map((k) => cache.delete(k)));
}

async function tile(req: Request): Promise<Response> {
  const cache = await caches.open(TILES);
  const key = keyOf(req.url);
  // The one answer of these sites that changes under the same address: asked fresh, kept for the days without.
  if (req.url === NAMES_TILEJSON) {
    try {
      const res = await network(req, 8000);
      if (res.ok) void cache.put(key, res.clone());
      return res;
    } catch {
      return (await cache.match(key)) ?? Response.error();
    }
  }
  const kept = await cache.match(key);
  if (kept) return kept;
  // What a site answers past the edge of what it has: the map draws the layer below, or the coarser terrain.
  return fetch(req).catch(() => new Response(null, { status: 404 }));
}

/** The page: fresh when there is network, the copy of this build without. A route's own page has no copy: the app
 * opens on that route instead. */
async function page(req: Request): Promise<Response> {
  try {
    return await network(req, 6000);
  } catch {
    const kept = await caches.match(req, { ignoreSearch: true });
    const route = routeOfPath(new URL(req.url).pathname);
    return kept ?? (route ? Response.redirect(`/?doc=${encodeURIComponent(route)}`) : Response.error());
  }
}

worker.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    if (url.pathname.startsWith('/api/')) e.respondWith(api(req, url));
    else if (req.mode === 'navigate') e.respondWith(page(req));
    // The files of the page carry their content or their version in their name (MapLibre adds ?v= to its worker's
    // address): the copy kept with this build is the file.
    else e.respondWith(caches.match(req, { ignoreSearch: true }).then((kept) => kept ?? fetch(req)));
  } else if (keepable(req.url)) e.respondWith(tile(req));
});
