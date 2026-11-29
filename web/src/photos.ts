// Real photos on the mountain: Camptocamp pictures taken in view, as dots on the 3D map. Aerial imagery
// smears steep faces; these show the actual rock, snow and line, as climbers photographed them.
import type { Map as MapLibreMap, MapGeoJSONFeature, Point, Popup } from 'maplibre-gl';
import { $, closest, escapeHtml, fmtDate, ICON } from './ui.ts';
import { api } from './sites/versant.ts';
import { geojsonSource, onCrag } from './map.ts';
import { flatViewBox } from './geo.ts';
import type { LngLat } from './geo.ts';

/** A Camptocamp photo taken in view, as /api/photos describes it (`photos` in api.rs). */
export interface Photo {
  id: number;
  title: string | null;
  /** The small picture, for the tip under the pointer. */
  thumb: string;
  /** The big picture, for the lightbox. */
  large: string;
  /** When it was taken (ISO date and time), when Camptocamp knows. */
  date: string | null;
  /** Its Camptocamp page, which names the author and the licence. */
  url: string;
}

/** A photo as a dot on the map, where it was taken. */
interface PhotoFeature {
  type: 'Feature';
  id: number;
  geometry: { type: 'Point'; coordinates: LngLat };
  properties: Photo;
}

interface PhotoCollection {
  type: 'FeatureCollection';
  features: PhotoFeature[];
}

/** A photo dot as the map hands it back under the pointer: MapLibre does not know what a layer's features hold. */
type PhotoDot = MapGeoJSONFeature & PhotoFeature;

export interface PhotosOptions {
  onToggle: (on: boolean) => void;
}

export interface Photos {
  toggle(): void;
  /** Climbing alone: only the topos (a face with its lines drawn), with the layer on while it lasts. */
  setTopo(topo: boolean): void;
  /** These pictures full screen, at the one given (a page's own, not the map's). */
  open(list: Photo[], index: number): void;
  readonly on: boolean;
  /** True when a photo dot is under this point of the screen. */
  hit(pt: Point): boolean;
}

const EMPTY: PhotoCollection = { type: 'FeatureCollection', features: [] };

export function createPhotos(map: MapLibreMap, { onToggle }: PhotosOptions): Photos {
  const box = $('#lightbox');
  let on = false;
  let topo = false;
  let auto = false; // on because Climb turned it on, not the climber
  let abort: AbortController | null = null;
  let inView: Photo[] = []; // the photos on the map
  let shown: Photo[] = []; // the ones the lightbox steps through: the map's, or a page's own
  let index = 0;
  let tip: Popup | null = null;

  async function refresh(): Promise<void> {
    abort?.abort();
    if (!on || map.getZoom() < 10.5) return void geojsonSource(map, 'photos').setData(EMPTY);
    abort = new AbortController();
    const { lng, lat } = map.getCenter();
    // Around the centre, measured flat: a pitched view would otherwise ask for photos up to the horizon.
    const width = map.getCanvas().clientWidth;
    const bbox = flatViewBox(lng, lat, map.getZoom(), width, width, 1, 12);
    try {
      const data = await api<PhotoCollection>(
        '/api/photos',
        {
          bbox: bbox.map((v) => v.toFixed(5)).join(','),
          cat: topo ? 'topo' : null,
        },
        abort.signal,
      );
      geojsonSource(map, 'photos').setData(data);
      inView = data.features.map((f) => f.properties);
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) console.warn('photos', err);
    }
  }

  function show(i: number): void {
    const at = (i + shown.length) % shown.length;
    const p = shown[at];
    if (!p) return;
    index = at;
    box.innerHTML = `
      <button type="button" class="icon-btn lb-close" data-lb="close" aria-label="Close">${ICON.close}</button>
      ${
        shown.length > 1
          ? `<button type="button" class="icon-btn lb-prev" data-lb="-1" aria-label="Previous photo">${ICON.chevronL}</button>
      <button type="button" class="icon-btn lb-next" data-lb="1" aria-label="Next photo">${ICON.chevronR}</button>`
          : ''
      }
      <figure>
        <img src="${escapeHtml(p.large)}" alt="${escapeHtml(p.title || 'Photo')}">
        <figcaption><b>${escapeHtml(p.title || 'Untitled photo')}</b>
          <span>${p.date ? `${escapeHtml(fmtDate(p.date.slice(0, 10), { year: 'always' }))} · ` : ''}<a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">Author and licence on Camptocamp</a></span>
        </figcaption>
      </figure>`;
    box.hidden = false;
  }
  const close = (): void => {
    box.hidden = true;
  };
  box.addEventListener('click', (e) => {
    const act = closest(e, '[data-lb]')?.dataset.lb;
    if (act === 'close' || e.target === box) close();
    else if (act) show(index + Number(act));
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (box.hidden) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
      if (e.key === 'ArrowLeft') show(index - 1);
      if (e.key === 'ArrowRight') show(index + 1);
    },
    true,
  );

  // Same box hit-test as itineraries: exact points find nothing on 3D terrain. On a crag marker only the dot
  // itself counts, or a topo standing on the crag would take every click meant for the crag.
  const at = (pt: Point): PhotoDot | undefined =>
    map.queryRenderedFeatures(
      onCrag(map, pt)
        ? pt
        : [
            [pt.x - 10, pt.y - 10],
            [pt.x + 10, pt.y + 10],
          ],
      { layers: ['photos-dots'] },
    )[0] as PhotoDot | undefined;
  map.on('mousemove', (e) => {
    if (!on) return;
    const f = at(e.point);
    if (!f) return void tip?.remove();
    tip ??= new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: 'map-tip photo-tip',
      offset: 14,
      maxWidth: '240px',
    });
    tip
      .setLngLat(f.geometry.coordinates)
      .setHTML(
        `<img src="${escapeHtml(f.properties.thumb)}" alt=""><b>${escapeHtml(f.properties.title || 'Photo')}</b>`,
      )
      .addTo(map);
  });
  map.on('click', (e) => {
    if (!on) return;
    const f = at(e.point);
    if (!f) return;
    tip?.remove();
    shown = inView;
    show(
      Math.max(
        0,
        shown.findIndex((p) => p.id === f.properties.id),
      ),
    );
  });
  map.on('moveend', () => on && refresh());

  function toggle(): void {
    on = !on;
    map.setLayoutProperty('photos-dots', 'visibility', on ? 'visible' : 'none');
    refresh();
    onToggle(on);
  }
  return {
    toggle(): void {
      auto = false;
      toggle();
    },
    // The climbing-only Lines view turns the layer on, and off again on leaving if it was the one to turn it on.
    setTopo(next): void {
      topo = next;
      if (next ? !on : auto) {
        auto = next;
        toggle();
      } else refresh();
    },
    open(list, i): void {
      shown = list;
      show(i);
    },
    get on(): boolean {
      return on;
    },
    hit: (pt) => on && !!at(pt),
  };
}
