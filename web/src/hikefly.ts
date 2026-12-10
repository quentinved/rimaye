// Hike & fly: the walks up to a take-off (/api/hikefly, built by server/src/hikefly.rs) on the map and in Explore
// while Flying is ticked, and a walk's page: the walk, the take-off and its launch card, the landing, the reports.
import type { FilterSpecification, Map as MapLibreMap, MapMouseEvent, Point, Popup } from 'maplibre-gl';
import type { FeatureCollection, Geometry } from 'geojson';
import {
  $,
  activityColor,
  escapeHtml,
  fitPadding,
  fmtKm,
  fmtM,
  focusHeading,
  onPhone,
  parkingRow,
  renderText,
} from './ui.ts';
import { estimateHours, formatDuration, frameRelief, lineLength, resample } from './geo.ts';
import type { LngLat } from './geo.ts';
import { facingOf, glide, sectorList, withTakeoffs } from './glide.ts';
import { EMPTY, geojsonSource, viewBbox } from './map.ts';
import { terrainAt } from './terrain.ts';
import { trackParts } from './track.ts';
import { card } from './catalog.ts';
import { api } from './sites/versant.ts';
import type { DocCard, DocGeometry, Navigate } from './types.ts';

/** A take-off or a landing as the server keeps it (`store::FlyingSite`). */
export interface FlyingSite {
  source: string;
  id: number;
  name: string;
  lon: number;
  lat: number;
  elevation?: number;
  /** The sectors the wind may blow from (N … NW), and those it must not. */
  wind_ok?: string[];
  wind_bad?: string[];
  /** Minutes on foot from the nearest car park. */
  minutes?: number;
  status?: string;
  url: string;
}

/** A walk as the map and the lists show it (`WALK` in store.rs). */
export interface WalkProperties {
  source: string;
  id: number;
  name: string;
  lon: number;
  lat: number;
  up: number | null;
  top: number | null;
  grade: string | null;
  areas: string[] | null;
  /** Camptocamp outings on the route that say paragliding. */
  flights: number;
  takeoff: string | null;
  takeoff_alt: number | null;
  landing_alt: number | null;
  has_line: boolean;
  /** A flying site's sheet tells the walk. */
  sheet: boolean;
}

/** A walk, whole, with the trip reports around it. */
export interface WalkDetail extends Omit<WalkProperties, 'takeoff'> {
  line: DocGeometry | null;
  walk: {
    route?: number;
    activities?: string[];
    /** The walk in the words of the take-off's sheet. */
    text?: string;
    /** The outing whose GPS track stands for a route with no line of its own. */
    track_of?: { id: number; title: string; author: string | null; date: string | null; license: string };
  };
  takeoff: FlyingSite | null;
  landing: FlyingSite | null;
  url: string;
  license: string;
  reports: DocCard[];
}

type WalkCollection = FeatureCollection<Geometry, WalkProperties>;

export interface HikeFlyOptions {
  /** True while Flying is the activity ticked in Lines. */
  flying: () => boolean;
  navigate: Navigate;
}

export interface HikeFly {
  /** Draws and lists the walks in view, or clears them when Flying is not ticked. */
  refresh(): void;
}

const WALKING = activityColor('hiking');
const FLYING = activityColor('paragliding');
// Further out the Alps hold a few hundred walks: their lines would hide the mountain.
const MIN_ZOOM = 9;
const LAYERS = ['hikefly-lines', 'hikefly-takeoffs'];

const ref = (w: Pick<WalkProperties, 'source' | 'id'>): string => `${w.source}/${w.id}`;

function walkCard(w: WalkProperties): string {
  const sub = w.takeoff ? `Walk up to ${w.takeoff}` : 'Walk up to the top';
  const top = w.takeoff_alt ?? w.top;
  const facts = [
    w.up && `<span>↑ ${fmtM(w.up)}</span>`,
    top && `<span>▲ ${fmtM(top)}</span>`,
    w.flights && `<span>${w.flights} ${w.flights === 1 ? 'flight' : 'flights'}</span>`,
    !w.has_line && '<span>No line drawn</span>',
  ]
    .filter(Boolean)
    .join('');
  return `<button type="button" class="card" data-hikefly="${escapeHtml(ref(w))}">
    <span class="card-bar" style="background:${WALKING}"></span>
    <span class="card-body"><b>${escapeHtml(w.name)}</b><small>${escapeHtml(sub)}</small><span class="facts">${facts}</span></span>
  </button>`;
}

export function createHikeFly(map: MapLibreMap, { flying, navigate }: HikeFlyOptions): HikeFly {
  let abort: AbortController | null = null;
  let shown = new Map<string, WalkProperties>();
  let tip: Popup | null = null;
  let open: WalkDetail | null = null;

  function addLayers(): void {
    if (map.getSource('hikefly')) return;
    const credit = {
      attribution:
        'Hike &amp; fly from <a href="https://www.camptocamp.org">Camptocamp</a> outings and <a href="https://federation.ffvl.fr">FFVL</a> sites',
    };
    map.addSource('hikefly', { type: 'geojson', data: EMPTY, ...credit });
    map.addSource('hikefly-open', { type: 'geojson', data: EMPTY });
    // Under Fly's take-off icons: a take-off is Fly's to open.
    const below = map.getLayer('fly-sites-halo') ? 'fly-sites-halo' : undefined;
    const walks: FilterSpecification = ['!=', ['geometry-type'], 'Point'];
    const line = (id: string, source: string, filter: FilterSpecification, width: number, extra = {}): void => {
      map.addLayer(
        {
          id,
          type: 'line',
          source,
          filter,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': WALKING, 'line-width': width, ...extra },
        },
        below,
      );
    };
    line('hikefly-casing', 'hikefly', walks, 5, { 'line-color': '#fff', 'line-opacity': 0.8 });
    line('hikefly-lines', 'hikefly', walks, 2.6);
    line('hikefly-open-line', 'hikefly-open', ['==', ['get', 'part'], 'walk'], 4.5);
    map.addLayer(
      {
        // The flight: a straight dashed stroke from the take-off down to the landing.
        id: 'hikefly-glide',
        type: 'line',
        source: 'hikefly-open',
        filter: ['==', ['get', 'part'], 'glide'],
        paint: { 'line-color': FLYING, 'line-width': 2, 'line-dasharray': [2, 1.5] },
      },
      below,
    );
    map.addLayer(
      {
        id: 'hikefly-takeoffs',
        type: 'circle',
        source: 'hikefly',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 3.5, 14, 6.5],
          'circle-color': FLYING,
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 1.5,
        },
      },
      below,
    );
    map.addLayer(
      {
        id: 'hikefly-landing',
        type: 'circle',
        source: 'hikefly-open',
        filter: ['==', ['get', 'part'], 'landing'],
        paint: { 'circle-radius': 6, 'circle-color': '#fff', 'circle-stroke-color': FLYING, 'circle-stroke-width': 3 },
      },
      below,
    );
  }
  if (map.isStyleLoaded()) addLayers();
  else map.once('style.load', addLayers);

  // Explore's list of walks: the panel lays it out, and only shows it while Flying is ticked alone.
  const list = (): HTMLElement | null => document.querySelector('#explore-hikefly');

  async function refresh(): Promise<void> {
    abort?.abort();
    if (document.body.dataset.view !== 'hikefly' && open) {
      open = null;
      if (map.getSource('hikefly-open')) geojsonSource(map, 'hikefly-open').setData(EMPTY);
    }
    const on = flying() && map.getZoom() >= MIN_ZOOM;
    const el = list();
    if (!on) {
      shown = new Map();
      if (map.getSource('hikefly')) geojsonSource(map, 'hikefly').setData(EMPTY);
      if (el) el.innerHTML = '';
      if (el && flying()) el.innerHTML = '<p class="empty">Zoom in on a valley to see its walks up to a take-off.</p>';
      return;
    }
    abort = new AbortController();
    try {
      const walks = await api<WalkCollection>('/api/hikefly', { bbox: viewBbox(map, 1.2, 80) }, abort.signal);
      shown = new Map(walks.features.map((f) => [ref(f.properties), f.properties]));
      if (map.getSource('hikefly')) geojsonSource(map, 'hikefly').setData(withTakeoffs(walks));
      if (el) {
        const first = walks.features.slice(0, 20).map((f) => walkCard(f.properties));
        el.innerHTML = first.length
          ? first.join('')
          : '<p class="empty">No walk up to a take-off is known in view yet.</p>';
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      if (el) el.innerHTML = `<p class="empty">The hike &amp; fly walks are offline (${escapeHtml(String(err))}).</p>`;
    }
  }

  // A box around the pointer: over 3D terrain an exact point finds nothing.
  const at = (pt: Point, layers: string[]): string | undefined => {
    const found = map.queryRenderedFeatures(
      [
        [pt.x - 8, pt.y - 8],
        [pt.x + 8, pt.y + 8],
      ],
      { layers: layers.filter((id) => map.getLayer(id)) },
    );
    const p = found[0]?.properties as Partial<WalkProperties> | undefined;
    return p?.source && p.id != null ? ref({ source: p.source, id: p.id }) : undefined;
  };
  // A take-off or a wind station under the finger is Fly's.
  const flyAt = (pt: Point): boolean =>
    map.queryRenderedFeatures(pt, { layers: ['fly-sites', 'wind-stations'].filter((id) => map.getLayer(id)) }).length >
    0;

  map.on('mousemove', (e: MapMouseEvent) => {
    if (!flying()) return;
    const w = shown.get(at(e.point, LAYERS) ?? '');
    if (!w) return void tip?.remove();
    tip ??= new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'map-tip', offset: 14 });
    tip
      .setLngLat(e.lngLat)
      .setHTML(
        `<i class="tip-bar" style="background:${WALKING}"></i>
        <small class="tip-kind">Hike &amp; fly${w.takeoff ? ` · to ${escapeHtml(w.takeoff)}` : ''}</small>
        <b>${escapeHtml(w.name)}</b>
        ${w.up ? `<span class="facts"><span>↑ ${fmtM(w.up)}</span></span>` : ''}
        <small class="tip-hint">Click for the walk, the take-off and the landing</small>`,
      )
      .addTo(map);
  });
  map.on('click', (e: MapMouseEvent) => {
    if (!flying() || e.defaultPrevented || flyAt(e.point)) return;
    const hit = at(e.point, LAYERS);
    if (!hit) return;
    e.preventDefault();
    tip?.remove();
    void show(hit);
  });
  map.on('moveend', () => void refresh());
  document.addEventListener('click', (e) => {
    const hit = (e.target as Element).closest<HTMLElement>('[data-hikefly]')?.dataset.hikefly;
    if (hit) void show(hit);
  });

  /** Flies to the walk, the take-off and the landing, relief included, in the part of the map no panel covers. */
  async function fly(w: WalkDetail): Promise<void> {
    const pts = trackParts(w.line).flatMap((p) => resample(p, 50).map((a): LngLat => [a.lng, a.lat]));
    pts.push([w.lon, w.lat]);
    if (w.landing) pts.push([w.landing.lon, w.landing.lat]);
    const lift = map.getTerrain()?.exaggeration ?? 0;
    const height = async (at: LngLat[]): Promise<number[]> => (await terrainAt(at)).map((t) => t.e * lift);
    const es = await height(pts);
    const ground = pts.map(([lng, lat], i) => ({ lng, lat, e: es[i] ?? NaN, slope: NaN }));
    if (open !== w) return;
    const c = map.getCanvas();
    const box = fitPadding();
    // A phone's sheet may stand higher than half the screen.
    if (onPhone()) box.bottom = Math.max(box.bottom, window.innerHeight - $('.sheet').getBoundingClientRect().top + 10);
    const padding = { top: 0, left: 0, right: 0, bottom: onPhone() ? box.bottom : 0 };
    const [bearing, pitch] = [map.getBearing(), 55];
    const view = { bearing, pitch, fov: map.getVerticalFieldOfView(), width: c.clientWidth, height: c.clientHeight };
    const fit = await frameRelief(ground, { ...view, padding, box, maxZoom: 14.5 }, height);
    if (fit && open === w) map.flyTo({ ...fit, bearing, pitch, padding, duration: 1600, essential: true });
  }

  function frame(w: WalkDetail): void {
    void fly(w);
    const glideLine = w.landing
      ? [
          {
            type: 'Feature' as const,
            properties: { part: 'glide' },
            geometry: {
              type: 'LineString' as const,
              coordinates: [
                [w.lon, w.lat],
                [w.landing.lon, w.landing.lat],
              ],
            },
          },
          {
            type: 'Feature' as const,
            properties: { part: 'landing' },
            geometry: { type: 'Point' as const, coordinates: [w.landing.lon, w.landing.lat] },
          },
        ]
      : [];
    geojsonSource(map, 'hikefly-open').setData({
      type: 'FeatureCollection',
      features: [
        ...(w.line
          ? [
              {
                type: 'Feature' as const,
                properties: { part: 'walk' },
                geometry: { type: 'MultiLineString' as const, coordinates: trackParts(w.line) },
              },
            ]
          : []),
        ...glideLine,
      ],
    });
  }

  function launchButton(w: WalkDetail): string {
    const t = w.takeoff;
    if (t?.source === 'ffvl')
      return `<button type="button" class="pill primary" data-fly-site="${t.id}">Launch card</button>`;
    const facing = facingOf(t?.wind_ok);
    return `<button type="button" class="pill primary" data-fly-spot="${w.lon.toFixed(5)},${w.lat.toFixed(5)}" data-fly-name="${escapeHtml(t?.name ?? w.name)}"${facing == null ? '' : ` data-fly-facing="${facing}"`}>Launch card</button>`;
  }

  function takeoffBlock(w: WalkDetail): string {
    const t = w.takeoff;
    const STATUS: Record<string, string> = {
      actif_autorisation_systematique_requise: 'An authorisation is needed before every flight here.',
      interdit_sauf_autorisation: 'Flying here is forbidden unless you hold an authorisation.',
      non_praticable_temporaire: 'This take-off is closed for now.',
    };
    const winds = !t?.wind_ok?.length
      ? ''
      : t.wind_ok.length >= 8
        ? '<p>It faces every way: it can be launched in a wind from any side.</p>'
        : `<p>It takes the wind from ${escapeHtml(sectorList(t.wind_ok))}${t.wind_bad?.length ? `, not from ${escapeHtml(sectorList(t.wind_bad))}` : ''}.</p>`;
    const body = t
      ? `<div class="park"><span><b>${escapeHtml(t.name)}</b><small>${escapeHtml([t.elevation && fmtM(t.elevation), t.source === 'ffvl' ? 'FFVL site' : 'Camptocamp take-off'].filter(Boolean).join(' · '))}</small></span><a href="${escapeHtml(t.url)}" target="_blank" rel="noopener">${t.source === 'ffvl' ? 'FFVL sheet' : 'Camptocamp'}</a></div>
        ${winds}${t.status && STATUS[t.status] ? `<p class="note">${STATUS[t.status]}</p>` : ''}`
      : '<p class="note">No take-off is on record where this walk ends: the launch card reads the slope at its top from the terrain, so check it on the ground.</p>';
    return `<section><h3>The take-off</h3>${body}<div class="button-row">${launchButton(w)}</div></section>`;
  }

  function landingBlock(w: WalkDetail): string {
    const l = w.landing;
    if (!l)
      return '<section><h3>The landing</h3><p class="note">No landing is on record near this take-off. Find one before you walk up.</p></section>';
    const g = glide({ lon: w.lon, lat: w.lat, elevation: w.takeoff?.elevation ?? w.top ?? undefined }, l);
    const how =
      g.drop != null && g.ratio != null
        ? `It is ${fmtKm(g.metres)} from the take-off and ${fmtM(g.drop)} lower, a glide of ${g.ratio} to 1 in still air.`
        : `It is ${fmtKm(g.metres)} from the take-off.`;
    return `<section><h3>The landing</h3>${parkingRow(l.name, [l.elevation && fmtM(l.elevation), l.source === 'ffvl' ? 'FFVL site' : 'Camptocamp landing'].filter(Boolean).join(' · '), [l.lon, l.lat])}<p>${how}</p></section>`;
  }

  function walkBlock(w: WalkDetail): string {
    const start = trackParts(w.line)[0]?.[0];
    const metres = trackParts(w.line).reduce((sum, p) => sum + lineLength(p), 0);
    const pace =
      metres && w.up
        ? `<p>About ${formatDuration(estimateHours(metres, w.up, 0, 'hike'))} on foot for ${fmtKm(metres)} and ${fmtM(w.up)} up, at a hiker's pace (DIN 33466). With a wing on your back, yours will differ.</p>`
        : '';
    const track = w.walk.track_of;
    return `<section><h3>The walk</h3>
      ${pace}
      ${w.walk.text ? `<div class="text">${renderText(w.walk.text)}</div><p class="credit">The walk as the take-off's FFVL sheet tells it.</p>` : ''}
      ${start ? parkingRow('Where the walk starts', 'The start of the line', start, w.name) : ''}
      ${track ? `<p class="note">This route has no line of its own: the map shows the GPS track of <button type="button" data-doc="c2c/outing/${track.id}"><b>${escapeHtml(track.title)}</b></button>${track.author ? ` by ${escapeHtml(track.author)}` : ''}, as it was recorded.</p>` : ''}
      ${w.walk.route ? `<div class="button-row"><button type="button" class="pill" data-doc="c2c/route/${w.walk.route}">The route's page</button></div>` : ''}
    </section>`;
  }

  function render(w: WalkDetail): void {
    const top = w.takeoff?.elevation ?? w.top;
    const tiles = [
      ['Ascent', w.up && fmtM(w.up)],
      ['Take-off', top && fmtM(top)],
      ['Landing', w.landing?.elevation && fmtM(w.landing.elevation)],
      ['Flights reported', w.flights || null],
    ].filter(([, v]) => v);
    const reports = w.reports.length
      ? w.reports.map(card).join('')
      : '<p class="empty">No Camptocamp outing around here says paragliding yet.</p>';
    const by = w.source === 'ffvl' ? 'FFVL' : 'Camptocamp contributors';
    $('#hikefly').innerHTML = `
      <header class="detail-head">
        <p class="eyebrow" style="color:${FLYING}">Hike &amp; fly</p>
        <h2 tabindex="-1">${escapeHtml(w.name)}</h2>
        <p class="sub">${escapeHtml((w.areas ?? []).join(' · '))}</p>
        <dl class="stat-grid">${tiles.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
      </header>
      ${walkBlock(w)}
      ${takeoffBlock(w)}
      ${landingBlock(w)}
      <section><h3>Trip reports</h3>${reports}</section>
      <p class="credit">Walk © ${by} · <a href="${escapeHtml(w.url)}" target="_blank" rel="noopener">${escapeHtml(w.license.replace(/-/g, ' '))}</a>. Take-offs and landings from <a href="https://federation.ffvl.fr" target="_blank" rel="noopener">FFVL</a> (Licence Ouverte 2.0) and Camptocamp (CC BY-SA 3.0). Trip reports © their authors on Camptocamp (CC BY-NC-ND 3.0). A walk ends at the take-off Camptocamp links it to, or one its line passes within 300 m of: check the take-off, the landing and the airspace before you go up.</p>`;
    focusHeading($('#hikefly'));
  }

  async function show(id: string): Promise<void> {
    const [source, n] = id.split('/');
    if (!source || !n) return;
    navigate('hikefly');
    $('#hikefly').innerHTML = '<div class="skeleton"></div><div class="skeleton short"></div>';
    try {
      const w = await api<WalkDetail>(`/api/hikefly/${encodeURIComponent(source)}/${Number(n)}`);
      open = w;
      render(w);
      frame(w);
    } catch (err) {
      $('#hikefly').innerHTML = `<p class="empty">Could not open this walk (${escapeHtml(String(err))}).</p>`;
    }
  }

  return { refresh: () => void refresh() };
}
