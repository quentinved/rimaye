// Wildlife zones on the map, with the Layers popover's protected areas switch: Switzerland and Sweden draw their
// own (map.ts), France, Tyrol, Vorarlberg and Norway are drawn here from the zones in view, in the same colours.
// A tap on a zone says who asks, its name, when it counts and what is asked. Its card says what the colours mean.
import type { Map as MapLibreMap, Popup } from 'maplibre-gl';
import { $, tapBox } from './ui.ts';
import { EMPTY, geojsonSource, setVisible, soleTip, ZONE_COLOR } from './map.ts';
import { filming } from './story.ts';
import { flatViewBox } from './geo.ts';
import { DRAWN, zoneHtml, zonesAt, zonesIn } from './wildlife.ts';
import type { Bounds } from './sites/aerial.ts';
import type { Zone } from './wildlife.ts';

// Under this zoom a view holds too many zones to ask for: Switzerland's and Sweden's own tiles still show.
const MIN_ZOOM = 9;
const LAYERS = ['zones-fill', 'zones-line'];
// What a tap on the map opens before a zone does: a line, a crag, a summit, a hut.
const TAKERS = [
  'catalog-routes',
  'catalog-outings',
  'catalog-points',
  'catalog-crags',
  'overview-points',
  'overview-clusters',
  'peak-labels',
  'peak-dots',
  'huts-dots',
];

export function createWildlifeZones(map: MapLibreMap): void {
  const toggle = $<HTMLInputElement>('[data-overlay="protected"]');
  const card = $('#zones-card');
  let shown: Zone[] = [];
  // The box last asked for, wider than the view: a small move inside it asks nothing again.
  let asked: Bounds | null = null;
  let abort: AbortController | null = null;
  let tip: Popup | null = null;
  let tapSeq = 0;

  $('#zones-legend').innerHTML = `
    <span><i style="background:${ZONE_COLOR.binding}"></i>Réglementé\u00a0: des règles de loi, le plus souvent interdit ou seulement sur les itinéraires indiqués</span>
    <span><i style="background:${ZONE_COLOR.asked}"></i>Recommandé\u00a0: on te demande de ne pas y aller</span>
    <small>En France, l’INPN dessine aussi les parcs nationaux en vert, les réserves naturelles en violet et les arrêtés de biotope en orange.</small>
    <small>Touche une zone pour voir quand elle compte et ce qui est demandé. Sur place, les panneaux font foi.</small>
    <small id="zones-far">Approche-toi pour voir celles de France, du Tyrol, du Vorarlberg et de Norvège.</small>`;

  const view = (factor: number): Bounds => {
    const { lng, lat } = map.getCenter();
    const { clientWidth, clientHeight } = map.getCanvas();
    return flatViewBox(lng, lat, map.getZoom(), clientWidth, clientHeight, factor, 40);
  };
  const within = (a: Bounds, b: Bounds): boolean => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];

  async function refresh(): Promise<void> {
    const on = toggle.checked;
    setVisible(map, LAYERS, on && !filming());
    card.hidden = !on;
    const near = map.getZoom() >= MIN_ZOOM;
    $('#zones-far').hidden = near;
    if (!on) tip?.remove();
    if (!on || !near) {
      abort?.abort();
      asked = null;
      shown = [];
      return void geojsonSource(map, 'zones').setData(EMPTY);
    }
    if (asked && within(view(1), asked)) return;
    abort?.abort();
    const mine = new AbortController();
    abort = mine;
    const box = view(1.6);
    const zones = await zonesIn(box, DRAWN, mine.signal);
    if (mine.signal.aborted) return;
    asked = box;
    shown = zones;
    geojsonSource(map, 'zones').setData({
      type: 'FeatureCollection',
      features: zones.flatMap(({ geometry, binding }, id) =>
        geometry.type === 'Polygon' || geometry.type === 'MultiPolygon'
          ? [{ type: 'Feature' as const, id, geometry, properties: { binding } }]
          : [],
      ),
    });
  }
  toggle.addEventListener('change', () => void refresh());
  map.on('moveend', () => {
    if (toggle.checked) void refresh();
  });

  map.on('click', async (e) => {
    if (
      !toggle.checked ||
      e.defaultPrevented ||
      !['explore', 'search', 'detail', 'place'].includes(document.body.dataset.view ?? '') ||
      map.queryRenderedFeatures(tapBox(e.point, 9), { layers: TAKERS.filter((id) => map.getLayer(id)) }).length
    )
      return;
    const seq = ++tapSeq;
    const drawn = map
      .queryRenderedFeatures(e.point, { layers: ['zones-fill'] })
      .flatMap((f) => shown[Number(f.id)] ?? []);
    // A zone the app draws takes the tap, as a hut's dot does; one found only by asking may come after another card.
    if (drawn.length) e.preventDefault();
    const here = [...new Set(drawn), ...(await zonesAt(e.lngLat.lng, e.lngLat.lat, AbortSignal.timeout(8000)))];
    if (seq !== tapSeq) return;
    tip?.remove();
    if (!here.length) return;
    tip = soleTip(
      new maplibregl.Popup({ closeButton: false, className: 'map-tip zone-tip', offset: 10, maxWidth: '320px' }),
    )
      .setLngLat(e.lngLat)
      .setHTML(
        here
          .slice(0, 3)
          .map(
            (z) =>
              `<div class="zone" style="border-color:${z.binding ? ZONE_COLOR.binding : ZONE_COLOR.asked}">${zoneHtml(z)}</div>`,
          )
          .join('') + (here.length > 3 ? `<small>Et ${here.length - 3} autres ici.</small>` : ''),
      )
      .addTo(map);
  });
}
