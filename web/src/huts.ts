// Places to sleep on the map: huts with and without a warden, gîtes, shelters, bivouac spots and camps, as
// Camptocamp and Skitour list them (/api/stays). A marker opens the place's page: its beds and winter room,
// the itineraries from there, the weather.
import type { Map as MapLibreMap, Point, Popup } from 'maplibre-gl';
import { $, escapeHtml, fitPadding, fmtKm, fmtM, onPhone, placeKind, toast } from './ui.ts';
import { api } from './sites/versant.ts';
import { EMPTY, drawImages, geojsonSource, pictogram, viewBbox } from './map.ts';
import { HUT, NIGHTS, nightOf } from './nights.ts';
import type { Night } from './nights.ts';
import { haversine } from './geo.ts';
import type { LngLat } from './geo.ts';
import type { Place } from './types.ts';

/** A place to sleep as /api/stays gives it (`stays` in store.rs). */
interface StayProperties extends Place {
  warden: string | null;
  rank: number;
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
  open: (p: Place) => void;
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

export function createHuts(map: MapLibreMap, { open, busy, onToggle }: HutsOptions): Huts {
  let on = false;
  let abort: AbortController | null = null;
  // Kept as the server sent them: the map hands back a feature's lists flattened to text.
  let shown = new Map<number, StayProperties>();
  let tip: Popup | null = null;
  // The huts the card's arrows went through, each with how far it was from the one before: back retraces them.
  let walk: { hut: StayProperties; metres: number }[] = [];
  let step = -1;
  const here = (): StayProperties | undefined => walk[step]?.hut;

  drawImages((id) => (id === 'night-hut' ? pictogram(HOUSE) : id === 'night-camp' ? pictogram(TENT) : null));
  $('#huts-legend').innerHTML = Object.values(NIGHTS)
    .map((n) => `<span><i style="background:${n.color}"></i>${escapeHtml(n.word)}</span>`)
    .join('');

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

  // A box around the pointer, as for itineraries: an exact point finds nothing on 3D terrain.
  const at = (pt: Point): StayProperties | undefined => {
    const f = map.queryRenderedFeatures(
      [
        [pt.x - 10, pt.y - 10],
        [pt.x + 10, pt.y + 10],
      ],
      { layers: ['huts-dots'] },
    )[0];
    return f ? shown.get(Number(f.id)) : undefined;
  };

  function showTip(p: StayProperties): void {
    const night = nightOf(p.kind, p.warden);
    tip ??= new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'map-tip', offset: 14 });
    tip
      .setLngLat([p.lon, p.lat])
      .setHTML(
        `<i class="tip-bar" style="background:${night ? NIGHTS[night].color : ''}"></i>
        <small class="tip-kind">${escapeHtml(p.kind === 'hut' ? (HUT[p.warden ?? ''] ?? 'Hut') : placeKind(p.kind))}</small>
        <b>${escapeHtml(p.name)}</b>
        ${p.elevation ? `<span class="facts"><span>${fmtM(p.elevation)}</span></span>` : ''}`,
      )
      .addTo(map);
  }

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
    const { hut, metres } = s;
    // Landing beside the cards on the right, not under them: this card is one of them.
    const pad = fitPadding();
    const tray = $('.tray').getBoundingClientRect();
    const right = onPhone() || !tray.width ? pad.right : Math.max(pad.right, window.innerWidth - tray.left);
    map.flyTo({
      center: [hut.lon, hut.lat],
      offset: [(pad.left - right) / 2, (pad.top - pad.bottom) / 2],
      zoom: Math.max(map.getZoom(), 13),
      maxDuration: 3000,
      essential: true,
    });
    showTip(hut);
    const night = nightOf(hut.kind, hut.warden);
    const now = $<HTMLButtonElement>('#huts-card [data-hut="open"]');
    now.hidden = false;
    now.style.setProperty('--night', night ? NIGHTS[night].color : '');
    now.innerHTML = `<b>${escapeHtml(hut.name)}</b><small>${escapeHtml(
      [hut.elevation && fmtM(hut.elevation), `${fmtKm(metres)} ${i ? 'from the last' : 'away'}`]
        .filter(Boolean)
        .join(' · '),
    )}</small>`;
    $<HTMLButtonElement>('#huts-card [data-hut="back"]').disabled = i === 0;
    $<HTMLButtonElement>('#huts-card [data-hut="next"]').disabled = false;
  }

  // Nearest: the hut nearest the middle of the map, however far. Next: the nearest one not seen yet from the
  // hut on screen, so the arrows hop around a massif rather than back and forth across it.
  async function go(to: 'near' | 'next' | 'back'): Promise<void> {
    if (to === 'back') return show(step - 1);
    if (to === 'next' && step < walk.length - 1) return show(step + 1);
    if (to === 'near') [walk, step] = [[], -1];
    const from = here();
    const { lng, lat } = from ? { lng: from.lon, lat: from.lat } : map.getCenter();
    const card = $('#huts-card');
    card.setAttribute('aria-busy', 'true');
    const near = await api<StayProperties[]>('/api/stays/near', {
      lon: lng.toFixed(5),
      lat: lat.toFixed(5),
      limit: 20,
    })
      .catch((): StayProperties[] => [])
      .finally(() => card.removeAttribute('aria-busy'));
    const seen = new Set(walk.map((s) => `${s.hut.source}/${s.hut.id}`));
    const hut = near.find((p) => nightOf(p.kind, p.warden) && !seen.has(`${p.source}/${p.id}`));
    if (!hut) return toast(near.length ? 'Every hut around here has been seen.' : 'No hut found.');
    walk = [...walk.slice(0, step + 1), { hut, metres: haversine([lng, lat], [hut.lon, hut.lat]) }];
    show(walk.length - 1);
  }

  $('#huts-card').addEventListener('click', (e) => {
    const to = (e.target as Element).closest<HTMLElement>('[data-hut]')?.dataset.hut;
    if (to === 'open') {
      const hut = here();
      if (hut) open(hut);
    } else if (to === 'near' || to === 'next' || to === 'back') void go(to);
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
      if (on && map.getZoom() < MIN_ZOOM) toast('Zoom in to see the huts.');
      void refresh();
      onToggle();
    },
  };
}
