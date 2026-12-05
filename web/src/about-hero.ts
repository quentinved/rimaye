// The showcase page's hero: the live 3D map turning over Mont Blanc, loaded by about-page.ts once MapLibre is there.
import { castShadows, createMap, setVisible } from './map.ts';
import { sunPosition } from './geo.ts';
import { heroCamera } from './about-motion.ts';
import type { Map as MapLibreMap } from 'maplibre-gl';

const MONT_BLANC: [number, number] = [6.8652, 45.8326];
// The camera turns around a point just north of the summit, so the whole massif stays in the frame.
const MASSIF: [number, number] = [6.87, 45.86];
// A July morning at 8:30 in Chamonix: the sun low in the east, the ridges' shadows long on the glaciers.
const MORNING = new Date('2026-07-15T06:30:00Z');
const DEGREES_A_SECOND = 3; // one turn in two minutes

function live(hero: HTMLElement, media: HTMLElement, paused: HTMLInputElement): void {
  const box = Object.assign(document.createElement('div'), { className: 'hero-map' });
  media.prepend(box);
  let bearing = 160;
  const map = createMap(box, { center: MASSIF, zoom: heroCamera(0).zoom, bearing }, { showcase: true });
  map.jumpTo({ pitch: heroCamera(0).pitch });
  map.once('load', () => {
    castShadows(map, sunPosition(MORNING, MONT_BLANC[1], MONT_BLANC[0]));
    // Behind the page's title, names and dots would be marks over words: the mountain speaks for itself here.
    const marks = map.getStyle().layers.filter((l) => l.type === 'symbol' || l.type === 'circle');
    setVisible(
      map,
      marks.map((l) => l.id),
      false,
    );
  });
  map.once('idle', () => {
    hero.classList.add('live');
    // Turned only once seen: turning behind the still would keep asking for tiles, and idle might never come.
    requestAnimationFrame(frame);
    // MapLibre opens its credits until the map is dragged, and this one never is: folded to their (i) button.
    box.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
  });
  Object.assign(window, { versant: { map } });

  let inView = true;
  new IntersectionObserver(([entry]) => (inView = entry?.isIntersecting ?? true)).observe(hero);
  let last = 0;
  let drawn = '';
  const frame = (t: number): void => {
    if (last && !paused.checked) bearing = (bearing + ((t - last) / 1000) * DEGREES_A_SECOND) % 360;
    last = t;
    const rect = hero.getBoundingClientRect();
    const camera = { ...heroCamera(-rect.top / rect.height), bearing };
    const key = `${camera.zoom}/${camera.pitch}/${camera.bearing}`;
    // Out of sight, or still and paused, the map is not asked to draw again.
    if (inView && key !== drawn) map.jumpTo(camera);
    drawn = key;
    requestAnimationFrame(frame);
  };
  openHere(map);
}

/** The page's "Open the map" links open the app on the view the hero shows when they are followed. */
function openHere(map: MapLibreMap): void {
  const set = (e: Event): void => {
    const { lng, lat } = map.getCenter();
    const view = [map.getZoom().toFixed(2), lat.toFixed(4), lng.toFixed(4), map.getBearing().toFixed(0)];
    (e.currentTarget as HTMLAnchorElement).hash = [...view, map.getPitch().toFixed(0)].join('/');
  };
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a.button[href^="/"]')) {
    a.addEventListener('click', set);
    a.addEventListener('auxclick', set);
  }
}

const hero = document.querySelector<HTMLElement>('.hero');
const media = hero?.querySelector<HTMLElement>('.hero-media');
const paused = document.querySelector<HTMLInputElement>('#turn-toggle');
if (hero && media && paused) live(hero, media, paused);
