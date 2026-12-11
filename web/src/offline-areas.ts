// Offline areas in the browser, listed in the Saved tab: the map an area needs is fetched into Cache Storage, and the
// service worker (sw.ts) answers from it with no network. Which sites may be kept, and how much: offline.ts.
// Inside the iPhone app the app keeps its own areas (ios/Versant/Offline): nothing here runs there.
import type { Map as MapLibreMap } from 'maplibre-gl';
import { $, ICON, closest, escapeHtml, fitPadding, readStored, toast, writeStored } from './ui.ts';
import {
  AREAS,
  MAX_TERRAIN,
  NAMES_TILEJSON,
  PAGES,
  PHOTO_MAX_ZOOM,
  TILES,
  areaKey,
  areaName,
  areaTiles,
  estimate,
  groundOf,
  keyOf,
  kmAcross,
  terrainCount,
} from './offline.ts';
import type { AreaPack, KeptTile } from './offline.ts';
import type { Bounds } from './sites/aerial.ts';
import { fetchToKeep } from './sites/http.ts';
import { api } from './sites/versant.ts';
import { savedPages } from './saved.ts';

/** An area kept on this device. `done`: every tile arrived; a stopped download is listed, to finish later. */
interface Area {
  id: string;
  name: string;
  bounds: Bounds;
  photoZoom: number;
  created: number;
  bytes: number;
  /** How many itineraries were kept with it; null when our server could not give them. */
  routes: number | null;
  done: boolean;
}

const STORE = 'versant.offline';
const JSON_TYPE = { 'content-type': 'application/json' };

const supported =
  isSecureContext &&
  'serviceWorker' in navigator &&
  'caches' in globalThis &&
  !navigator.userAgent.includes('VersantApp/');

const size = (bytes: number): string =>
  bytes >= 1e9
    ? `${(bytes / 1e9).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go`
    : `${Math.max(1, Math.round(bytes / 1e6)).toLocaleString('fr-FR')} Mo`;

export interface OfflineAreas {
  render(): void;
}

/** The Offline section of the Saved tab, the map tool that opens it and the "offline" badge. `show`: opens the
 *  Saved tab. */
export function createOfflineAreas(map: MapLibreMap, { show }: { show: () => void }): OfflineAreas {
  const box = $('#offline');
  const tool = $('.tool-dock [data-tool="offline"]');
  let areas = readStored<Area[]>(STORE, []);
  /** What the map shows, while its size is weighed before a download. */
  let plan: { bounds: Bounds; free: number | null } | null = null;
  let running: { id: string; stop: AbortController; done: number; total: number; bytes: number } | null = null;

  const badge = document.createElement('div');
  badge.className = 'offline-badge glass';
  badge.setAttribute('role', 'status');
  document.body.append(badge);
  const network = (): void => {
    badge.hidden = navigator.onLine;
    badge.textContent = 'Hors ligne';
    badge.title = areas.length
      ? 'Pas de réseau\u00a0: tes zones gardées hors ligne restent sur la carte'
      : 'Pas de réseau\u00a0: la carte ne charge plus rien';
  };
  addEventListener('online', network);
  addEventListener('offline', network);
  network();

  const save = (): void => {
    writeStored(STORE, areas);
    // The service worker reads the itineraries again at its next answer.
    navigator.serviceWorker?.controller?.postMessage('areas');
    network();
  };

  // The service worker is there only for those who keep an area: nobody else's page passes through it.
  if (supported) {
    if (areas.length) void navigator.serviceWorker.register('/sw.js');
    else
      void navigator.serviceWorker.getRegistration().then(async (r) => {
        if (r) return void r.unregister();
        for (const c of await caches.keys()) if (c.startsWith('shell-')) await caches.delete(c);
      });
    tool.hidden = false;
  } else if (navigator.userAgent.includes('VersantApp/')) {
    box.closest('section')?.querySelector('.offline-title')?.remove();
    box.remove();
  }

  async function prepare(): Promise<void> {
    const { lng, lat } = map.getCenter();
    const canvas = map.getCanvas();
    const camera = { zoom: map.getZoom(), lat, lon: lng, pitch: map.getPitch() };
    const estimated = await navigator.storage?.estimate?.().catch(() => null);
    const free = estimated?.quota != null ? estimated.quota - (estimated.usage ?? 0) : null;
    plan = { bounds: groundOf(camera, canvas.clientWidth, canvas.clientHeight), free };
    render();
  }

  function render(): void {
    if (!box.isConnected) return;
    if (!supported) {
      box.innerHTML = '<p class="empty">Ce navigateur ne peut pas garder la carte pour s’en servir sans réseau.</p>';
      return;
    }
    let head = '';
    if (running) {
      head = `<div class="offline-run"><progress max="${running.total}" value="${running.done}"></progress>
        <p class="offline-size">${running.done.toLocaleString('fr-FR')} sur ${running.total.toLocaleString('fr-FR')} · ${size(running.bytes)}</p>
        <div class="button-row"><button type="button" class="pill" data-offline="stop">Arrêter</button></div></div>`;
    } else if (plan) {
      const zoom = Number(box.querySelector<HTMLSelectElement>('#offline-zoom')?.value) || PHOTO_MAX_ZOOM;
      const tooLarge = terrainCount(plan.bounds) > MAX_TERRAIN;
      const bytes = estimate(areaTiles(plan.bounds, undefined, zoom));
      const noRoom = plan.free !== null && bytes > plan.free * 0.9;
      const option = (z: number, label: string): string =>
        `<option value="${z}"${z === zoom ? ' selected' : ''}>${label}</option>`;
      head = `<div class="offline-plan">
        <p><b>Ce que la carte montre</b>, environ ${kmAcross(plan.bounds)}&nbsp;km de côté&nbsp;: le relief, les photos d’IGN et de swisstopo, les noms et les sentiers, les itinéraires et les refuges.</p>
        <label class="field"><span>Photos</span><select id="offline-zoom">
          ${option(16, 'Les plus nettes')}${option(15, 'Moyennes')}${option(14, 'Légères')}
        </select></label>
        <p class="offline-size">${
          tooLarge
            ? 'Zone trop grande à garder&nbsp;: zoome un peu et réessaie.'
            : `Environ ${size(bytes)}${plan.free !== null ? ` · il reste ${size(plan.free)} pour Rimaye sur cet appareil` : ''}`
        }</p>
        ${noRoom && !tooLarge ? '<p class="offline-size">Pas assez de place&nbsp;: choisis des photos plus légères ou une zone plus petite.</p>' : ''}
        <div class="button-row">
          <button type="button" class="pill primary" data-offline="start"${tooLarge || noRoom ? ' disabled' : ''}>Télécharger</button>
          <button type="button" class="pill" data-offline="cancel">Annuler</button>
        </div></div>`;
    } else {
      head = `<div class="button-row"><button type="button" class="pill" data-offline="plan">${ICON.download}<span>Garder cette zone hors ligne</span></button></div>`;
    }
    const rows = areas
      .map((a) => {
        const what = a.done
          ? [size(a.bytes), new Date(a.created).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })]
              .concat(a.routes === null ? 'sans les itinéraires' : `${a.routes.toLocaleString('fr-FR')} itinéraires`)
              .join(' · ')
          : `Téléchargement arrêté · ${size(a.bytes)}`;
        return `<li class="card-row">
          <button type="button" class="card" data-offline-see="${a.id}">
            <span class="card-bar" style="background:var(--accent)"></span>
            <span class="card-body"><b>${escapeHtml(a.name)}</b><small>${escapeHtml(what)}</small></span>
          </button>
          ${a.done || running ? '' : `<button type="button" class="pill" data-offline-resume="${a.id}">Reprendre</button>`}
          <button type="button" class="icon-btn" data-offline-remove="${a.id}" aria-label="Supprimer la zone ${escapeHtml(a.name)} de cet appareil"${running?.id === a.id ? ' disabled' : ''}>${ICON.trash}</button>
        </li>`;
      })
      .join('');
    box.innerHTML = `${head}${rows ? `<ul class="list">${rows}</ul>` : ''}
      <p class="footnote">Sans réseau, la carte d’une zone gardée s’ouvre avec son relief, ses photos d’IGN et de swisstopo, ses noms, ses itinéraires et tes pages enregistrées. Les photos d’Esri et les autres cartes ne peuvent pas être gardées&nbsp;: leur place reste vide. Sur iPhone, Safari efface ce que garde un site qui n’est pas sur l’écran d’accueil après quelques semaines sans visite&nbsp;: ajoute Rimaye à l’écran d’accueil.</p>`;
  }

  /** Fetches an area into the browser: its tiles, its itineraries, and the pages saved. Tiles already kept are not
   *  asked again, so a stopped download goes on where it stopped. */
  async function keep(area: Area): Promise<void> {
    const stop = new AbortController();
    const signal = stop.signal;
    running = { id: area.id, stop, done: 0, total: 1, bytes: 0 };
    render();
    void navigator.storage.persist?.();
    await navigator.serviceWorker.register('/sw.js').catch(() => null);
    const tiles = await caches.open(TILES);
    let failure: string | null = null;
    let missing = 0;
    try {
      // The names' TileJSON says where this week's tiles are: asked fresh, kept for the page to read offline.
      const res = await fetchToKeep(NAMES_TILEJSON, signal);
      const tileJson = await res.text();
      await tiles.put(NAMES_TILEJSON, new Response(tileJson, { headers: JSON_TYPE }));
      const names = (JSON.parse(tileJson) as { tiles?: string[] }).tiles?.[0];
      const list = areaTiles(area.bounds, names, area.photoZoom);
      running.total = list.length + 1; // the last step is the itineraries
      // OpenFreeMap takes 4 requests at a time, the terrain with it; the photo sites more, swisstopo's spaced out
      // under its 1,200 a minute.
      const photo = (t: KeptTile): boolean => t.layer === 'photo';
      let swisstopo = 0;
      const one = async (t: KeptTile): Promise<void> => {
        const key = keyOf(t.url);
        const kept = await tiles.match(key);
        if (kept) return void (running && (running.bytes += Number(kept.headers.get('content-length')) || 0));
        if (t.url.startsWith('https://wmts.geo.admin.ch/')) {
          const now = Date.now();
          const at = Math.max(swisstopo, now);
          swisstopo = at + 55;
          if (at > now) await new Promise((r) => setTimeout(r, at - now));
        }
        const res = await fetchToKeep(t.url, signal);
        // Past the edge of a site's pictures, or past the zoom where its terrain detail stops: nothing to keep.
        if ([204, 400, 404].includes(res.status)) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.arrayBuffer();
        const headers = {
          'content-type': res.headers.get('content-type') ?? '',
          'content-length': `${body.byteLength}`,
        };
        await tiles.put(key, new Response(body, { headers }));
        if (running) running.bytes += body.byteLength;
      };
      const inTurns = async (todo: KeptTile[], parallel: number): Promise<void> => {
        let next = 0;
        const lane = async (): Promise<void> => {
          for (let t = todo[next++]; t && !signal.aborted; t = todo[next++]) {
            try {
              await one(t);
            } catch (err) {
              if (err instanceof DOMException && err.name === 'QuotaExceededError') {
                failure = 'Plus de place sur cet appareil. Ce qui est arrivé est gardé.';
                stop.abort();
              } else missing++;
            }
            if (running) running.done++;
            if (running && running.done % 25 === 0) render();
          }
        };
        await Promise.all(Array.from({ length: parallel }, lane));
      };
      await inTurns(
        list.filter((t) => !photo(t)),
        4,
      );
      await inTurns(list.filter(photo), 8);
      if (!signal.aborted) {
        const pack = await api<AreaPack>('/api/area', { bbox: area.bounds.join(',') }, signal).catch(() => null);
        if (pack) {
          await (
            await caches.open(AREAS)
          ).put(areaKey(area.id, area.bounds), new Response(JSON.stringify(pack), { headers: JSON_TYPE }));
          area.routes = pack.routes.length;
          area.name = areaName(pack) ?? area.name;
        }
        await keepSavedPages(signal);
      }
    } catch (err) {
      if (!signal.aborted) failure = `Le téléchargement s’est arrêté (${err instanceof Error ? err.message : err}).`;
    }
    area.done = !signal.aborted && !failure && missing === 0;
    area.bytes = running.bytes;
    running = null;
    areas = [area, ...areas.filter((a) => a.id !== area.id)];
    save();
    render();
    if (failure) toast(failure);
    else if (missing)
      toast(`${missing} tuiles ne sont pas arrivées. Ce qui est arrivé est gardé\u00a0: reprends plus tard.`);
    else if (area.done) toast(`« ${area.name} » est gardée sur cet appareil.`);
  }

  /** The pages saved (Saved tab), whole, for the service worker to give back with no network. */
  async function keepSavedPages(signal: AbortSignal): Promise<void> {
    const pages = await caches.open(PAGES);
    for (const p of savedPages()) {
      const path = p.kind === 'place' ? `/api/place/${p.source}/${p.id}` : `/api/doc/${p.source}/${p.kind}/${p.id}`;
      const doc = await api(path, {}, signal).catch(() => null);
      if (doc) await pages.put(path, new Response(JSON.stringify(doc), { headers: JSON_TYPE }));
    }
  }

  /** Takes an area off this device, except the tiles another area still needs. The last one takes everything. */
  async function remove(area: Area): Promise<void> {
    areas = areas.filter((a) => a.id !== area.id);
    save();
    render();
    if (!areas.length) {
      // The page's own copy stays while this page is open: keeping an area again before leaving brings the same
      // service worker back, without installing it again. The next visit with no area takes it away.
      await Promise.all([TILES, AREAS, PAGES].map((c) => caches.delete(c)));
      await (await navigator.serviceWorker.getRegistration())?.unregister();
      return;
    }
    const needed = new Set(areas.flatMap((a) => areaTiles(a.bounds, undefined, a.photoZoom)).map((t) => keyOf(t.url)));
    const tiles = await caches.open(TILES);
    for (const t of areaTiles(area.bounds, undefined, area.photoZoom))
      if (!needed.has(keyOf(t.url))) await tiles.delete(keyOf(t.url));
    await (await caches.open(AREAS)).delete(areaKey(area.id, area.bounds));
  }

  box.addEventListener('change', (e) => {
    if ((e.target as HTMLElement).id === 'offline-zoom') render();
  });
  document.addEventListener('click', (e) => {
    const b = closest(e, '[data-offline], [data-offline-see], [data-offline-resume], [data-offline-remove]');
    const area = areas.find(
      (a) => a.id === (b?.dataset.offlineSee ?? b?.dataset.offlineResume ?? b?.dataset.offlineRemove),
    );
    if (closest(e, '.tool-dock [data-tool="offline"]')) {
      show();
      void prepare().then(() => box.scrollIntoView({ block: 'nearest' }));
    } else if (!b) return;
    else if (b.dataset.offline === 'plan') void prepare();
    else if (b.dataset.offline === 'cancel') {
      plan = null;
      render();
    } else if (b.dataset.offline === 'stop') running?.stop.abort();
    else if (b.dataset.offline === 'start' && plan && !running) {
      const zoom = Number($<HTMLSelectElement>('#offline-zoom', box).value) || PHOTO_MAX_ZOOM;
      const { bounds } = plan;
      plan = null;
      const [w, s, e, n] = bounds;
      const lat = (s + n) / 2;
      const lon = (w + e) / 2;
      void keep({
        id: Date.now().toString(36),
        name: `Zone autour de ${Math.abs(lat).toFixed(2)}°\u202f${lat < 0 ? 'S' : 'N'}, ${Math.abs(lon).toFixed(2)}°\u202f${lon < 0 ? 'O' : 'E'}`,
        bounds,
        photoZoom: zoom,
        created: Date.now(),
        bytes: 0,
        routes: null,
        done: false,
      });
    } else if (area && b.dataset.offlineSee) map.fitBounds(area.bounds, { padding: fitPadding() });
    else if (area && b.dataset.offlineResume && !running) void keep(area);
    else if (area && b.dataset.offlineRemove && running?.id !== area.id) void remove(area);
  });

  render();
  return { render };
}
