// 3D fly-over: the camera follows the line from low behind, looking ahead along it, and an arrow marks where it is on
// the line. The light is the day's at each place: from the hour you leave, the walk's own pace (DIN or Munter) gives
// the hour you pass, and the sun lights the relief and casts its shadows from where it is then. Any touch, scroll or
// Esc stops it; the story video flies it again from the start, 15 s in a phone's shape, and hands it on to share
// (story.ts); the story photo frames the whole line.
// The view centre's altitude comes from the terrain model along the route (smoothed): left to MapLibre,
// it lags behind on a climb and the camera ends up inside the mountain.
import {
  aspectLabel,
  climbStats,
  deg,
  haversine,
  metersPerPixel,
  passageHours,
  rad,
  resample,
  sunPosition,
  sunTimes,
} from './geo.ts';
import type { Coord, Discipline, LngLat, SunPosition } from './geo.ts';
import { castShadows, setVisible } from './map.ts';
import { STORY, drawMap, drawWords, handOver, storyFrame, storyName, storyPhoto } from './story.ts';
import type { StoryText } from './story.ts';
import { terrainAt } from './terrain.ts';
import { $, $$, closest, fmtKm, fmtM, readStored, toast, writeStored } from './ui.ts';
import { compass } from './wind.ts';
import type { Map as MapLibreMap } from 'maplibre-gl';

/** What a fly-over takes besides the line. */
export interface FlyoverOptions {
  /** Called once when the flight ends; `finished` is true when it reached the end of the line, false when it was interrupted. */
  onEnd?: (finished: boolean) => void;
  /** The pace the hours of passage are worked out at. */
  activity?: Discipline;
  /** The line's name, in the story's words and file name. */
  title?: string;
  /** The line's headline grade and its climb in metres, in the story's figures; without a climb the terrain gives it. */
  grade?: string | null | undefined;
  gain?: number | null | undefined;
  /** Whose line it is, as its licence asks, in the story's credits (HTML or text). */
  credit?: string | undefined;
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
const STORY_MS = 15000; // a story's length, whatever the line's
const START = 'versant.flight.start';
const PACE = 'versant.flight.speed';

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
  VIDEO.some((t) => MediaRecorder.isTypeSupported(t));

interface Recording {
  finish(keep: boolean): void;
}

/** Records the map as drawn, shaped as a story, with the arrow and the story's words burnt in, until finished; a
 *  finished one is handed on to share. */
function record(map: MapLibreMap, now: () => { at: LngLat; course: number; text: StoryText }): Recording | null {
  const mime = VIDEO.find((t) => MediaRecorder.isTypeSupported(t));
  const canvas = Object.assign(document.createElement('canvas'), STORY);
  const g = canvas.getContext('2d');
  if (!mime || !g) return null;
  const type = mime.split(';')[0] ?? mime; // a shared file takes a plain type
  // Drawn as the map draws each frame: its picture is still there then, before the browser clears it.
  const draw = (): void => {
    drawMap(g, map);
    const { at, course, text } = now();
    const p = map.project(at);
    const px = canvas.width / map.getContainer().clientWidth;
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
    drawWords(g, map, text);
  };
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: mime, videoBitsPerSecond: 8_000_000 });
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
        const name = storyName(now().text.title, type === 'video/mp4' ? 'mp4' : 'webm');
        handOver(new File(chunks, name, { type }), 'Ta vidéo est prête.');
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
  { onEnd, activity = 'hike', title = '', grade, gain, credit, scrub = false, onPlace }: FlyoverOptions = {},
): () => void {
  let stopped = false;
  let total = 0;
  let facts = ''; // the story's figures, once the terrain under the line is read
  let unshape: (() => void) | null = null; // gives the map its screen back after a story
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
  const photoButton = $<HTMLButtonElement>('#flight-photo');
  startInput.value = readStored<string | null>(START, null) ?? firstLight(coords[0]);
  recordButton.hidden = !canRecord();
  recordButton.disabled = photoButton.disabled = false;
  recordButton.textContent = 'Vidéo story';
  photoButton.textContent = 'Photo story';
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
  // How fast the person wants to go, kept for the next flight. The story keeps its own length.
  const speedBar = $('#flight-speed');
  let speed = readStored<number>(PACE, 1);
  const showSpeed = (): void => {
    for (const b of $$('[data-speed]', speedBar))
      b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === speed));
  };
  const onSpeed = (e: MouseEvent): void => {
    const picked = Number(closest(e, '[data-speed]')?.dataset.speed);
    if (!picked) return;
    speed = picked;
    writeStored(PACE, speed);
    showSpeed();
  };
  showSpeed();
  speedBar.hidden = false;
  const onRecord = (): void => {
    speedBar.hidden = true;
    speed = 1;
    restart = true;
    unshape ??= storyFrame(map);
    recordButton.disabled = photoButton.disabled = true;
    recordButton.textContent = 'Enregistrement…';
  };
  // The flight holds still while the photo frames the whole line, then ends; an interrupted one keeps no photo.
  let snapping = false;
  // Lights the map at the line's brightest hour, once the line is read, and gives the bearing with that sun behind.
  let brightest: (() => number) | null = null;
  const onPhoto = (): void => {
    snapping = true;
    unshape ??= storyFrame(map);
    recordButton.disabled = photoButton.disabled = true;
    photoButton.textContent = 'Photo…';
    arrow.remove();
    const facing = brightest?.();
    storyPhoto(map, coords, () => ({ title, facts, credit }), facing).then(
      (file) => {
        if (stopped) return;
        stop();
        if (file) handOver(file, 'Ta photo est prête.');
        else toast('La photo n’a pas pu être prise : réessaie une fois la carte chargée.');
      },
      () => stop(),
    );
  };
  startInput.addEventListener('input', onStart);
  speedBar.addEventListener('click', onSpeed);
  recordButton.addEventListener('click', onRecord);
  photoButton.addEventListener('click', onPhoto);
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
    speedBar.removeEventListener('click', onSpeed);
    recordButton.removeEventListener('click', onRecord);
    photoButton.removeEventListener('click', onPhoto);
    bar.hidden = true;
    recording?.finish(finished);
    unshape?.();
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
    const up = gain ?? climbStats(raw).gain;
    facts = [up >= 1 && `↑ ${fmtM(up)}`, fmtKm(end.d), grade].filter(Boolean).join(' · ');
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
    let duration = Math.min(60000, Math.max(12000, (total / SPEED) * 1000)); // 12–60 s, so a long line flies faster
    const lookAhead = Math.min(900, total / 4);
    let distance = DISTANCE;
    let zoom = zoomFor(map, start.lat, distance);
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
    const sunAt = (s: Spot): { minutes: number; sun: SunPosition } => {
      const minutes = leave + mix(hours, s) * 60;
      const [x, y] = onLine(s);
      const when = new Date();
      when.setHours(0, minutes, 0, 0);
      return { minutes, sun: sunPosition(when, y, x) };
    };
    const light = (s: Spot): void => {
      const { minutes, sun } = sunAt(s);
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
    // The photo's light: the hour of passage where the sun stands highest on the way, the line at its brightest.
    brightest = (): number => {
      let [best, sun] = [spot(0), sunAt(spot(0)).sun];
      for (let i = 1; i <= 40; i++) {
        const s = spot((total * i) / 40);
        const here = sunAt(s).sun;
        if (here.altitude > sun.altitude) [best, sun] = [s, here];
      }
      light(best);
      return (sun.azimuth + 180) % 360;
    };

    // The pitch that keeps the ground under the camera, or between it and the line, out of the view. At a share s of
    // the way back, the sight line is s·distance·cos(pitch) up.
    const clearPitch = (centre: LngLat, elevation: number, heading: number): number => {
      const back = distance * Math.sin(rad(pitch));
      let target = PITCH;
      for (const s of [0.3, 0.55, 0.8, 1]) {
        const at: LngLat = [
          centre[0] - (Math.sin(rad(heading)) * back * s) / (111_320 * Math.cos(rad(centre[1]))),
          centre[1] - (Math.cos(rad(heading)) * back * s) / 111_320,
        ];
        const under = map.queryTerrainElevation(at) ?? elevation;
        const room = Math.min(1, Math.max(-1, (under + CLEAR * s - elevation) / (s * distance)));
        target = Math.min(target, deg(Math.acos(room)));
      }
      return Math.max(LOWEST, target);
    };

    if (snapping) return; // the photo has the camera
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
    let waiting: number | null = null; // the story: since when it waits at the start for the map's tiles

    const step = (now: number): void => {
      if (stopped || snapping) return;
      let dt = Math.min(100, now - last);
      last = now;
      if (restart) {
        // The story: from the start again, in its own length, filmed once the map in its new shape has its tiles.
        restart = false;
        clock = 0;
        duration = STORY_MS;
        // A long line is seen from further back, so that it goes by on screen no faster than a flight at its pace.
        distance = Math.min(3000, Math.max(DISTANCE, (DISTANCE * total * 1000) / (SPEED * STORY_MS)));
        zoom = zoomFor(map, start.lat, distance);
        heading = bearing(eye(first), eye(spot(lookAhead)));
        pitch = clearPitch(eye(first), mix(eyeGround, first) * exaggeration, heading);
        waiting = now;
      }
      if (waiting !== null) {
        if ((now - waiting > 300 && map.areTilesLoaded()) || now - waiting > 8000) {
          waiting = null;
          pace = 1;
          complete = now;
          recording = record(map, () => ({
            at: onLine(spot(ease(Math.min(1, clock / duration)) * total)),
            course,
            text: { title, facts, caption, credit },
          }));
        } else dt = 0;
      }
      if (map.areTilesLoaded()) complete = now;
      pace += ((now - complete > LAG_MS ? SLOW : 1) - pace) * (1 - Math.exp(-dt / 500)); // eased, so the speed never jumps
      clock += dt * pace * speed;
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
