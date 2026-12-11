// Elevation profile and route stats, read off the terrain model; shared by the planner and the detail view.
import {
  lineLength,
  resample,
  climbStats,
  climbedSoFar,
  lineGrades,
  estimateHours,
  formatDuration,
  formatSlope,
  slopeClass,
} from './geo.ts';
import type { Coord, Discipline, LineGrades, ProfileSample } from './geo.ts';
import { terrainAt } from './terrain.ts';
import { $, fmtKm, fmtM, escapeHtml } from './ui.ts';
import type { Map as MapLibreMap, Marker } from 'maplibre-gl';

/** What a line adds up to: its length, climb and drop, lowest and highest points (metres), its grades,
 *  the steepest terrain under it (degrees) and the time it takes (hours). */
export interface ProfileStats extends LineGrades {
  distance: number;
  gain: number;
  loss: number;
  min: number;
  max: number;
  steepest: number;
  hours: number;
}

/** A line read off the terrain model: its samples (those with a known elevation) and its stats. */
interface Analysis {
  samples: ProfileSample[];
  stats: ProfileStats;
}

/** How a profile is shown: the activity its time is worked out for, and the title above it. */
export interface ProfileOptions {
  activity?: Discipline;
  title?: string;
}

/** The elevation profile panel under the map, shared by the planner and the detail view. */
export interface Profile {
  /** Returns the stats, or null when superseded by a newer call. */
  show(parts: readonly (readonly Coord[])[], options?: ProfileOptions): Promise<ProfileStats | null>;
  hide(): void;
  /** Of the line shown; null when none is. */
  readonly stats: ProfileStats | null;
  /** Points along the line shown, with their elevation and terrain slope. */
  readonly samples: ProfileSample[];
}

const PAD = { l: 46, r: 12, t: 10, b: 20 };

/** Samples along the parts (continuous pieces of a line), with elevation and terrain slope, and the stats. */
export async function analyse(parts: readonly (readonly Coord[])[], activity: Discipline): Promise<Analysis | null> {
  const clean = parts.filter((p) => p.length > 1);
  if (!clean.length) return null;
  const lengths = clean.map(lineLength);
  const distance = lengths.reduce((a, b) => a + b, 0);
  const step = Math.max(12, distance / 500);
  let offset = 0;
  const along = clean.flatMap((part, i) => {
    const out = resample(part, step).map((s) => ({ ...s, d: s.d + offset, part: i }));
    offset += lengths[i]!;
    return out;
  });
  const terrain = await terrainAt(along.map((s) => [s.lng, s.lat]));
  return lineAnalysis(
    along.map((s, i) => Object.assign(s, terrain[i])),
    distance,
    activity,
  );
}

/** The stats of a line `distance` metres long from its samples; null when the terrain model gave no elevation
 *  anywhere on it, so no lowest point or climb is made up. */
export function lineAnalysis(samples: ProfileSample[], distance: number, activity: Discipline): Analysis | null {
  const valid = samples.filter((s) => Number.isFinite(s.e));
  if (!valid.length) return null;
  // Per part, so a gap between pieces does not count as climbing.
  const parts = new Set(valid.map((s) => s.part));
  const climbs = [...parts].map((p) => climbStats(valid.filter((s) => s.part === p).map((s) => s.e)));
  const gain = climbs.reduce((a, c) => a + c.gain, 0);
  const loss = climbs.reduce((a, c) => a + c.loss, 0);
  return {
    samples: valid,
    stats: {
      ...lineGrades(valid),
      distance,
      gain,
      loss,
      min: Math.min(...climbs.map((c) => c.min)),
      max: Math.max(...climbs.map((c) => c.max)),
      steepest: Math.max(0, ...samples.map((s) => s.slope).filter(Number.isFinite)),
      hours: estimateHours(distance, gain, loss, activity),
    },
  };
}

/** What one leg of a line adds up to: metres along, up and down, and hours. */
export interface LegFigures {
  distance: number;
  gain: number;
  loss: number;
  hours: number;
}

/** Each leg's figures, read off the samples of the whole line: `lengths` are the legs' lengths in metres, in
 *  the order they come. */
export function legFigures(
  samples: readonly ProfileSample[],
  lengths: readonly number[],
  activity: Discipline,
): LegFigures[] {
  let from = 0;
  return lengths.map((distance) => {
    const to = from + distance;
    const { gain, loss } = climbStats(samples.filter((s) => s.d >= from && s.d <= to).map((s) => s.e));
    from = to;
    return { distance, gain, loss, hours: estimateHours(distance, gain, loss, activity) };
  });
}

export function createProfile(map: MapLibreMap): Profile {
  const panel = $('#profile');
  const canvas = $<HTMLCanvasElement>('#profile-canvas');
  const readout = $('#profile-readout');
  const head = $('#profile-head');
  let samples: ProfileSample[] = [];
  /** The ascent done at each sample. */
  let climbed: number[] = [];
  let stats: ProfileStats | null = null;
  let token = 0;
  let hoverMarker: Marker | null = null;
  /** The point shown came from the pointer on the map, not on the graph. */
  let fromMap = false;

  function draw(hover = -1): void {
    const end = samples.at(-1);
    if (!end || samples.length < 2 || panel.hidden || !stats) return;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const total = end.d || 1;
    const span = Math.max(60, stats.max - stats.min);
    const lo = stats.min - span * 0.06;
    const hi = stats.max + span * 0.12;
    const X = (d: number): number => PAD.l + (d / total) * (W - PAD.l - PAD.r);
    const Y = (e: number): number => PAD.t + ((hi - e) / (hi - lo)) * (H - PAD.t - PAD.b);
    const base = H - PAD.b;
    const css = getComputedStyle(canvas);
    const color = (name: string): string => css.getPropertyValue(name);

    ctx.strokeStyle = color('--hairline');
    ctx.lineWidth = 1;
    for (const e of [stats.min, (stats.min + stats.max) / 2, stats.max]) {
      ctx.beginPath();
      ctx.moveTo(PAD.l, Y(e));
      ctx.lineTo(W - PAD.r, Y(e));
      ctx.stroke();
    }
    // Fill coloured by the terrain slope under the route: what ski tourers check for avalanche terrain.
    for (const [i, b] of samples.entries()) {
      const a = samples[i - 1];
      if (a?.part !== b.part) continue;
      const cls = slopeClass(Math.max(a.slope, b.slope));
      ctx.fillStyle = cls ? `rgba(${cls.rgb},0.78)` : color('--fill');
      ctx.beginPath();
      ctx.moveTo(X(a.d), Y(a.e));
      ctx.lineTo(X(b.d), Y(b.e));
      ctx.lineTo(X(b.d), base);
      ctx.lineTo(X(a.d), base);
      ctx.fill();
    }
    ctx.strokeStyle = color('--ink');
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    samples.forEach((s, i) =>
      s.part === samples[i - 1]?.part ? ctx.lineTo(X(s.d), Y(s.e)) : ctx.moveTo(X(s.d), Y(s.e)),
    );
    ctx.stroke();

    ctx.fillStyle = color('--ink-3');
    ctx.font = `12px ${color('--text')}`;
    ctx.textAlign = 'right';
    ctx.fillText(fmtM(stats.max), PAD.l - 6, Y(stats.max) + 4);
    ctx.fillText(fmtM(stats.min), PAD.l - 6, Y(stats.min) + 4);
    ctx.textAlign = 'left';
    ctx.fillText('0', PAD.l, H - 5);
    ctx.textAlign = 'right';
    ctx.fillText(fmtKm(total), W - PAD.r, H - 5);

    const s = samples[hover];
    if (s) {
      ctx.strokeStyle = color('--accent');
      ctx.beginPath();
      ctx.moveTo(X(s.d), PAD.t);
      ctx.lineTo(X(s.d), base);
      ctx.stroke();
      ctx.fillStyle = color('--accent');
      ctx.beginPath();
      ctx.arc(X(s.d), Y(s.e), 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // One point of the line, on the graph and on the map, with what it took to get there.
  function showPoint(i: number): void {
    const s = samples[i];
    if (!s || !stats) return;
    draw(i);
    const done = climbed[i] ?? 0;
    readout.textContent = `${fmtKm(s.d)} · ${fmtM(s.e)} · ↑ ${fmtM(done)} montés sur ${fmtM(stats.gain)} · ${formatSlope(s.slope)}`;
    if (!hoverMarker) {
      const el = document.createElement('div');
      el.className = 'hover-dot';
      hoverMarker = new maplibregl.Marker({ element: el, opacityWhenCovered: '1' });
    }
    hoverMarker.setLngLat([s.lng, s.lat]).addTo(map);
  }

  function clearPoint(): void {
    fromMap = false;
    hoverMarker?.remove();
    readout.textContent = '';
    draw();
  }

  function hoverAt(e: PointerEvent): void {
    const end = samples.at(-1);
    if (!end || samples.length < 2) return;
    const rect = canvas.getBoundingClientRect();
    const d = ((e.clientX - rect.left - PAD.l) / (rect.width - PAD.l - PAD.r)) * end.d;
    let i = 0;
    while (i < samples.length - 1 && samples[i + 1]!.d <= d) i++;
    fromMap = false;
    showPoint(i);
  }

  canvas.addEventListener('pointermove', hoverAt);
  canvas.addEventListener('pointerdown', hoverAt);
  canvas.addEventListener('pointerleave', clearPoint);

  // The pointer on the map near the line: where that is on the graph. Measured on screen, so it works the
  // same tilted and flat; a loop picks the pass nearest the pointer.
  const NEAR_PX = 24;
  let mapHoverAt = 0;
  map.on('mousemove', (e) => {
    if (panel.hidden || samples.length < 2 || map.isMoving() || performance.now() - mapHoverAt < 30) return;
    mapHoverAt = performance.now();
    let best = -1;
    let bestD = NEAR_PX * NEAR_PX;
    for (const [i, s] of samples.entries()) {
      const p = map.project([s.lng, s.lat]);
      const d = (p.x - e.point.x) ** 2 + (p.y - e.point.y) ** 2;
      if (d < bestD) [best, bestD] = [i, d];
    }
    if (best >= 0) {
      fromMap = true;
      showPoint(best);
    } else if (fromMap) clearPoint();
  });
  map.on('mouseout', () => fromMap && clearPoint());
  window.addEventListener('resize', () => draw());
  $('#profile-close').addEventListener('click', hide);

  function hide(): void {
    token++;
    panel.hidden = true;
    document.body.classList.remove('has-profile');
    samples = [];
    climbed = [];
    stats = null;
    fromMap = false;
    hoverMarker?.remove();
    readout.textContent = '';
  }

  return {
    async show(
      parts: readonly (readonly Coord[])[],
      { activity = 'hike', title = '' }: ProfileOptions = {},
    ): Promise<ProfileStats | null> {
      const t = ++token;
      const r = await analyse(parts, activity);
      if (t !== token) return null;
      if (!r) {
        hide();
        return null;
      }
      ({ samples, stats } = r);
      climbed = climbedSoFar(samples);
      const pct = (v: number): string => `${Math.round(v)} %`;
      // Each number with its name. `more`: left out on a phone, where the panel has one short row.
      const stat = (label: string, value: string, more = false): string =>
        `<span${more ? ' class="more"' : ''}><small>${label}</small>${value}</span>`;
      head.innerHTML =
        `<b>${escapeHtml(title)}</b>${stat('Distance', fmtKm(stats.distance))}${stat('D+', fmtM(stats.gain))}${stat('D−', fmtM(stats.loss))}${stat('Horaire', `≈ ${formatDuration(stats.hours)}`)}` +
        stat('Terrain le plus raide', formatSlope(stats.steepest), true) +
        stat('Montées', `${pct(stats.climbAvg)} en moyenne, ${pct(stats.climbMax)} max`, true) +
        stat('Descentes', `${pct(stats.descentMax)} max`, true);
      panel.hidden = false;
      document.body.classList.add('has-profile');
      draw();
      return stats;
    },
    hide,
    get stats(): ProfileStats | null {
      return stats;
    },
    get samples(): ProfileSample[] {
      return samples;
    },
  };
}
