// Ski resorts: their names on the winter map, from afar down to the slopes, and what a resort's
// page says of them: kilometres of runs by colour, lifts, top and bottom, website, the ski tours from there and
// today's avalanche level. From OpenSkiMap's export, read weekly by the server (server/src/openskimap.rs,
// /api/resorts, /api/place/openskimap/<id>).
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { FeatureCollection, Point } from 'geojson';
import { escapeHtml, fmtKm, fmtM, tapBox } from './ui.ts';
import { EMPTY, drawImages, geojsonSource, viewBbox } from './map.ts';
import { badge, word } from './avalanche.ts';
import { api } from './sites/versant.ts';
import type { Danger } from './safety.ts';
import { aroundResort, runLevels } from './runs.ts';
import type { Resort } from './runs.ts';
import type { DocCard, Place } from './types.ts';

/** The ski tours and freeride lines of the catalogue that go through the resort or near it, the best first. */
// shortcut: a line whose box overlaps the resort's counts, so a long traverse passing by does too; keep those whose
// start is in the box if that crowds the list.
export const toursFrom = (r: Resort): Promise<DocCard[]> =>
  api<DocCard[]>('/api/search', { bbox: aroundResort(r.bbox, 2), kind: 'route', act: 'skitouring', limit: 12 });

const CREDIT =
  'Domaine skiable\u00a0: <a href="https://openskimap.org" target="_blank" rel="noopener">OpenSkiMap</a>, © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">contributeurs OpenStreetMap</a> (ODbL), Skimap.org, Who’s On First, © Mapterhorn';

/** The resort's part of its page: its runs by colour, lifts, heights and website, a place for today's avalanche
 *  level (`dangerHtml`), and the credit. */
export function resortHtml(name: string, r: Resort, danger?: Danger | null): string {
  const levels = runLevels(r.convention, r.runs);
  const span = r.bottom !== null && r.top !== null ? `de ${fmtM(r.bottom)} à ${fmtM(r.top)}` : '';
  const said = [
    r.km > 0 && `${fmtKm(r.km * 1000)} de pistes`,
    r.lifts > 0 && `${r.lifts} remontée${r.lifts > 1 ? 's' : ''}`,
  ].filter(Boolean);
  const lead = said.length
    ? `${escapeHtml(name)}\u00a0: ${said.join(' et ')}${span ? `, ${span}` : ''}.`
    : `${escapeHtml(name)}${span ? `, ${span}` : ''}\u00a0: OpenStreetMap ne connaît pas encore ses pistes.`;
  const host = r.website && /^https?:\/\//.test(r.website) ? new URL(r.website).host.replace(/^www\./, '') : null;
  const tiles = [
    ...levels.map(
      (l) =>
        `<div><dt><i class="dot ring" style="background:${l.color}"></i>${l.label}</dt><dd>${fmtKm(l.km * 1000)}</dd></div>`,
    ),
    r.lifts > 0 && `<div><dt>Remontées</dt><dd>${r.lifts}</dd></div>`,
    host &&
      `<div><dt>Site web</dt><dd><a href="${escapeHtml(r.website ?? '')}" target="_blank" rel="noopener">${escapeHtml(host)}</a></dd></div>`,
  ].filter(Boolean);
  return `<section class="resort"><h3>Le domaine skiable</h3>
    <p class="place-lead">${lead}</p>
    ${tiles.length ? `<dl class="kv place-kv">${tiles.join('')}</dl>` : ''}
    <p class="resort-danger" data-resort-danger${danger ? `>${dangerHtml(danger)}` : ' hidden>'}</p>
    <p class="credit">${CREDIT}</p></section>`;
}

/** Today's avalanche level of the resort's warning region, with who wrote the bulletin. */
export function dangerHtml(d: Danger): string {
  const by = d.bulletin?.source?.provider;
  const link =
    by?.name && by.website
      ? ` · bulletin de <a href="${escapeHtml(by.website)}" target="_blank" rel="noopener">${escapeHtml(by.name)}</a>`
      : '';
  return `${badge(d.level)}<span><b>Avalanches aujourd’hui\u00a0: ${escapeHtml(word(d.level))}</b> <small>${escapeHtml(d.region)}${link}</small></span>`;
}

/** A resort on the map, as /api/resorts gives it. */
type ResortPlace = Place & { km: number };

export interface ResortsOptions {
  open: (p: Place) => void;
  /** True while a click on the map belongs to the planner, Fly or Ideas. */
  busy: () => boolean;
}

export interface Resorts {
  /** Asks again for the resorts in view, after the season changed. */
  refresh(): void;
}

// From the Alps whole down to the slopes: close in, the resort's name says whose lifts are drawn around it, and a
// ski tour starting there is placed by it.
const MIN_ZOOM = 5;
const MAX_ZOOM = 15.5;

export function createResorts(map: MapLibreMap, { open, busy }: ResortsOptions): Resorts {
  let abort: AbortController | null = null;
  let shown = new Map<number, ResortPlace>();

  // A blue disc with two crossed skis, drawn at twice its size.
  drawImages((id) => {
    const g = id === 'resort-pin' ? document.createElement('canvas').getContext('2d') : null;
    if (!g) return null;
    g.canvas.width = g.canvas.height = 36;
    g.fillStyle = '#1e4f9c';
    g.strokeStyle = '#fff';
    g.lineWidth = 3;
    g.beginPath();
    g.arc(18, 18, 15, 0, 2 * Math.PI);
    g.fill();
    g.stroke();
    g.translate(7, 7);
    g.scale(22 / 24, 22 / 24);
    Object.assign(g, { lineWidth: 2.2, lineCap: 'round', lineJoin: 'round' });
    for (const d of ['M5.5 3.5 19 20.5M18.5 3.5 5 20.5', 'M9 14.5h6']) g.stroke(new Path2D(d));
    return g.getImageData(0, 0, 36, 36);
  });

  function addLayers(): void {
    if (map.getSource('resorts')) return;
    map.addSource('resorts', {
      type: 'geojson',
      data: EMPTY,
      attribution:
        'Stations <a href="https://openskimap.org">OpenSkiMap</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, Skimap.org',
    });
    // Icon and name stand or fall together, the resorts with the most runs placed first: from afar only the
    // largest show, and the others come in as the map zooms.
    map.addLayer({
      id: 'resorts',
      type: 'symbol',
      source: 'resorts',
      minzoom: MIN_ZOOM,
      maxzoom: MAX_ZOOM,
      layout: {
        'icon-image': 'resort-pin',
        'icon-size': 0.8,
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Regular'],
        'text-size': 12,
        'text-anchor': 'left',
        'text-offset': [1, 0],
        'text-max-width': 10,
        'symbol-sort-key': ['-', ['get', 'km']],
      },
      paint: { 'text-color': '#fff', 'text-halo-color': 'rgba(12,18,28,0.8)', 'text-halo-width': 1.3 },
    });
  }
  if (map.isStyleLoaded()) addLayers();
  else map.once('style.load', addLayers);

  async function refresh(): Promise<void> {
    abort?.abort();
    const zoom = map.getZoom();
    if (document.body.dataset.season !== 'winter' || zoom < MIN_ZOOM || zoom >= MAX_ZOOM) {
      shown = new Map();
      if (map.getSource('resorts')) geojsonSource(map, 'resorts').setData(EMPTY);
      return;
    }
    abort = new AbortController();
    try {
      const data = await api<FeatureCollection<Point, ResortPlace>>(
        '/api/resorts',
        { bbox: viewBbox(map, 1.2, 150) },
        abort.signal,
      );
      shown = new Map(data.features.map((f) => [f.properties.id, f.properties]));
      if (map.getSource('resorts')) geojsonSource(map, 'resorts').setData(data);
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) console.warn('resorts', err);
    }
  }

  const at = (pt: { x: number; y: number }): ResortPlace | undefined => {
    if (!map.getLayer('resorts')) return undefined;
    const f = map.queryRenderedFeatures(tapBox(pt, 8), { layers: ['resorts'] })[0];
    return f ? shown.get(Number(f.id)) : undefined;
  };
  map.on('click', (e) => {
    if (busy() || e.defaultPrevented) return;
    const p = at(e.point);
    if (!p) return;
    e.preventDefault();
    open(p);
  });
  map.on('moveend', () => void refresh());
  // Once loaded: by then the app has said which season it shows.
  map.once('load', () => void refresh());

  return { refresh: () => void refresh() };
}
