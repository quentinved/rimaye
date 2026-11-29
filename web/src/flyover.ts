// 3D fly-over: the camera follows the line, looking ahead along it, and an arrow marks where it is on the line.
// Any touch, scroll or Esc stops it.
// The view centre's altitude comes from the terrain model along the route (smoothed): left to MapLibre,
// it lags behind on a climb and the camera ends up inside the mountain.
import { deg, haversine, metersPerPixel, rad, resample } from './geo.ts';
import { terrainAt } from './terrain.ts';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Coord, LngLat } from './geo.ts';

/** What a fly-over takes besides the line. */
export interface FlyoverOptions {
  /** Called once when the flight ends; `finished` is true when it reached the end of the line, false when it was interrupted. */
  onEnd?: (finished: boolean) => void;
}

/** A place between two samples of the line: the sample before it and how far towards the next one (0–1). */
interface Spot {
  i: number;
  t: number;
}

function bearing([lon1, lat1]: Coord, [lon2, lat2]: Coord): number {
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
  const x =
    Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

const turn = (a: number, b: number): number => ((b - a + 540) % 360) - 180; // shortest turn from a to b, in degrees
const ease = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const DISTANCE = 500; // metres from the camera to the point it looks at; further back, a ridge hides the line
const PITCH = 60; // flatter than this, a camera this close ends up inside the slope behind it
const SPEED = 220; // m/s along the line
const GLIDE = 15; // the camera follows the line averaged over 15 samples (300 m) each side, so a zigzag does not swing it
const TURN_MS = 1200; // time the view takes to come round to a new direction
const SLOW = 0.75; // share of its speed the flight keeps once the map has fallen behind, so the sharp tiles catch up
const LAG_MS = 1500; // without all its tiles for longer than this, the map has fallen behind (a moving map is rarely complete)
const MAX_TURN = 25; // degrees per second at most: a hairpin is a slow sweep, the line stays in the centre meanwhile

/** Each value averaged with its neighbours, `reach` of them on each side. */
const glide = (values: readonly number[], reach: number): number[] =>
  values.map((_, i) => {
    const w = values.slice(Math.max(0, i - reach), i + reach + 1);
    return w.reduce((s, v) => s + v, 0) / w.length;
  });

const mix = (values: readonly number[], { i, t }: Spot): number => {
  const from = values[i]!;
  return from + (values[i + 1]! - from) * t;
};

/** The zoom that puts the camera `metres` from the view centre at this latitude: a zoom alone gives a distance that grows with the window's height. */
function zoomFor(map: MapLibreMap, lat: number, metres: number): number {
  const px = map.getContainer().clientHeight / 2 / Math.tan(rad(map.getVerticalFieldOfView()) / 2);
  return Math.log2((metersPerPixel(lat, 0, 512) * px) / metres);
}

/** The arrow that marks where the flight is on the line; it points up until the marker turns it. */
function arrowElement(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'fly-arrow';
  el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l8 19-8-4.5L4 21z"/></svg>';
  return el;
}

/** Starts the flight along the line; the function it returns stops it. */
export function flyAlong(map: MapLibreMap, coords: readonly Coord[], { onEnd }: FlyoverOptions = {}): () => void {
  let stopped = false;
  let frame = 0;
  // Where the flight is, on the line itself, turned the way it goes (the camera only follows the smoothed line).
  const arrow = new maplibregl.Marker({
    element: arrowElement(),
    rotationAlignment: 'map',
    pitchAlignment: 'viewport',
    opacityWhenCovered: '1',
  });
  const events = ['mousedown', 'wheel', 'touchstart', 'keydown'];
  const interrupt = (e: Event): void => {
    if (e.type !== 'keydown' || (e instanceof KeyboardEvent && e.key === 'Escape')) stop();
  };
  function stop(finished = false): void {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    arrow.remove();
    events.forEach((ev) => window.removeEventListener(ev, interrupt, true));
    map.setCenterClampedToGround(true);
    onEnd?.(finished);
  }
  events.forEach((ev) => window.addEventListener(ev, interrupt, true));

  (async () => {
    const pts = resample(coords, 20);
    const start = pts[0];
    const end = pts.at(-1);
    if (!start || !end || pts.length < 2) return stop();
    const ground = await terrainAt(pts.map((p) => [p.lng, p.lat]));
    if (stopped) return;
    // A hole in the terrain model takes the first height known along the line.
    const known = ground.find((g) => Number.isFinite(g.e))?.e ?? 0;
    const raw = ground.map((g) => (Number.isFinite(g.e) ? g.e : known));
    const lng = pts.map((p) => p.lng);
    const lat = pts.map((p) => p.lat);
    // What the camera looks at: the line and the ground under it, smoothed, so it glides past zigzags and bumps.
    const eyeLng = glide(lng, GLIDE);
    const eyeLat = glide(lat, GLIDE);
    const eyeGround = glide(raw, GLIDE);
    const exaggeration = map.getTerrain()?.exaggeration ?? 1;
    const total = end.d;
    const duration = Math.min(50000, Math.max(10000, (total / SPEED) * 1000)); // 10–50 s, so a long line flies faster
    const lookAhead = Math.min(900, total / 4);
    const camera = { pitch: PITCH, zoom: zoomFor(map, start.lat, DISTANCE) };

    const spot = (d: number): Spot => {
      let i = 0;
      while (i < pts.length - 2 && pts[i + 1]!.d < d) i++;
      const a = pts[i]!;
      const b = pts[i + 1]!;
      return { i, t: b.d > a.d ? Math.min(1, Math.max(0, (d - a.d) / (b.d - a.d))) : 0 };
    };
    const onLine = (s: Spot): LngLat => [mix(lng, s), mix(lat, s)];
    const eye = (s: Spot): LngLat => [mix(eyeLng, s), mix(eyeLat, s)];

    map.setCenterClampedToGround(false);
    const first = spot(0);
    let heading = bearing(eye(first), eye(spot(lookAhead)));
    let course = bearing(onLine(first), onLine(spot(Math.min(total, 60))));
    arrow.setLngLat(onLine(first)).setRotation(course).addTo(map);
    map.easeTo({
      center: eye(first),
      elevation: mix(eyeGround, first) * exaggeration,
      bearing: heading,
      ...camera,
      duration: 1800,
    });
    // The flight leaves once the first view is drawn: the map is idle when the move is over and its tiles are in (6 s at most).
    await Promise.race([map.once('idle'), new Promise((done) => setTimeout(done, 6000))]);
    if (stopped) return;
    let last = performance.now();
    let clock = 0; // the flight's own time: it runs slower while the map is behind
    let pace = 1;
    let complete = last; // when the map last had all its tiles

    const step = (now: number): void => {
      if (stopped) return;
      const dt = Math.min(100, now - last);
      last = now;
      if (map.areTilesLoaded()) complete = now;
      pace += ((now - complete > LAG_MS ? SLOW : 1) - pace) * (1 - Math.exp(-dt / 500)); // eased, so the speed never jumps
      clock += dt * pace;
      const t = Math.min(1, clock / duration);
      const d = ease(t) * total;
      const here = spot(d);
      const centre = eye(here);
      // The direction is taken from a little behind to well ahead, so a bend is turned into early and left late.
      const behind = eye(spot(Math.max(0, d - lookAhead / 2)));
      const ahead = eye(spot(Math.min(total, d + lookAhead)));
      const most = (MAX_TURN * dt) / 1000;
      if (haversine(behind, ahead) > 5)
        heading += Math.max(
          -most,
          Math.min(most, turn(heading, bearing(behind, ahead)) * (1 - Math.exp(-dt / TURN_MS))),
        );
      map.jumpTo({ center: centre, elevation: mix(eyeGround, here) * exaggeration, bearing: heading, ...camera });
      const position = onLine(here);
      const next = onLine(spot(Math.min(total, d + 60)));
      if (haversine(position, next) > 5) course = bearing(position, next);
      arrow.setLngLat(position).setRotation(course);
      if (t >= 1) return stop(true);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  })().catch(() => stop()); // whatever went wrong, the page gets its controls back

  return () => stop();
}
