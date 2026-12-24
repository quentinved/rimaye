// Winter: snow laid over the sharp summer photos where a real satellite pass saw it. Copernicus Sentinel-2 passes
// every 2–5 days (sites/esri-sentinel.ts); its infrared tells snow from cloud and bare ground. By default the snow is
// last winter's end, each place from its clearest pass of mid-February to March (geo.ts lateWinter), so no cloud
// leaves a hole; Latest ranks the recent passes over the area in view, shows the clearest, and lets people step
// through the others. The tiles themselves are drawn by the terrain worker (geo.ts winterRGBA), which also sheds
// snow from cliffs, fills cloud with the pass's own snowline, and ends the snow on the trees and rock of the photo
// under it.
import type { Map as MapLibreMap, RasterSourceSpecification, RasterTileSource } from 'maplibre-gl';
import { $, closest, escapeHtml, fmtM, readStored, toast, writeStored, ICON } from './ui.ts';
import { BRIGHT, passImage, passDays } from './sites/esri-sentinel.ts';
import {
  EARTH_CIRCUMFERENCE,
  lateWinter,
  lateWinterYear,
  mercLat,
  mercLng,
  mercX,
  mercY,
  rad,
  seenSnow,
} from './geo.ts';
import type { Coord } from './geo.ts';
import { terrainAt } from './terrain.ts';

/** Which snow is shown: the end of the last winter, or the latest clear pass. */
type WinterMode = 'clean' | 'latest';

/** A satellite pass over the area in view: its day (YYYY-MM-DD), or the year (YYYY) of a late winter seen from each
 *  place's clearest pass; the share of the area it reached and the share of that it saw through cloud (0–1), and the
 *  elevation its snow starts at (m), null when it saw none. */
export interface Pass {
  date: string;
  coverage: number;
  clear: number;
  snowline: number | null;
}

/** The ranked passes of an area as localStorage keeps them, with when they were ranked (ms). */
interface CachedPasses {
  at: number;
  passes: Pass[];
}

interface WinterState {
  on: boolean;
  mode: WinterMode;
  /** Clearest first. */
  passes: Pass[];
  /** The pass on the map; null while searching or when none is clear enough. */
  pass: Pass | null;
  /** The search under way, or null. */
  abort: AbortController | null;
  /** The area and mode the passes were ranked for: also their key in localStorage. */
  areaKey: string | null;
}

export interface WinterImagery {
  setEnabled(on: boolean): void;
  /** The day of the pass on the map, or null. */
  readonly date: string | null;
}

// Pixels a side of the picture a pass is read from, ~95 m each over the 12 km around the centre: the widest box the
// site still answers at this size (sites/esri-sentinel.ts). Twice as wide, a winter's twenty passes weighed 2.5 MB.
const SIDE = 128;
const ESTIMATE = 1500; // snowline (m) when no pass is clear: a midwinter guess for the Alps
// The snowline only paints what the pass did not see, and every new one is a screen of tiles to draw again.
const SNOWLINE_STEP = 250;
const NO_SNOW = 9000; // above every summit

const snowTiles = (snowline: number, date: string): string =>
  `winter://{z}/{x}/{y}/${Math.round(snowline / SNOWLINE_STEP) * SNOWLINE_STEP}/${date.replaceAll('-', '') || 0}`;

// Source for the map style: the late winter from the first tile, over the estimate until its own snowline is read.
export const winterSource = (): RasterSourceSpecification => ({
  type: 'raster',
  tiles: [snowTiles(ESTIMATE, String(lateWinterYear(new Date())))],
  tileSize: 512,
  // The photo places the snow's edge (geo.ts winterRGBA): drawn down to its pixels, under a metre.
  maxzoom: 16,
  attribution:
    'Neige\u00a0: <a href="https://www.copernicus.eu">Copernicus</a> Sentinel-2 via <a href="https://livingatlas.arcgis.com">Esri</a>',
});

const iso = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number): Date => new Date(d.getTime() + n * 86400000);
const isAbort = (err: unknown): boolean => err instanceof Error && err.name === 'AbortError';

// The passes Latest ranks: the last 50 days.
const recentDays = (): string[] => Array.from({ length: 50 }, (_, i) => iso(addDays(new Date(), -2 - i)));

/** The elevation that best parts snow from bare ground: the least snow cover (0–1) left below it and the least
 *  bare ground above it. null when there is no snow to part. */
export function snowline(ground: readonly { e: number; snow: number }[]): number | null {
  const sorted = [...ground].sort((a, b) => a.e - b.e);
  const first = sorted[0];
  if (!first || sorted.reduce((sum, g) => sum + g.snow, 0) < 0.01 * sorted.length) return null;
  // Start with the line below everything (every bare pixel is a miss), then lower each pixel under it in turn.
  let misses = sorted.reduce((sum, g) => sum + 1 - g.snow, 0);
  let best = misses;
  let line = first.e;
  sorted.forEach((g, i) => {
    misses += 2 * g.snow - 1;
    if (misses < best) {
      best = misses;
      line = ((sorted[i + 1]?.e ?? g.e) + g.e) / 2;
    }
  });
  return line;
}

/** What a pass's picture (RGBA: green, infrared, infrared, 0 to BRIGHT) shows of the ground under it, given the
 *  elevation of each pixel (m, NaN where unknown). The snowline is read from the snow as it is painted, so cloud
 *  filled in below it looks like the clear ground around it. */
export function readPass(px: ArrayLike<number>, elevations: ArrayLike<number>): Omit<Pass, 'date'> {
  const painted = seenSnow(px, BRIGHT);
  const ground: { e: number; snow: number }[] = [];
  let reached = 0;
  let seen = 0;
  painted.forEach((snow, i) => {
    if (px[i * 4 + 3]! >= 200) reached++;
    if (Number.isNaN(snow)) return;
    seen++;
    if (Number.isFinite(elevations[i])) ground.push({ e: elevations[i]!, snow });
  });
  return {
    coverage: reached / elevations.length,
    clear: reached ? seen / reached : 0,
    snowline: snowline(ground),
  };
}

const score = (p: Pass): number => p.coverage * p.clear;
const usable = (p: Pass): boolean => p.coverage > 0.6 && p.clear > 0.5;

/** The pass to show first among passes ranked clearest first: the newest that is mostly clear, else the clearest. */
export function firstPass(passes: readonly Pass[]): Pass | null {
  const newest = passes.filter((p) => p.clear >= 0.8).sort((a, b) => b.date.localeCompare(a.date));
  return newest[0] ?? passes[0] ?? null;
}

// The box ("w,s,e,n" in Web Mercator) 12 km across around a point, and the lng/lat of each of its SIDE² pixels.
function areaAround(lng: number, lat: number): { bbox: string; pixels: Coord[] } {
  const half = 6000 / Math.cos(rad(lat));
  const x = (mercX(lng) - 0.5) * EARTH_CIRCUMFERENCE;
  const y = (0.5 - mercY(lat)) * EARTH_CIRCUMFERENCE;
  const step = (2 * half) / SIDE;
  const pixels = Array.from({ length: SIDE * SIDE }, (_, i): Coord => {
    const mx = x - half + ((i % SIDE) + 0.5) * step;
    const my = y + half - (Math.floor(i / SIDE) + 0.5) * step;
    return [mercLng(mx / EARTH_CIRCUMFERENCE + 0.5), mercLat(0.5 - my / EARTH_CIRCUMFERENCE)];
  });
  return { bbox: [x - half, y - half, x + half, y + half].map(Math.round).join(','), pixels };
}

async function scorePass(
  bbox: string,
  date: string,
  [from, to]: readonly [string, string],
  elevations: Float32Array,
  signal: AbortSignal,
): Promise<Pass> {
  const picture = await passImage(bbox, SIDE, from, to, signal);
  if (!picture) return { date, coverage: 0, clear: 0, snowline: null };
  const bmp = await createImageBitmap(picture, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const ctx = new OffscreenCanvas(SIDE, SIDE).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2D canvas'); // rankPasses skips the pass
  ctx.drawImage(bmp, 0, 0, SIDE, SIDE); // the site may send a larger picture than asked
  return { date, ...readPass(ctx.getImageData(0, 0, SIDE, SIDE).data, elevations) };
}

async function rankPasses(lng: number, lat: number, dates: readonly string[], signal: AbortSignal): Promise<Pass[]> {
  const { bbox, pixels } = areaAround(lng, lat);
  // Only the days a satellite passed over the box, not mostly cloud: a third of the candidates or fewer.
  const sorted = [...dates].sort();
  const [passed, ground] = await Promise.all([
    passDays(bbox, sorted[0] ?? '', sorted[sorted.length - 1] ?? '', signal),
    terrainAt(pixels, 10),
  ]);
  const elevations = Float32Array.from(ground, (t) => t.e);
  const days = dates.filter((d) => passed.includes(d));
  const queue = days.values(); // one for the six workers: each takes the next date
  const out: Pass[] = [];
  const worker = async (): Promise<void> => {
    for (const date of queue) {
      try {
        out.push(await scorePass(bbox, date, [date, date], elevations, signal));
      } catch (err) {
        if (isAbort(err)) throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return out.filter(usable).sort((a, b) => score(b) - score(a));
}

// The late winter of `year` over the area, as one pass: its snowline paints the snow where no pass saw the ground.
async function lateWinterPass(lng: number, lat: number, year: number, signal: AbortSignal): Promise<Pass[]> {
  const { bbox, pixels } = areaAround(lng, lat);
  const elevations = Float32Array.from(await terrainAt(pixels, 10), (t) => t.e);
  const pass = await scorePass(bbox, String(year), lateWinter(year), elevations, signal);
  return usable(pass) ? [pass] : [];
}

// ---- Map layer and the date chip ----

export function createWinterImagery(map: MapLibreMap): WinterImagery {
  const chip = $('#winter-chip');
  const state: WinterState = { on: false, mode: 'clean', passes: [], pass: null, abort: null, areaKey: null };

  // A new area (about 10 km away) gets its own clearest pass.
  const areaKey = (): string => {
    const { lng, lat } = map.getCenter();
    return `versant.winter.snow.${state.mode}.${lng.toFixed(1)},${lat.toFixed(1)}`;
  };
  const chrono = (): Pass[] => [...state.passes].sort((a, b) => a.date.localeCompare(b.date));

  function render(): void {
    chip.hidden = !state.on;
    if (!state.on) return;
    const { pass } = state;
    const clean = state.mode === 'clean';
    const label = pass
      ? clean
        ? `Fin d’hiver ${pass.date}`
        : new Date(`${pass.date}T12:00:00`).toLocaleDateString('fr-FR', {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          })
      : state.abort
        ? clean
          ? 'Lecture de la fin d’hiver…'
          : 'Recherche du passage le plus dégagé…'
        : 'Pas de passage dégagé ici';
    const reading = !pass
      ? `Neige estimée dès ${fmtM(ESTIMATE)}`
      : pass.snowline === null
        ? 'Pas de neige vue sur ce passage'
        : `Neige en terrain dégagé à partir de ${fmtM(Math.round(pass.snowline / 50) * 50)} environ`;
    const list = chrono();
    const at = list.findIndex((p) => p.date === pass?.date);
    const more = clean ? ' · mi-février à fin mars' : list.length > 1 ? ` · ${list.length} jours dégagés` : '';
    chip.innerHTML = `
      <span class="chip-icon">${ICON.snow}</span>
      <span class="chip-text"><b>${escapeHtml(label)}</b><small>${escapeHtml(reading + more)}</small></span>
      ${
        clean
          ? ''
          : `<button type="button" class="icon-btn" data-step="-1" aria-label="Passage précédent" ${at <= 0 ? 'disabled' : ''}>${ICON.chevronL}</button>
      <button type="button" class="icon-btn" data-step="1" aria-label="Passage suivant" ${at < 0 || at >= list.length - 1 ? 'disabled' : ''}>${ICON.chevronR}</button>`
      }
      <div class="seg small" role="group" aria-label="Quelle neige">
        <button type="button" data-mode="clean" aria-pressed="${clean}">Fin d’hiver</button>
        <button type="button" data-mode="latest" aria-pressed="${!clean}">Le plus récent</button>
      </div>`;
  }

  function show(pass: Pass | null): void {
    state.pass = pass;
    const tiles = pass ? snowTiles(pass.snowline ?? NO_SNOW, pass.date) : snowTiles(ESTIMATE, '');
    const source = map.getSource<RasterTileSource>('winter')!; // in the style from the first render
    if (source.tiles[0] !== tiles) source.setTiles([tiles]);
    render();
  }

  async function find(): Promise<void> {
    state.abort?.abort();
    const abort = (state.abort = new AbortController());
    const key = (state.areaKey = areaKey());
    const cached = readStored<CachedPasses | null>(key, null);
    if (cached && Date.now() - cached.at < (state.mode === 'latest' ? 6 : 24 * 30) * 3600e3) {
      state.passes = cached.passes;
      state.abort = null;
      return show(firstPass(state.passes));
    }
    state.passes = [];
    state.pass = null;
    render();
    try {
      // The map's own tiles first: on a phone's connection the terrain and the photos waited behind the passes.
      if (!map.loaded()) await map.once('idle');
      if (abort.signal.aborted) return;
      const { lng, lat } = map.getCenter();
      const passes =
        state.mode === 'clean'
          ? await lateWinterPass(lng, lat, lateWinterYear(new Date()), abort.signal)
          : await rankPasses(lng, lat, recentDays(), abort.signal);
      if (abort.signal.aborted) return; // a newer search began while the last picture was being read
      state.passes = passes;
      state.abort = null;
      writeStored(key, { at: Date.now(), passes } satisfies CachedPasses); // storage full: ranked again next time
      show(firstPass(passes));
      if (!passes.length)
        toast(`Pas de passage d’hiver dégagé ici\u00a0: la neige est estimée au-dessus de ${fmtM(ESTIMATE)}.`);
    } catch (err) {
      if (isAbort(err)) return;
      if (state.abort === abort) state.abort = null;
      show(null);
      toast(`Images d’hiver indisponibles\u00a0: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  chip.addEventListener('click', (e) => {
    const step = closest(e, '[data-step]')?.dataset.step;
    const mode = closest(e, '[data-mode]')?.dataset.mode as WinterMode | undefined;
    if (step) {
      const list = chrono();
      const at = list.findIndex((p) => p.date === state.pass?.date);
      const next = list[at + Number(step)];
      if (next) show(next);
    } else if (mode && mode !== state.mode) {
      state.mode = mode;
      find();
    }
  });

  map.on('moveend', () => {
    if (state.on && state.areaKey !== areaKey()) find();
  });

  return {
    setEnabled(on: boolean): void {
      state.on = on;
      map.setLayoutProperty('winter', 'visibility', on ? 'visible' : 'none');
      render();
      if (on && !state.pass) find();
    },
    get date(): string | null {
      return state.pass?.date ?? null;
    },
  };
}
