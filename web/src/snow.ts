// Neige & météo, a tool of the map's dock: the snow of the last three days or of the next three, from a weather
// model on a grid over the view (Open-Meteo), yesterday's snow cover seen from space (NASA GIBS, in map.ts's style),
// the snow depth measured at stations (/api/snow/stations), the 0 °C line on the relief, and the weather at the
// highest and lowest ground around the map's centre (meteo.ts).
import type {
  GeoJSONSource,
  ImageSource,
  Map as MapLibreMap,
  MapLayerMouseEvent,
  Popup,
  VectorTileSource,
} from 'maplibre-gl';
import { $, $$, closest, escapeHtml, fmtM } from './ui.ts';
import { api } from './sites/versant.ts';
import { openMeteoForecast } from './sites/open-meteo.ts';
import { flatViewBox } from './geo.ts';
import type { LngLat } from './geo.ts';
import { forecast } from './safety.ts';
import type { Hour } from './safety.ts';
import { createMeteo } from './meteo.ts';
import { ago } from './webcams.ts';
import { filming } from './story.ts';

// ---- Fresh snow: the rules ----

/** The steps (degrees) a fresh-snow grid snaps to, finest first: the finest models Open-Meteo runs here are 1 to 2 km. */
const STEPS = [0.025, 0.05, 0.1, 0.2, 0.4, 0.8, 1.6];
/** Nodes at most along a side: Open-Meteo counts each point as a call, and a view seen the first time asks for up to
 *  100 (a laptop's wide view, some 60). */
const NODES = 10;

/** A grid of points over a view: its first node (south-west), the step between nodes (degrees), its size. */
export interface Grid {
  west: number;
  south: number;
  step: number;
  cols: number;
  rows: number;
}

/** The grid a view's snow is read on: nodes on whole multiples of the step, so a view moved a little asks again only
 *  for its new nodes; the view inside it; the finest step whose grid fits NODES a side. Null when even the widest does
 *  not (a continent in view). */
export function snowGrid([w, s, e, n]: readonly [number, number, number, number]): Grid | null {
  for (const step of STEPS) {
    const i = Math.floor(w / step);
    const j = Math.floor(s / step);
    const cols = Math.ceil(e / step) + 1 - i;
    const rows = Math.ceil(n / step) + 1 - j;
    if (cols <= NODES && rows <= NODES) return { west: i * step, south: j * step, step, cols, rows };
  }
  return null;
}

/** A grid's nodes, row by row from the south-west. */
export const gridPoints = (g: Grid): LngLat[] =>
  Array.from({ length: g.cols * g.rows }, (_, k) => [
    g.west + (k % g.cols) * g.step,
    g.south + Math.floor(k / g.cols) * g.step,
  ]);

/** Snow fallen (cm) in the 72 hours before `now` (ms) and due in the 72 after, from Open-Meteo's hourly snowfall:
 *  each value is the hour ending at its time (s). */
export function snowSums(
  times: readonly number[],
  snow: readonly (number | null)[],
  now: number,
): { past: number; next: number } {
  let past = 0;
  let next = 0;
  times.forEach((t, i) => {
    const ms = t * 1000;
    const cm = snow[i] ?? 0;
    if (ms <= now && ms > now - 72 * 3600e3) past += cm;
    else if (ms > now && ms <= now + 72 * 3600e3) next += cm;
  });
  return { past, next };
}

/** A grid's values (row by row from the south-west) read at a point given in steps from its first node: bicubic
 *  (Catmull-Rom), so the field has no creases where cells meet; never below zero. */
export function smoothAt(values: ArrayLike<number>, cols: number, rows: number, x: number, y: number): number {
  const at = (i: number, j: number): number =>
    values[Math.min(rows - 1, Math.max(0, j)) * cols + Math.min(cols - 1, Math.max(0, i))]!;
  const cubic = (p0: number, p1: number, p2: number, p3: number, t: number): number =>
    p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  const i = Math.floor(x);
  const j = Math.floor(y);
  const row = (r: number): number => cubic(at(i - 1, r), at(i, r), at(i + 1, r), at(i + 2, r), x - i);
  return Math.max(0, cubic(row(j - 1), row(j), row(j + 1), row(j + 2), y - j));
}

/** The fresh snow's colour scale: cm, then red, green, blue and opacity (0–1). Under the first, nothing is drawn. */
export const SNOW_SCALE = [
  [1, 186, 230, 253, 0.4],
  [5, 56, 189, 248, 0.6],
  [10, 37, 99, 235, 0.72],
  [20, 109, 40, 217, 0.78],
  [40, 192, 38, 211, 0.82],
  [80, 236, 72, 153, 0.86],
] as const;

/** The colour of a depth of fresh snow (cm), between the scale's steps. */
export function snowColour(cm: number): [r: number, g: number, b: number, a: number] {
  let lo: readonly number[] = SNOW_SCALE[0];
  if (!(cm >= lo[0]!)) return [0, 0, 0, 0];
  for (const hi of SNOW_SCALE) {
    if (cm < hi[0]) {
      const t = (cm - lo[0]!) / (hi[0] - lo[0]!);
      return [1, 2, 3, 4].map((c) => lo[c]! + t * (hi[c]! - lo[c]!)) as [number, number, number, number];
    }
    lo = hi;
  }
  return [lo[1]!, lo[2]!, lo[3]!, lo[4]!];
}

/** The picture of a grid's values, `px` pixels a cell, its top row the north as an image runs. */
export function snowPicture(
  values: ArrayLike<number>,
  cols: number,
  rows: number,
  px: number,
): { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> } {
  const width = (cols - 1) * px;
  const height = (rows - 1) * px;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let b = 0; b < height; b++)
    for (let a = 0; a < width; a++) {
      const [r, g, bl, al] = snowColour(smoothAt(values, cols, rows, (a + 0.5) / px, rows - 1 - (b + 0.5) / px));
      rgba.set([r, g, bl, al * 255], (b * width + a) * 4);
    }
  return { width, height, rgba };
}

/** The freezing level for the hour under way and its lowest and highest over the next 24 hours (m, to 50 m), from
 *  the hour by hour forecast; null when the model gives none. */
export function freezingBand(
  hours: readonly Pick<Hour, 'at' | 'zero'>[],
): { now: number; low: number; high: number } | null {
  const first = hours[0];
  if (!first || first.zero === null) return null;
  const day = hours
    .filter((h) => h.at < first.at + 24 * 3600e3)
    .flatMap((h) => (h.zero !== null && Number.isFinite(h.zero) ? [h.zero] : []));
  const r = (m: number): number => Math.round(m / 50) * 50;
  return { now: r(first.zero), low: r(Math.min(...day)), high: r(Math.max(...day)) };
}

// ---- Stations ----

/** A station's latest snow depth, as /api/snow/stations gives it (`Station` in snow_stations.rs). */
export interface Station {
  source: 'slf' | 'tirol' | 'south-tyrol' | 'trentino';
  name: string;
  lon: number;
  lat: number;
  ele: number | null;
  /** Snow on the ground and its change over the 24 hours before (cm). */
  depth: number;
  change: number | null;
  /** When it was measured (ISO). */
  at: string;
}

/** Each network's name and page, as its terms ask to credit it. */
const NETWORK: Record<Station['source'], [name: string, url: string]> = {
  slf: ['SLF', 'https://www.slf.ch'],
  tirol: ['Land Tirol', 'https://lawinen.report'],
  'south-tyrol': ['Province de Bolzano', 'https://meteo.provincia.bz.it'],
  trentino: ['Meteotrentino', 'https://www.meteotrentino.it'],
};
const link = ([name, url]: [string, string]): string =>
  `<a href="${url}" target="_blank" rel="noopener">${escapeHtml(name)}</a>`;

/** A change of depth as the map writes it beside the depth: "+12", "−3", nothing under a centimetre. */
export const changeLabel = (cm: number | null): string =>
  cm === null || Math.abs(cm) < 1 ? '' : `${cm > 0 ? '+' : '−'}${Math.round(Math.abs(cm))}`;

// ---- The tool ----

type Part = 'fresh' | 'cover' | 'depth' | 'zero' | 'meteo';
const PARTS: readonly Part[] = ['fresh', 'cover', 'depth', 'zero', 'meteo'];
// What each part draws on the map.
const LAYERS: Record<Part, readonly string[]> = {
  fresh: ['fresh-snow'],
  cover: ['snow-cover'],
  depth: ['snow-station-dots', 'snow-station-labels'],
  zero: ['freezing-line', 'freezing-label'],
  meteo: [],
};
const FRESH_KEPT = 3600e3; // a model's run is hourly at best

export interface SnowTool {
  readonly on: boolean;
  toggle(): void;
}

interface Snowfall {
  hourly: { time: number[]; snowfall: (number | null)[] };
}

export function createSnow(map: MapLibreMap, { onToggle }: { onToggle: () => void }): SnowTool {
  const card = $('#snow-card');
  const legend = $('#snow-legend');
  const meteo = createMeteo(map);
  const show = (ids: readonly string[], on: boolean): void =>
    ids.forEach((id) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'));
  const parts = new Set<Part>();
  let open = false;
  let ahead = false; // the next 72 hours rather than the last
  let tip: Popup | null = null;
  const notes: Partial<Record<Part, string>> = {};

  // ---- Fresh snow ----
  const kept = new Map<string, { at: number; sums: Promise<{ past: number; next: number } | null> }>();
  const keyOf = ([lon, lat]: LngLat): string => `${lat.toFixed(3)},${lon.toFixed(3)}`;
  // The sums at each node, in one Open-Meteo call for those not asked in the last hour; null where it did not answer.
  function sumsAt(points: readonly LngLat[]): Promise<({ past: number; next: number } | null)[]> {
    const now = Date.now();
    const todo = [...new Map(points.map((p) => [keyOf(p), p])).values()].filter(
      (p) => !(now - (kept.get(keyOf(p))?.at ?? 0) < FRESH_KEPT),
    );
    if (todo.length) {
      const asked = openMeteoForecast<Snowfall | Snowfall[]>(
        {
          latitude: todo.map((p) => p[1].toFixed(3)).join(','),
          longitude: todo.map((p) => p[0].toFixed(3)).join(','),
          // No elevation: Open-Meteo reads each point at its own height, from its 90 m terrain.
          hourly: 'snowfall',
          past_hours: 72,
          forecast_hours: 72,
          timeformat: 'unixtime',
        },
        20000,
      ).then((a) => (Array.isArray(a) ? a : [a]));
      todo.forEach((p, i) => {
        const sums = asked.then((all) => {
          const h = all[i]?.hourly;
          return h ? snowSums(h.time, h.snowfall, now) : null;
        });
        sums.catch(() => kept.delete(keyOf(p)));
        kept.set(keyOf(p), { at: now, sums });
      });
    }
    return Promise.all(points.map((p) => kept.get(keyOf(p))?.sums.catch(() => null) ?? null));
  }

  let freshAsked = 0;
  async function drawFresh(): Promise<void> {
    const seq = ++freshAsked;
    const c = map.getCenter();
    const { clientWidth, clientHeight } = map.getCanvas();
    const grid = snowGrid(flatViewBox(c.lng, c.lat, map.getZoom(), clientWidth, clientHeight, 1.2, 300));
    if (!grid) return note('fresh', 'Rapproche-toi pour voir la neige fraîche.');
    note('fresh', 'Lecture du modèle…');
    const sums = await sumsAt(gridPoints(grid));
    if (seq !== freshAsked || !parts.has('fresh')) return;
    if (sums.every((v) => v === null))
      return note('fresh', 'Open-Meteo n’a pas répondu : déplace la carte pour redemander.');
    const values = sums.map((v) => (v ? (ahead ? v.next : v.past) : 0));
    const { width, height, rgba } = snowPicture(values, grid.cols, grid.rows, 32);
    const east = grid.west + (grid.cols - 1) * grid.step;
    const north = grid.south + (grid.rows - 1) * grid.step;
    map.getSource<ImageSource>('fresh-snow')?.updateImage({
      image: new ImageData(rgba, width, height),
      coordinates: [
        [grid.west, north],
        [east, north],
        [east, grid.south],
        [grid.west, grid.south],
      ],
    });
    const most = Math.max(...values);
    note(
      'fresh',
      most < 1
        ? `Pas de neige ${ahead ? 'annoncée' : 'tombée'} ici d’après le modèle.`
        : `Jusqu’à ${Math.round(most)}\u00a0cm aux points lus, tous les ${Math.round(grid.step * 111 * Math.cos((c.lat * Math.PI) / 180))}\u00a0km environ.`,
    );
  }

  // ---- Stations ----
  const stations: Station[] = [];
  let stationsAsked = 0;
  async function drawStations(): Promise<void> {
    const seq = ++stationsAsked;
    const c = map.getCenter();
    const { clientWidth, clientHeight } = map.getCanvas();
    const box = flatViewBox(c.lng, c.lat, map.getZoom(), clientWidth, clientHeight, 1.5, 140);
    try {
      const found = await api<{ features: { properties: Station }[] }>('/api/snow/stations', {
        bbox: box.map((v) => v.toFixed(4)).join(','),
      });
      if (seq !== stationsAsked) return;
      stations.splice(0, stations.length, ...found.features.map((f) => f.properties));
      map.getSource<GeoJSONSource>('snow-stations')?.setData({
        type: 'FeatureCollection',
        features: stations.map((s, id) => ({
          type: 'Feature',
          id,
          geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
          properties: { d: `${Math.round(s.depth)} cm`, c: changeLabel(s.change), up: (s.change ?? 0) > 0 },
        })),
      });
      note(
        'depth',
        stations.length ? '' : 'Pas de station ici. Elles mesurent en Suisse, au Tyrol, au Tyrol du Sud et au Trentin.',
      );
    } catch {
      if (seq === stationsAsked) note('depth', 'Les stations n’ont pas répondu : déplace la carte pour redemander.');
    }
  }
  map.on('click', 'snow-station-dots', (e: MapLayerMouseEvent) => {
    const s = stations[Number(e.features?.[0]?.id)];
    if (!s) return;
    e.preventDefault();
    const change = changeLabel(s.change);
    tip ??= new maplibregl.Popup({ closeButton: false, className: 'map-tip', offset: 12 });
    tip
      .setLngLat([s.lon, s.lat])
      .setHTML(
        `<small class="tip-kind">Station de mesure${s.ele ? ` · ${fmtM(s.ele)}` : ''}</small>
        <b>${escapeHtml(s.name)}</b>
        <span class="facts"><span>${Math.round(s.depth)}\u00a0cm de neige</span>${change ? `<span>${change}\u00a0cm en 24\u00a0h</span>` : ''}</span>
        <small>Mesuré ${escapeHtml(ago(s.at, Date.now()))} · ${link(NETWORK[s.source])}</small>`,
      )
      .addTo(map);
  });

  // ---- The 0 °C line ----
  let zeroAsked = 0;
  async function drawZero(): Promise<void> {
    const seq = ++zeroAsked;
    const c = map.getCenter();
    // To 0.1°: the freezing level changes little over 10 km, and a pan does not ask again.
    const at: LngLat = [Math.round(c.lng * 10) / 10, Math.round(c.lat * 10) / 10];
    const band = await forecast(at[1], at[0], null)
      .then((w) => freezingBand(w.hours ?? []))
      .catch(() => undefined);
    if (seq !== zeroAsked || !parts.has('zero')) return;
    if (!band) {
      show(LAYERS.zero, false);
      return note('zero', band === null ? 'Le modèle ne donne pas d’isotherme ici.' : 'Open-Meteo n’a pas répondu.');
    }
    map.getSource<VectorTileSource>('freezing')?.setTiles([`iso://{z}/{x}/{y}/${band.now}`]);
    map.setLayoutProperty('freezing-label', 'text-field', `0 °C · ${fmtM(band.now)}`);
    show(LAYERS.zero, !filming());
    note(
      'zero',
      `Vers ${fmtM(band.now)} au centre de la carte en ce moment, entre ${fmtM(band.low)} et ${fmtM(band.high)} dans les 24\u00a0h. Au-dessus, il gèle d’après le modèle.`,
    );
  }

  // ---- The card ----
  function note(part: Part, text: string): void {
    notes[part] = text;
    renderLegend();
  }
  const yesterday = new Date(Date.now() - 86400e3).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  const openMeteo = '<a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0)';
  function renderLegend(): void {
    const say = (p: Part): string => (notes[p] ? `<p class="av-note">${escapeHtml(notes[p])}</p>` : '');
    const blocks: Record<Part, () => string> = {
      fresh: () => `<div class="snow-part"><p class="pick-label">Neige fraîche
          <span class="seg small" role="group" aria-label="Quand"><button type="button" data-ahead="false" aria-pressed="${!ahead}">72 h passées</button><button type="button" data-ahead="true" aria-pressed="${ahead}">72 h à venir</button></span></p>
        <div class="snow-scale" style="background:linear-gradient(90deg, ${SNOW_SCALE.map((s) => `rgba(${s[1]},${s[2]},${s[3]},${s[4]})`).join(', ')})"></div>
        <div class="snow-ticks">${SNOW_SCALE.map((s, i) => `<span>${s[0]}${i === SNOW_SCALE.length - 1 ? '+' : ''}</span>`).join('')}<span>cm</span></div>
        ${say('fresh')}
        <p class="credit">Cumul du modèle ${openMeteo} à l’altitude de points répartis sur la carte, lissé entre eux\u00a0: une lecture, pas une mesure.</p></div>`,
      cover: () => `<div class="snow-part"><p class="pick-label">Couverture neigeuse <small>le ${yesterday}</small></p>
        <div class="snow-scale cover" style="background:linear-gradient(90deg, rgb(240,240,128), rgb(240,180,128), rgb(240,120,128), rgb(255,0,0))"></div>
        <div class="snow-ticks"><span>un peu</span><span>couvert</span></div>
        <p class="credit">Vue par le satellite VIIRS (NOAA-21) à 375 à 500\u00a0m près. Sous les nuages, rien n’est dessiné. <a href="https://earthdata.nasa.gov/gibs" target="_blank" rel="noopener">NASA GIBS</a>.</p></div>`,
      depth:
        () => `<div class="snow-part"><p class="pick-label">Stations <small>hauteur de neige mesurée et ce qu’elle a gagné ou perdu en 24 h</small></p>
        ${say('depth')}
        <p class="credit">Mesures brutes de ${Object.values(NETWORK).map(link).join(', ')} (CC BY 4.0, Bolzano CC0).</p></div>`,
      zero: () => `<div class="snow-part"><p class="pick-label">Isotherme 0\u00a0°C</p>${say('zero')}
        <p class="credit">Prévision du modèle ${openMeteo} au centre de la carte, tracée sur le relief.</p></div>`,
      meteo: () => '',
    };
    legend.innerHTML = PARTS.filter((p) => parts.has(p))
      .map((p) => blocks[p]())
      .join('');
  }

  function redraw(): void {
    if (parts.has('fresh')) void drawFresh();
    if (parts.has('depth')) void drawStations();
    if (parts.has('zero')) void drawZero();
  }
  map.on('moveend', () => {
    if (open) redraw();
  });

  function setPart(p: Part, on: boolean): void {
    if (on) parts.add(p);
    else parts.delete(p);
    if (p !== 'zero' || !on) show(LAYERS[p], on); // the line shows once its height is known
    if (p === 'meteo') meteo.setOn(on);
    if (p === 'depth' && !on) tip?.remove();
    for (const b of $$('[data-snow]', card)) b.setAttribute('aria-pressed', String(parts.has(b.dataset.snow as Part)));
    renderLegend();
    if (on) redraw();
  }

  card.addEventListener('click', (e) => {
    const p = closest(e, '[data-snow]')?.dataset.snow as Part | undefined;
    if (p) return setPart(p, !parts.has(p));
    const when = closest(e, '[data-ahead]')?.dataset.ahead;
    if (when && (when === 'true') !== ahead) {
      ahead = when === 'true';
      renderLegend();
      void drawFresh();
    }
  });

  return {
    get on() {
      return open;
    },
    toggle() {
      open = !open;
      card.hidden = !open;
      // Opened with nothing on, it starts with the snow that fell.
      if (open && !parts.size) setPart('fresh', true);
      if (!open) for (const p of PARTS) if (parts.has(p)) setPart(p, false);
      onToggle();
    },
  };
}
