// 3D fly-over: the camera follows the line from low behind, looking ahead along it, and an arrow marks where it is on
// the line. The light is the day's at each place: from the hour you leave, the walk's own pace (DIN or Munter) gives
// the hour you pass, and the sun lights the relief and casts its shadows from where it is then. Any touch, scroll or
// Esc stops it; Record flies it again from the start and saves it as a video.
// The view centre's altitude comes from the terrain model along the route (smoothed): left to MapLibre,
// it lags behind on a climb and the camera ends up inside the mountain.
import {
  aspectLabel,
  deg,
  haversine,
  metersPerPixel,
  passageHours,
  rad,
  resample,
  sunPosition,
  sunTimes,
} from './geo.ts';
import type { Coord, Discipline, LngLat } from './geo.ts';
import { castShadows, setVisible } from './map.ts';
import { terrainAt } from './terrain.ts';
import { $, readStored, writeStored } from './ui.ts';
import { compass } from './wind.ts';
import type { Map as MapLibreMap } from 'maplibre-gl';

/** What a fly-over takes besides the line. */
export interface FlyoverOptions {
  /** Called once when the flight ends; `finished` is true when it reached the end of the line, false when it was interrupted. */
  onEnd?: (finished: boolean) => void;
  /** The pace the hours of passage are worked out at. */
  activity?: Discipline;
  /** The line's name, in the video's caption and file name. */
  title?: string;
  /** Moved along by the person, scrolling, dragging or pressing the arrow keys, not by the clock; it waits at the end
   *  until stopped. Whatever covers the map takes the drags, so the map does not pan under them. */
  scrub?: boolean;
  /** Where the flight is, each frame: metres from the line's start. */
  onPlace?: (d: number) => void;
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
const DISTANCE = 650; // metres from the camera to the point it looks at
const PITCH = 72; // low behind the line, the horizon in sight; lifted where the slope behind would be in the way
const LOWEST = 45; // the most the camera lifts, over a slope steeper than the view
const CLEAR = 70; // metres the camera keeps above the ground under it
const SPEED = 160; // m/s along the line
const GLIDE = 15; // the camera follows the line averaged over 15 samples (300 m) each side, so a zigzag does not swing it
const TURN_MS = 1500; // time the view takes to come round to a new direction
const SLOW = 0.75; // share of its speed the flight keeps once the map has fallen behind, so the sharp tiles catch up
const LAG_MS = 1500; // without all its tiles for longer than this, the map has fallen behind (a moving map is rarely complete)
const MAX_TURN = 20; // degrees per second at most: a hairpin is a slow sweep, the line stays in the centre meanwhile
const SHADOW_EVERY = 15; // minutes of the walk between two redraws of the shadows: each is a screen of tiles
const START = 'versant.flight.start';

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

const hhmm = (min: number): string =>
  `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(Math.floor(min) % 60).padStart(2, '0')}`;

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

// The first a browser can write: MP4 plays everywhere, WebM where MP4 is not offered (older Firefox).
const VIDEO = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
const canRecord = (): boolean =>
  typeof MediaRecorder !== 'undefined' &&
  'captureStream' in HTMLCanvasElement.prototype &&
  !navigator.userAgent.includes('VersantApp/') && // the app's web view saves no downloads
  VIDEO.some((t) => MediaRecorder.isTypeSupported(t));

interface Recording {
  finish(keep: boolean): void;
}

/** Records the map as drawn, with the arrow, a caption and the map's credits burnt in, until finished. */
function record(
  map: MapLibreMap,
  title: string,
  now: () => { at: LngLat; course: number; caption: string },
): Recording | null {
  const type = VIDEO.find((t) => MediaRecorder.isTypeSupported(t));
  const source = map.getCanvas();
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1920 / source.width);
  canvas.width = 2 * Math.round((source.width * scale) / 2); // even sides: H.264 takes no odd ones
  canvas.height = 2 * Math.round((source.height * scale) / 2);
  const g = canvas.getContext('2d');
  if (!type || !g) return null;
  const credits = (document.querySelector('.maplibregl-ctrl-attrib-inner')?.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const px = canvas.width / map.getContainer().clientWidth;
  // Drawn as the map draws each frame: its picture is still there then, before the browser clears it.
  const draw = (): void => {
    g.drawImage(source, 0, 0, canvas.width, canvas.height);
    const { at, course, caption } = now();
    const p = map.project(at);
    g.save();
    g.translate(p.x * px, p.y * px);
    g.rotate(rad(course - map.getBearing()));
    g.scale(px, px);
    g.fillStyle = '#3d7bff';
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, -11);
    g.lineTo(8, 9);
    g.lineTo(0, 5);
    g.lineTo(-8, 9);
    g.closePath();
    g.stroke();
    g.fill();
    g.restore();
    const u = canvas.height / 100;
    g.shadowColor = 'rgba(0, 0, 0, 0.6)';
    g.shadowBlur = u;
    g.fillStyle = '#fff';
    g.font = `700 ${3.2 * u}px system-ui, sans-serif`;
    g.fillText(title || 'Rimaye', 3 * u, canvas.height - 9 * u);
    g.font = `500 ${2.4 * u}px system-ui, sans-serif`;
    g.fillText(caption, 3 * u, canvas.height - 5.5 * u);
    g.font = `400 ${1.5 * u}px system-ui, sans-serif`;
    g.globalAlpha = 0.85;
    g.fillText(`Rimaye · ${credits}`, 3 * u, canvas.height - 2.2 * u, canvas.width - 6 * u);
    g.globalAlpha = 1;
    g.shadowBlur = 0;
  };
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 8_000_000 });
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  map.on('render', draw);
  recorder.start(1000);
  return {
    finish(keep) {
      map.off('render', draw);
      recorder.onstop = () => {
        if (!keep) return;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(chunks, { type }));
        const name = (title || 'survol')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^\w]+/g, '-')
          .replace(/^-|-$/g, '');
        a.download = `rimaye-${name.toLowerCase() || 'survol'}.${type.startsWith('video/mp4') ? 'mp4' : 'webm'}`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      };
      recorder.stop();
    },
  };
}

/** Half an hour after today's sunrise where the line starts, to the quarter: a first flight in the light. */
function firstLight(at: Coord | undefined): string {
  const rise = at ? sunTimes(new Date(), at[1], at[0]).rise : null;
  return hhmm(rise == null ? 480 : Math.ceil((rise + 30) / 15) * 15);
}

/** Starts the flight along the line; the function it returns stops it. */
export function flyAlong(
  map: MapLibreMap,
  coords: readonly Coord[],
  { onEnd, activity = 'hike', title = '', scrub = false, onPlace }: FlyoverOptions = {},
): () => void {
  let stopped = false;
  let total = 0;
  let want = 0; // scrubbing: where the person asked to be, metres along the line
  let dragY: number | null = null;
  let frame = 0;
  let recording: Recording | null = null;
  let restart = false;
  // Where the flight is, on the line itself, turned the way it goes (the camera only follows the smoothed line).
  const arrow = new maplibregl.Marker({
    element: arrowElement(),
    rotationAlignment: 'map',
    pitchAlignment: 'viewport',
    opacityWhenCovered: '1',
  });
  const bar = $('#flight-bar');
  const startInput = $<HTMLInputElement>('#flight-start');
  const recordButton = $<HTMLButtonElement>('#flight-record');
  startInput.value = readStored<string | null>(START, null) ?? firstLight(coords[0]);
  recordButton.hidden = !canRecord();
  recordButton.disabled = false;
  recordButton.textContent = 'Enregistrer la vidéo';
  const minutesOf = (v: string): number => {
    const [h = 8, m = 0] = v.split(':').map(Number);
    return h * 60 + m;
  };
  let leave = minutesOf(startInput.value);
  const onStart = (): void => {
    if (!startInput.value) return;
    leave = minutesOf(startInput.value);
    writeStored(START, startInput.value);
  };
  const onRecord = (): void => {
    restart = true;
    recordButton.disabled = true;
    recordButton.textContent = 'Enregistrement…';
  };
  startInput.addEventListener('input', onStart);
  recordButton.addEventListener('click', onRecord);
  bar.hidden = scrub;

  // Wherever the map is lit, the light is the flight's own, from its hour of passage; the topographic map without the
  // sun keeps its printed relief. Scrubbed, the flight has no hour to light: the map keeps its own light. The sun dial
  // (sun.ts) hears the flight start and end, and gives back its own sky, then its own hour.
  const before = ['hillshade', 'sun-shade', 'night'].map(
    (id) => [id, map.getLayoutProperty(id, 'visibility')] as const,
  );
  const lights = !scrub && before.some(([id, v]) => id !== 'night' && v === 'visible');
  if (lights) {
    setVisible(map, ['hillshade'], false);
    setVisible(map, ['sun-shade'], true);
    document.dispatchEvent(new Event('flightstart'));
  }

  const events = scrub
    ? ['wheel', 'keydown', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel']
    : ['mousedown', 'wheel', 'touchstart', 'keydown'];
  const KEYS: Record<string, number> = { ArrowDown: 1, ' ': 1, PageDown: 4, ArrowUp: -1, PageUp: -4 };
  // A whole line is about 2,500 pixels of wheel and 1,200 of drag, whatever its length: a couloir and a long tour
  // take the same gesture.
  const move = (e: Event): void => {
    if (e instanceof KeyboardEvent) {
      if (e.key === 'Escape') return stop();
      const keyed = KEYS[e.key];
      if (keyed === undefined) return;
      want += (keyed * total) / 40;
    } else if (e instanceof WheelEvent) want += (e.deltaY * total) / 2500;
    else if (e instanceof PointerEvent) {
      if (e.target instanceof Element && e.target.closest('button, a')) return;
      if (e.type === 'pointerdown') dragY = e.clientY;
      else if (e.type === 'pointermove' && dragY !== null) {
        want += ((dragY - e.clientY) * total) / 1200;
        dragY = e.clientY;
      } else dragY = null;
    }
    want = Math.min(total, Math.max(0, want));
    if (e.cancelable) e.preventDefault();
  };
  const interrupt = (e: Event): void => {
    // The Escape that ends the flight is the flight's: the page under it would close too (app.ts).
    if (e instanceof KeyboardEvent && e.key === 'Escape') e.stopPropagation();
    if (scrub) return move(e);
    if (e.target instanceof Node && bar.contains(e.target) && !(e instanceof KeyboardEvent && e.key === 'Escape'))
      return;
    if (e.type !== 'keydown' || (e instanceof KeyboardEvent && e.key === 'Escape')) stop();
  };
  function stop(finished = false): void {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    arrow.remove();
    events.forEach((ev) => window.removeEventListener(ev, interrupt, true));
    startInput.removeEventListener('input', onStart);
    recordButton.removeEventListener('click', onRecord);
    bar.hidden = true;
    recording?.finish(finished);
    if (lights) {
      castShadows(map, null);
      for (const [id, v] of before) setVisible(map, [id], v === 'visible');
      document.dispatchEvent(new Event('flightend'));
    }
    map.setCenterClampedToGround(true);
    onEnd?.(finished);
  }
  events.forEach((ev) => window.addEventListener(ev, interrupt, { capture: true, passive: false }));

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
    const hours = passageHours(
      pts.map((p) => p.d),
      raw,
      activity,
    );
    // What the camera looks at: the line and the ground under it, smoothed, so it glides past zigzags and bumps.
    const eyeLng = glide(lng, GLIDE);
    const eyeLat = glide(lat, GLIDE);
    const eyeGround = glide(raw, GLIDE);
    const exaggeration = map.getTerrain()?.exaggeration ?? 1;
    total = end.d;
    const duration = Math.min(60000, Math.max(12000, (total / SPEED) * 1000)); // 12–60 s, so a long line flies faster
    const lookAhead = Math.min(900, total / 4);
    const zoom = zoomFor(map, start.lat, DISTANCE);
    let pitch = PITCH;

    const spot = (d: number): Spot => {
      let i = 0;
      while (i < pts.length - 2 && pts[i + 1]!.d < d) i++;
      const a = pts[i]!;
      const b = pts[i + 1]!;
      return { i, t: b.d > a.d ? Math.min(1, Math.max(0, (d - a.d) / (b.d - a.d))) : 0 };
    };
    const onLine = (s: Spot): LngLat => [mix(lng, s), mix(lat, s)];
    const eye = (s: Spot): LngLat => [mix(eyeLng, s), mix(eyeLat, s)];

    // The hour of passage at a place on the line, and the sun's light from where it is then.
    let shadowsAt = -Infinity;
    let caption = '';
    const light = (s: Spot): void => {
      const minutes = leave + mix(hours, s) * 60;
      const [x, y] = onLine(s);
      const when = new Date();
      when.setHours(0, minutes, 0, 0);
      const sun = sunPosition(when, y, x);
      caption =
        sun.altitude > 0
          ? `${hhmm(minutes)} · soleil à ${Math.round(sun.altitude)}° côté ${aspectLabel(compass(sun.azimuth))}`
          : `${hhmm(minutes)} · avant le lever ou après le coucher du soleil`;
      $('#flight-time').textContent = caption;
      if (!lights) return;
      map.setPaintProperty('sun-shade', 'hillshade-illumination-direction', sun.azimuth);
      map.setPaintProperty('sun-shade', 'hillshade-illumination-altitude', Math.min(88, Math.max(10, sun.altitude)));
      map.setPaintProperty(
        'sun-shade',
        'hillshade-exaggeration',
        sun.altitude > 0 ? 0.42 + 0.2 * (1 - Math.min(1, sun.altitude / 40)) : 0.15,
      );
      // Dusk and night: the map darkens as the sun goes under, as on the sun dial.
      setVisible(map, ['night'], sun.altitude < 4);
      map.setPaintProperty('night', 'background-opacity', Math.min(0.55, Math.max(0, (4 - sun.altitude) * 0.05)));
      if (Math.abs(minutes - shadowsAt) >= SHADOW_EVERY) {
        castShadows(map, sun);
        shadowsAt = minutes;
      }
    };

    // The pitch that keeps the ground under the camera, or between it and the line, out of the view. At a share s of
    // the way back, the sight line is s·DISTANCE·cos(pitch) up.
    const clearPitch = (centre: LngLat, elevation: number, heading: number): number => {
      const back = DISTANCE * Math.sin(rad(pitch));
      let target = PITCH;
      for (const s of [0.3, 0.55, 0.8, 1]) {
        const at: LngLat = [
          centre[0] - (Math.sin(rad(heading)) * back * s) / (111_320 * Math.cos(rad(centre[1]))),
          centre[1] - (Math.cos(rad(heading)) * back * s) / 111_320,
        ];
        const under = map.queryTerrainElevation(at) ?? elevation;
        const room = Math.min(1, Math.max(-1, (under + CLEAR * s - elevation) / (s * DISTANCE)));
        target = Math.min(target, deg(Math.acos(room)));
      }
      return Math.max(LOWEST, target);
    };

    map.setCenterClampedToGround(false);
    const first = spot(0);
    let heading = bearing(eye(first), eye(spot(lookAhead)));
    // A line that starts on a summit or under a wall starts lifted already, not inside the ground for the first seconds.
    pitch = clearPitch(eye(first), mix(eyeGround, first) * exaggeration, heading);
    let course = bearing(onLine(first), onLine(spot(Math.min(total, 60))));
    arrow.setLngLat(onLine(first)).setRotation(course).addTo(map);
    light(first);
    onPlace?.(0);
    map.easeTo({
      center: eye(first),
      elevation: mix(eyeGround, first) * exaggeration,
      bearing: heading,
      pitch,
      zoom,
      duration: 1800,
    });
    // The flight leaves once the first view is drawn: the map is idle when the move is over and its tiles are in (6 s at most).
    await Promise.race([map.once('idle'), new Promise((done) => setTimeout(done, 6000))]);
    if (stopped) return;
    let last = performance.now();
    let clock = 0; // the flight's own time: it runs slower while the map is behind
    let pace = 1;
    let complete = last; // when the map last had all its tiles
    let along = 0; // scrubbing: where the flight is, easing towards where it was asked to be
    let settled = false; // scrubbing: the camera got there, lifted and turned, and has nothing left to redraw

    const step = (now: number): void => {
      if (stopped) return;
      const dt = Math.min(100, now - last);
      last = now;
      if (restart) {
        // Record: from the start again, on camera.
        restart = false;
        clock = 0;
        heading = bearing(eye(first), eye(spot(lookAhead)));
        recording = record(map, title, () => ({
          at: onLine(spot(ease(Math.min(1, clock / duration)) * total)),
          course,
          caption,
        }));
      }
      if (map.areTilesLoaded()) complete = now;
      pace += ((now - complete > LAG_MS ? SLOW : 1) - pace) * (1 - Math.exp(-dt / 500)); // eased, so the speed never jumps
      clock += dt * pace;
      const t = Math.min(1, clock / duration);
      // Scrubbed and come to rest: the view holds still until the next scroll, with nothing redrawn meanwhile.
      if (scrub && settled && Math.abs(want - along) < 0.05) {
        frame = requestAnimationFrame(step);
        return;
      }
      along += (want - along) * (1 - Math.exp(-dt / 250));
      const d = scrub ? along : ease(t) * total;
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
      // The camera stays low unless the ground rises into its view of the line: then it lifts, quickly, and settles
      // back slowly.
      const elevation = mix(eyeGround, here) * exaggeration;
      const target = clearPitch(centre, elevation, heading);
      pitch += (target - pitch) * (1 - Math.exp(-dt / (target < pitch ? 250 : 2000)));
      settled =
        Math.abs(want - along) < 0.05 &&
        Math.abs(target - pitch) < 0.05 &&
        (haversine(behind, ahead) <= 5 || Math.abs(turn(heading, bearing(behind, ahead))) < 0.05);
      map.jumpTo({ center: centre, elevation, bearing: heading, pitch, zoom });
      const position = onLine(here);
      const next = onLine(spot(Math.min(total, d + 60)));
      if (haversine(position, next) > 5) course = bearing(position, next);
      arrow.setLngLat(position).setRotation(course);
      light(here);
      onPlace?.(d);
      if (t >= 1 && !scrub) return stop(true);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  })().catch(() => stop()); // whatever went wrong, the page gets its controls back

  return () => stop();
}
