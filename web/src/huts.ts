// Places to sleep on the map: huts with and without a warden, gîtes, shelters, bivouac spots and camps, as
// Camptocamp and Skitour list them (/api/stays). A marker opens the place's page: its beds and winter room,
// the itineraries from there, the weather.
import type { Map as MapLibreMap, Point, Popup } from 'maplibre-gl';
import { $, $$, closest, escapeHtml, fitPadding, fmtKm, fmtM, onPhone, placeKind, tapBox, toast } from './ui.ts';
import { api } from './sites/versant.ts';
import { EMPTY, drawImages, geojsonSource, pictogram, viewBbox } from './map.ts';
import { press } from './controls.ts';
import { HUT, NIGHTS, dayOf, nightOf, openOn, pickHut } from './nights.ts';
import type { Keeping, Night, Open } from './nights.ts';
import { haversine } from './geo.ts';
import type { LngLat } from './geo.ts';
import type { Place } from './types.ts';

/** A place to sleep as /api/stays gives it (`stays` in store.rs), with when it is kept. */
interface StayProperties extends Place, Keeping {
  warden: string | null;
  rank?: number;
}

interface StayFeature {
  type: 'Feature';
  id: number;
  geometry: { type: 'Point'; coordinates: LngLat };
  properties: StayProperties & { night?: Night; color?: string };
}

interface StayCollection {
  type: 'FeatureCollection';
  features: StayFeature[];
}

export interface HutsOptions {
  /** Opens the place's page in the panel; `fly: false` when the camera is already on its way there. */
  open: (p: Place, options?: { fly?: boolean }) => void;
  /** Closes the place page the walk opened. */
  close: () => void;
  /** True while a click on the map belongs to the planner or to Fly. */
  busy: () => boolean;
  onToggle: () => void;
}

export interface Huts {
  readonly on: boolean;
  toggle(): void;
}

const HOUSE = ['m3 12 9-7 9 7', 'M6 10.5V19h12v-8.5', 'M10.5 19v-4.5h3V19'];
const TENT = ['M3 19h18', 'M5 19 12 6l7 13', 'M10 19l2-4 2 4'];
const LAYERS = ['huts-dots', 'huts-icons', 'huts-names'];
// Further out the Alps alone hold thousands: the markers would hide the mountain.
const MIN_ZOOM = 8.5;
// Surprise me never gives one of the last this many again.
const NOT_AGAIN = 6;
const key = (p: Place): string => `${p.source}/${p.id}`;
// What a night there is today, in words.
const TODAY: Record<Open, string> = {
  kept: 'Gardé aujourd’hui',
  room: 'Non gardé aujourd’hui, un local reste ouvert',
  open: 'Ouvert aujourd’hui, gardiennage non précisé',
  free: 'Ouvert aujourd’hui, sans gardien',
  key: 'Fermé à clé aujourd’hui, la clé est dans la vallée',
  closed: 'Fermé aujourd’hui',
  unknown: 'Ouverture non précisée, appelle avant',
};

export function createHuts(map: MapLibreMap, { open, close, busy, onToggle }: HutsOptions): Huts {
  let on = false;
  let abort: AbortController | null = null;
  // Kept as the server sent them: the map hands back a feature's lists flattened to text.
  let shown = new Map<number, StayProperties>();
  let tip: Popup | null = null;
  // The huts the card's arrows went through, each with how far it was from the one before: back retraces them.
  // `note`: what the card says of how it was picked, when closed huts were left out.
  let walk: { hut: StayProperties; metres: number; note: string }[] = [];
  let step = -1;
  const here = (): StayProperties | undefined => walk[step]?.hut;
  // Where Surprise me picks around: the middle of the map when the first one was asked, kept until the map is
  // moved by hand, as the camera flies to each hut it gives.
  let around: { lng: number; lat: number } | null = null;
  map.on('movestart', (e) => {
    if (e.originalEvent) around = null;
  });

  drawImages((id) => (id === 'night-hut' ? pictogram(HOUSE) : id === 'night-camp' ? pictogram(TENT) : null));
  // The nights the legend keeps, on the map and where the card's buttons fly to; none is all of them, every chip
  // lit (`press`).
  let only = new Set<string>();
  const legend = $('#huts-legend');
  legend.innerHTML = Object.entries(NIGHTS)
    .map(
      ([night, n]) =>
        `<button type="button" data-night="${night}" aria-pressed="true" title="${escapeHtml(n.word)}"><i class="dot" style="background:${n.color}"></i>${escapeHtml(n.short)}</button>`,
    )
    .join('');
  legend.addEventListener('click', (e) => {
    const night = closest(e, '[data-night]')?.dataset.night;
    if (!night) return;
    only = press(only, night, Object.keys(NIGHTS).length);
    for (const b of $$('[data-night]', legend))
      b.setAttribute('aria-pressed', String(!only.size || only.has(b.dataset.night ?? '')));
    for (const id of LAYERS) map.setFilter(id, only.size ? ['in', ['get', 'night'], ['literal', [...only]]] : null);
  });

  async function refresh(): Promise<void> {
    abort?.abort();
    if (!on || map.getZoom() < MIN_ZOOM) {
      shown = new Map();
      return void geojsonSource(map, 'huts').setData(EMPTY);
    }
    abort = new AbortController();
    try {
      const data = await api<StayCollection>('/api/stays', { bbox: viewBbox(map, 1.3, 80) }, abort.signal);
      data.features = data.features.filter((f) => {
        const night = nightOf(f.properties.kind, f.properties.warden);
        if (night) Object.assign(f.properties, { night, color: NIGHTS[night].color });
        return night !== null;
      });
      shown = new Map(data.features.map((f) => [f.id, f.properties]));
      geojsonSource(map, 'huts').setData(data);
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) console.warn('huts', err);
    }
  }

  const at = (pt: Point): StayProperties | undefined => {
    const f = map.queryRenderedFeatures(tapBox(pt, 10), { layers: ['huts-dots'] })[0];
    return f ? shown.get(Number(f.id)) : undefined;
  };

  function showTip(p: StayProperties): void {
    const night = nightOf(p.kind, p.warden);
    tip ??= new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'map-tip', offset: 14 });
    tip
      .setLngLat([p.lon, p.lat])
      .setHTML(
        `<i class="tip-bar" style="background:${night ? NIGHTS[night].color : ''}"></i>
        <small class="tip-kind">${escapeHtml(p.kind === 'hut' ? (HUT[p.warden ?? ''] ?? 'Refuge') : placeKind(p.kind))}</small>
        <b>${escapeHtml(p.name)}</b>
        <span class="facts">${p.elevation ? `<span>${fmtM(p.elevation)}</span>` : ''}<span>${escapeHtml(today(p))}</span></span>`,
      )
      .addTo(map);
  }

  const today = (p: StayProperties): string => TODAY[openOn(p, dayOf(new Date()))];

  map.on('mousemove', (e) => {
    if (!on) return;
    const p = at(e.point) ?? here();
    if (p) showTip(p);
    else tip?.remove();
  });

  function show(i: number): void {
    const s = walk[i];
    if (!s) return;
    step = i;
    const { hut, metres, note } = s;
    // The panel follows the walk, whatever tab it was on: the hut's page, as a click on it would open. First, so the
    // camera frames the hut beside the panel this brings back if it was closed.
    open(hut, { fly: false });
    // Landing beside the cards on the right, not under them: this card is one of them.
    const pad = fitPadding();
    const tray = $('.tray').getBoundingClientRect();
    const phone = onPhone();
    const right = phone || !tray.width ? pad.right : Math.max(pad.right, window.innerWidth - tray.left);
    map.flyTo({
      center: [hut.lon, hut.lat],
      // On a phone, camera padding: a tall offset under a pitched camera overshoots several times over (places.ts).
      ...(phone
        ? { padding: pad }
        : { offset: [(pad.left - right) / 2, (pad.top - pad.bottom) / 2] as [number, number] }),
      zoom: Math.max(map.getZoom(), 13),
      maxDuration: 3000,
      essential: true,
    });
    showTip(hut);
    const night = nightOf(hut.kind, hut.warden);
    $('#huts-card .hut-pick').hidden = false;
    const now = $<HTMLButtonElement>('#huts-card [data-hut="open"]');
    now.style.setProperty('--night', night ? NIGHTS[night].color : '');
    now.innerHTML = `<b>${escapeHtml(hut.name)}</b><small>${escapeHtml(
      [hut.elevation && fmtM(hut.elevation), `à ${fmtKm(metres)}${i ? ' du précédent' : ''}`]
        .filter(Boolean)
        .join(' · '),
    )}</small><small class="hut-open" data-open="${openOn(hut, dayOf(new Date()))}">${escapeHtml(today(hut))}</small>`;
    const said = $('#huts-card .hut-note');
    said.hidden = !note;
    said.textContent = note;
    $<HTMLButtonElement>('#huts-card [data-hut="back"]').disabled = i === 0;
    $<HTMLButtonElement>('#huts-card [data-hut="next"]').disabled = false;
  }

  // Unselect: the card, the map and the panel let go of the hut; Nearest or Next starts a new walk.
  function clear(): void {
    [walk, step] = [[], -1];
    tip?.remove();
    $('#huts-card .hut-pick').hidden = true;
    $('#huts-card .hut-note').hidden = true;
    $<HTMLButtonElement>('#huts-card [data-hut="back"]').disabled = true;
    close();
  }

  // Nearest: the hut nearest the middle of the map, however far. Next: the nearest one not seen yet from the
  // hut on screen, so the arrows hop around a massif rather than back and forth across it. Surprise me: any of the
  // nearest few around the middle of the map, never one of the last it gave. All three leave out a hut closed
  // today: one cannot sleep there.
  async function go(to: 'near' | 'next' | 'back' | 'surprise'): Promise<void> {
    if (to === 'back') return show(step - 1);
    if (to === 'next' && step < walk.length - 1) return show(step + 1);
    if (to === 'near') [walk, step] = [[], -1];
    const from = here();
    const middle = map.getCenter();
    if (to === 'surprise') around ??= { lng: middle.lng, lat: middle.lat };
    const { lng, lat } = to === 'surprise' && around ? around : from ? { lng: from.lon, lat: from.lat } : middle;
    const card = $('#huts-card');
    card.setAttribute('aria-busy', 'true');
    const near = await api<StayProperties[]>('/api/stays/near', {
      lon: lng.toFixed(5),
      lat: lat.toFixed(5),
      limit: 40,
    })
      .catch((): StayProperties[] => [])
      .finally(() => card.removeAttribute('aria-busy'));
    const seen = new Set(walk.slice(to === 'surprise' ? -NOT_AGAIN : 0).map((s) => key(s.hut)));
    const { hut, noWarden, closed } = pickHut(near, dayOf(new Date()), {
      skip: (p) => seen.has(key(p)) || (only.size > 0 && !only.has(nightOf(p.kind, p.warden) ?? '')),
      random: to === 'surprise' ? Math.random : undefined,
    });
    if (!hut)
      return toast(
        closed
          ? 'Tous les refuges autour sont fermés aujourd’hui, et aucun ne garde un local ouvert\u00a0: cherche plus loin.'
          : only.size
            ? 'Plus aucun hébergement des types affichés autour\u00a0: rallume les autres dans la légende des refuges.'
            : near.length
              ? 'Tous les refuges autour ont déjà été vus.'
              : 'Aucun refuge trouvé.',
      );
    // Asked for bivouacs alone, nobody expects a warden.
    const note =
      noWarden && (!only.size || only.has('guarded'))
        ? 'Aucun refuge autour n’est gardé aujourd’hui\u00a0: ce sont des locaux d’hiver et des refuges non gardés.'
        : closed
          ? `${closed > 1 ? `${closed} refuges fermés aujourd’hui ont été laissés de côté` : 'Un refuge fermé aujourd’hui a été laissé de côté'}.`
          : '';
    walk = [
      ...walk.slice(0, step + 1),
      { hut, metres: haversine(from ? [from.lon, from.lat] : [lng, lat], [hut.lon, hut.lat]), note },
    ];
    show(walk.length - 1);
  }

  $('#huts-card').addEventListener('click', (e) => {
    const to = (e.target as Element).closest<HTMLElement>('[data-hut]')?.dataset.hut;
    if (to === 'open') {
      const hut = here();
      if (hut) open(hut);
    } else if (to === 'clear') clear();
    else if (to === 'near' || to === 'next' || to === 'back' || to === 'surprise') void go(to);
  });

  // Before the itineraries' own click (app.ts creates this first): a hut on a line opens the hut.
  map.on('click', (e) => {
    if (!on || busy() || e.defaultPrevented) return;
    const p = at(e.point);
    if (!p) return;
    e.preventDefault();
    tip?.remove();
    open(p);
  });
  map.on('moveend', () => on && refresh());

  return {
    get on(): boolean {
      return on;
    },
    toggle(): void {
      on = !on;
      for (const id of LAYERS) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
      $('#huts-card').hidden = !on;
      if (!on) tip?.remove();
      if (on && map.getZoom() < MIN_ZOOM) toast('Zoome pour voir les refuges.');
      void refresh();
      onToggle();
    },
  };
}
