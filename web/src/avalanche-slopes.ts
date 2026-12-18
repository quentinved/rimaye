// The day's avalanche danger on each slope, a mode of the Pente tool in winter (the switch on its avalanche card):
// every slope of 20° and more in the level its region's bulletin gives its aspect and height, striped where Munter's
// rule of thumb leaves it out (slope-danger.ts; the terrain worker draws the danger:// tiles), a legend card, and a
// card for the slope tapped. It helps read the bulletin; it never says a slope is safe.
import type { LngLat, Map as MapLibreMap, Popup, RasterTileSource } from 'maplibre-gl';
import { $, closest, escapeHtml, fmtM, onPhone, tapBox } from './ui.ts';
import { ASPECTS, aspectLabel } from './geo.ts';
import type { Aspect } from './geo.ts';
import { terrainAt } from './terrain.ts';
import { badge, bulletinFor, problemName, word } from './avalanche.ts';
import type { Avalanche, Bulletin } from './avalanche.ts';
import { dangerOn, LEVEL_RGB, munterLimit, PAINT_FROM } from './slope-danger.ts';
import { filming } from './story.ts';
import { soleTip } from './map.ts';

export interface SlopeDanger {
  /** Draws or hides the slopes as the avalanche tool and its switch say. */
  sync(): void;
}

const LAYER = 'avalanche-slopes';
// What a tap reaches first: an itinerary, a crag or a summit under the finger opens as it always does.
const TAKEN = [
  'catalog-routes',
  'catalog-outings',
  'catalog-points',
  'catalog-crags',
  'overview-points',
  'peak-labels',
];

/** A rose of the eight aspects, each sector in its level at one height, the tapped one outlined. */
function rose(levels: readonly number[], picked: number, label: string): string {
  const pt = (deg: number, r: number): string =>
    `${(50 + r * Math.sin((deg * Math.PI) / 180)).toFixed(1)},${(50 - r * Math.cos((deg * Math.PI) / 180)).toFixed(1)}`;
  const wedge = (i: number): string => `M50,50L${pt(i * 45 - 22.5, 38)}A38,38 0 0 1 ${pt(i * 45 + 22.5, 38)}Z`;
  const fill = (level: number): string => {
    const rgb = LEVEL_RGB[level - 1];
    return rgb ? `rgb(${rgb})` : 'rgba(255,255,255,0.12)';
  };
  const marks = (['N', 'E', 'S', 'W'] as const)
    .map((a, i) => {
      const [x, y] = pt(i * 90, 46).split(',');
      return `<text x="${x}" y="${y}">${aspectLabel(a)}</text>`;
    })
    .join('');
  return `<svg class="danger-rose" viewBox="0 0 100 100" role="img" aria-label="${escapeHtml(label)}">${levels
    .map((l, i) => `<path d="${wedge(i)}" fill="${fill(l)}"/>`)
    .join('')}<path class="picked" d="${wedge(picked)}"/>${marks}</svg>`;
}

/** The card for a slope: its face, the danger by aspect at its height, the problems there and one line of reading. */
function slopeCard(b: Bulletin, aspect: Aspect, ele: number, slope: number, pm: boolean): string {
  const read = dangerOn(b, pm);
  const face = read(aspect, ele);
  const levels = ASPECTS.map((a) => read(a, ele)?.level ?? 0);
  const head = `<b>Versant ${aspectLabel(aspect)} · ${fmtM(ele)} · ${Math.round(slope)}°</b>`;
  if (!face) return `${head}<p class="tip-hint">Le bulletin ne donne pas de niveau ici aujourd’hui.</p>`;
  const limit = munterLimit(face.level);
  const where =
    face.where === 'critical'
      ? 'Orientation et altitude que le bulletin désigne'
      : face.where === 'outside'
        ? 'Hors des orientations et altitudes que le bulletin désigne\u00a0: un niveau de moins compté ici'
        : 'Le bulletin ne désigne ni orientation ni altitude\u00a0: son niveau vaut partout';
  const steep = `${Math.round(slope)}°, ${slope > limit ? 'plus raide que' : 'dans'} la limite de Munter au niveau ${face.level} (${limit}°)`;
  const label = `Niveau par orientation à ${fmtM(ele)}\u00a0: ${ASPECTS.map((a, i) => `${aspectLabel(a)} ${levels[i] || '–'}`).join(', ')}`;
  const problems = face.problems.map((p) => escapeHtml(problemName(p))).join(', ');
  const by = b.source?.provider?.name;
  const split = b.dangerRatings?.some((r) => r.validTimePeriod === 'earlier' || r.validTimePeriod === 'later');
  return `${head}
    <div class="danger-face">${rose(levels, ASPECTS.indexOf(aspect), label)}
      <div><p class="danger-level">${badge(face.level)}<span>${word(face.level)}${split ? (pm ? ' l’après-midi' : ' le matin') : ''}</span></p>
      ${problems ? `<p class="danger-problems">${problems}</p>` : ''}</div></div>
    <p class="danger-read">${where}. ${steep}.</p>
    <p class="tip-hint">Lu dans le bulletin${by ? ` de ${escapeHtml(by)}` : ''} et la pente mesurée ici. Le bulletin complet et le terrain décident.</p>
    <button type="button" class="pill" data-danger-bulletin>Lire le bulletin</button>`;
}

export function createSlopeDanger(map: MapLibreMap, avalanche: Avalanche): SlopeDanger {
  const card = $('#danger-card');
  let tiles = '';
  let tip: Popup | null = null;
  let region: string | null = null; // the region of the slope on the tip
  let asked = 0;
  const on = (): boolean => avalanche.on && avalanche.bySlope;
  // Bulletins that split the day switch at noon, by the clock of the person reading.
  const pm = (): boolean => new Date().getHours() >= 12;

  $('#danger-legend').innerHTML =
    LEVEL_RGB.map((rgb, i) => `<span><i style="background:rgb(${rgb})"></i>${i + 1} ${word(i + 1)}</span>`).join('') +
    '<span><i class="danger-hatch"></i>Plus raide que la limite de Munter</span>';

  function sync(): void {
    card.hidden = !on();
    const date = avalanche.date;
    if (!on() || !date) {
      tip?.remove();
      if (map.getLayer(LAYER)) map.setLayoutProperty(LAYER, 'visibility', 'none');
      return;
    }
    const url = `danger://{z}/{x}/{y}/${date.replaceAll('-', '')}/${pm() ? 1 : 0}`;
    if (!map.getSource(LAYER)) {
      map.addSource(LAYER, { type: 'raster', tiles: [url], tileSize: 512, maxzoom: 14 });
      // Where the slope shading it stands in for is drawn, which waits for zoom 10 as it does.
      map.addLayer(
        { id: LAYER, type: 'raster', source: LAYER, minzoom: 10, paint: { 'raster-opacity': 0.6 } },
        'slope',
      );
    } else if (url !== tiles) map.getSource<RasterTileSource>(LAYER)?.setTiles([url]);
    tiles = url;
    if (!filming()) map.setLayoutProperty(LAYER, 'visibility', 'visible');
  }
  map.on('moveend', () => on() && sync()); // noon may have come since

  async function read(at: LngLat, x: number, ids: string[]): Promise<void> {
    const date = avalanche.date;
    if (!date) return;
    const seq = ++asked;
    const [[t], bulletins] = await Promise.all([
      terrainAt([[at.lng, at.lat]]),
      Promise.all(ids.map((id) => bulletinFor(date, id))),
    ]);
    if (seq !== asked || !on() || !t) return;
    // Where two regions overlap (an old one the tiles keep), the one with a bulletin.
    const i = bulletins.findIndex(Boolean);
    const b = bulletins[i];
    region = ids[i] ?? null;
    const html =
      !b || !t.aspect || !Number.isFinite(t.e)
        ? '<b>Pas de bulletin d’avalanche ici aujourd’hui</b>'
        : t.slope < PAINT_FROM
          ? `<b>Versant ${aspectLabel(t.aspect)} · ${fmtM(t.e)} · ${Math.round(t.slope)}°</b><p class="tip-hint">Moins de ${PAINT_FROM}°\u00a0: la pente n’est pas coloriée. Une pente plus raide au-dessus peut quand même descendre jusqu’ici.</p>`
          : slopeCard(b, t.aspect, t.e, t.slope, pm());
    tip?.remove();
    // Beside the finger, on the side away from the cards along the map's right edge.
    const side = onPhone() ? undefined : x > map.getCanvas().clientWidth / 2 ? 'right' : 'left';
    tip = new maplibregl.Popup({
      closeButton: false,
      className: 'map-tip danger-tip',
      offset: 12,
      anchor: side,
      maxWidth: '290px',
    });
    soleTip(tip).setLngLat(at).setHTML(html).addTo(map);
  }

  // Registered once the app's own taps are: a hut, a station, a summit or a line under the finger goes first.
  setTimeout(() =>
    map.on('click', (e) => {
      if (!on() || e.defaultPrevented || map.getZoom() < 10) return;
      if (!['explore', 'detail', 'place', 'search'].includes(document.body.dataset.view ?? 'explore')) return;
      if (map.queryRenderedFeatures(tapBox(e.point, 9), { layers: TAKEN.filter((id) => map.getLayer(id)) }).length)
        return;
      const ids = map
        .queryRenderedFeatures(e.point, { layers: ['avalanche-fill'] })
        .map((f) => f.id)
        .filter((id): id is string => typeof id === 'string');
      void read(e.lngLat, e.point.x, [...new Set(ids)]);
    }),
  );
  document.addEventListener('click', (e) => {
    if (!closest(e, '[data-danger-bulletin]') || !region) return;
    avalanche.show(region);
    tip?.remove();
  });

  return { sync };
}
