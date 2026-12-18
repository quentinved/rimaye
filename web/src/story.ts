// A fly-over or a picture of a line shaped as a phone's story: 1080 × 1920 pixels, the line's name and figures and
// the credits the map's sources ask for drawn in, handed to the phone's share sheet (Instagram, messages...) or saved.
import { frameRelief, lineLength, resample, viewBearing } from './geo.ts';
import type { Coord, LngLat } from './geo.ts';
import { terrainAt } from './terrain.ts';
import { toast } from './ui.ts';
import type { Map as MapLibreMap } from 'maplibre-gl';

/** A story's size in pixels, Instagram's. */
export const STORY = { width: 1080, height: 1920 } as const;

/** What a story says over the map. */
export interface StoryText {
  title: string;
  /** Its figures on one line: climb, length, grade. */
  facts: string;
  /** The hour of passage, in a fly-over. */
  caption?: string;
}

const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const SIDE = 72;
// Instagram's reply bar covers the foot of a story: the words stay above it.
const FOOT = 250;
const PITCH = 58;

/** Shapes the map as a story, 9:16 in the middle of the screen and drawn 1,920 pixels high (style.css,
 *  `body.story`); the function it returns gives the map its screen back. */
export function storyFrame(map: MapLibreMap): () => void {
  const ratio = map.getPixelRatio();
  document.body.classList.add('story');
  map.resize();
  map.setPixelRatio(STORY.height / map.getContainer().clientHeight);
  return () => {
    document.body.classList.remove('story');
    map.setPixelRatio(ratio);
    map.resize();
  };
}

/** The map's picture into a story's canvas. Only while the map draws (its `render` event): it is cleared after. */
export function drawMap(g: CanvasRenderingContext2D, map: MapLibreMap): void {
  // Where the map draws nothing (past the far terrain) the page shows through: the frame before would, in a video.
  g.fillStyle = getComputedStyle(document.body).backgroundColor;
  g.fillRect(0, 0, g.canvas.width, g.canvas.height);
  g.drawImage(map.getCanvas(), 0, 0, g.canvas.width, g.canvas.height);
}

/** The text in lines no wider than `max`, as `measure` reads a width, at most `lines` of them: the last one cut
 *  short with an ellipsis. A single word wider than `max` keeps a line of its own. */
export function wrap(text: string, max: number, measure: (s: string) => number, lines = Infinity): string[] {
  const out: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = out.at(-1);
    if (last !== undefined && measure(`${last} ${word}`) <= max) out[out.length - 1] = `${last} ${word}`;
    else out.push(word);
  }
  if (out.length <= lines) return out;
  const kept = out.slice(0, lines);
  let cut = `${kept.at(-1) ?? ''} ${out[lines] ?? ''}`;
  while (cut.length > 1 && measure(`${cut}…`) > max) cut = cut.slice(0, -1);
  kept[lines - 1] = `${cut.trimEnd()}…`;
  return kept;
}

/** The line's name, its figures, the hour and the map's credits at the foot of a story, on a shade that keeps
 *  them readable over snow. */
export function drawWords(g: CanvasRenderingContext2D, { title, facts, caption = '' }: StoryText): void {
  const { width: w, height: h } = g.canvas;
  const credits = (document.querySelector('.maplibregl-ctrl-attrib-inner')?.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const max = w - 2 * SIDE;
  const rows: { font: string; line: number; text: string; alpha: number; gap: number }[] = [];
  const add = (weight: number, size: number, text: string, lines = Infinity, alpha = 1, gap = 0): void => {
    const font = `${weight} ${size}px ${FONT}`;
    g.font = font;
    wrap(text, max, (s) => g.measureText(s).width, lines).forEach((t, i) =>
      rows.push({ font, line: size * 1.22, text: t, alpha, gap: i ? 0 : gap }),
    );
  };
  add(800, 76, title || 'Rimaye', 2);
  add(600, 46, facts, 1, 1, 10);
  add(500, 34, caption, 1, 0.9, 6);
  // Every source the map draws from asks for its credit: small, but in the picture.
  add(400, 19, `Rimaye · ${credits}`, Infinity, 0.8, 24);
  let y = h - FOOT - rows.reduce((s, r) => s + r.gap + r.line, 0);
  const shade = g.createLinearGradient(0, y - 300, 0, h);
  shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
  shade.addColorStop(300 / (h - y + 300), 'rgba(0, 0, 0, 0.55)');
  shade.addColorStop(1, 'rgba(0, 0, 0, 0.7)');
  g.fillStyle = shade;
  g.fillRect(0, y - 300, w, h - y + 300);
  g.save();
  g.fillStyle = '#fff';
  g.shadowColor = 'rgba(0, 0, 0, 0.55)';
  g.shadowBlur = 12;
  g.textBaseline = 'top';
  for (const r of rows) {
    y += r.gap;
    g.font = r.font;
    g.globalAlpha = r.alpha;
    g.fillText(r.text, SIDE, y, max);
    y += r.line;
  }
  g.restore();
}

/** The file name a story is saved under: the line's name, plain. */
export function storyName(title: string, ext: string): string {
  const name = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return `rimaye-${name || 'survol'}.${ext}`;
}

/** The whole line in 3D, framed clear of Instagram's bars, as a JPEG story; null when the map gave no picture.
 *  The map must already be shaped as a story (storyFrame); `text` is read once the picture is there. */
export async function storyPhoto(
  map: MapLibreMap,
  coords: readonly Coord[],
  text: () => StoryText,
): Promise<File | null> {
  map.stop();
  map.setCenterClampedToGround(true); // the fly-over lets the camera's centre leave the ground
  const length = lineLength(coords);
  const points = resample(coords, Math.max(10, length / 80));
  const z = length > 20000 ? 9 : 12;
  const lift = map.getTerrain()?.exaggeration ?? 0;
  const terrain = await terrainAt(
    points.map((p) => [p.lng, p.lat]),
    z,
  );
  const ground = points.map((p, i) => {
    const t = terrain[i];
    return { lng: p.lng, lat: p.lat, e: (t?.e ?? NaN) * lift, slope: t?.slope ?? NaN, aspect: t?.aspect };
  });
  const bearing = viewBearing(ground, map.getBearing()) ?? map.getBearing();
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const none = { top: 0, bottom: 0, left: 0, right: 0 };
  const box = { top: 0.16 * height, bottom: 0.38 * height, left: 0.08 * width, right: 0.08 * width };
  const heights = async (at: LngLat[]): Promise<number[]> => (await terrainAt(at, z)).map((t) => t.e * lift);
  const fov = map.getVerticalFieldOfView();
  const fit = await frameRelief(
    ground,
    { bearing, pitch: PITCH, fov, width, height, padding: none, box, maxZoom: 15 },
    heights,
  );
  if (!fit) return null;
  map.jumpTo({ ...fit, bearing, pitch: PITCH, padding: none });
  // A picture is worth waiting for: a slow phone or network gets 20 s to bring the tiles in.
  await Promise.race([map.once('idle'), new Promise((done) => setTimeout(done, 20_000))]);
  const canvas = Object.assign(document.createElement('canvas'), STORY);
  const g = canvas.getContext('2d');
  if (!g) return null;
  await new Promise<void>((drawn) => {
    map.once('render', () => {
      drawMap(g, map);
      drawWords(g, text());
      drawn();
    });
    map.triggerRepaint();
  });
  const jpeg = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.9));
  return jpeg && new File([jpeg], storyName(text().title, 'jpg'), { type: 'image/jpeg' });
}

function save(file: File): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

/** Hands a story to the phone's share sheet, Instagram among its apps, or saves it. A share has to follow a tap
 *  closely, and the story took longer than that: a toast asks for the tap. A computer saves it: its share sheet
 *  has nowhere to keep a file. Inside the iPhone app a file the page saves opens the app's own share sheet
 *  (ios/Versant/MapScreen.swift). */
export function handOver(file: File, ready: string): void {
  const share =
    matchMedia('(pointer: coarse)').matches &&
    !navigator.userAgent.includes('VersantApp/') &&
    navigator.canShare?.({ files: [file] });
  if (!share) return save(file);
  // shortcut: the offer lasts as long as a toast with a button (8 s), a missed one means filming again; a lasting
  // button if people miss it.
  toast(ready, {
    label: 'Partager',
    run: () => {
      navigator.share({ files: [file] }).catch((e: unknown) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) save(file);
      });
    },
  });
}
