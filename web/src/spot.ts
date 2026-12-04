// A place's own tools, on its page: its coordinates as one reads them, its sun on a chosen day behind the real
// terrain, the distance and bearing to a second point, and for a summit where to stand to see the sun or the full
// moon right behind it. Each says what it was worked out from: a reading aid, never a go.
import type { Feature } from 'geojson';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { createDemLoader, DEM_SIZE } from './dem.ts';
import { bearing, destination, formatDuration, haversine, mercX, mercY, rad } from './geo.ts';
import type { Grid, LngLat } from './geo.ts';
import { alignments, apparent, horizonAt, horizonFrom, lightStrip, sunOnSpot } from './horizon.ts';
import type { Alignment, Ground, Horizon, Span } from './horizon.ts';
import { moonPosition, sunSky } from './sky.ts';
import { formatCoords, parseBearing, parseCoordinates } from './coords.ts';
import type { CoordFormat } from './coords.ts';
import { declination, decimalYear } from './magnetic.ts';
import { terrainAt } from './terrain.ts';
import { findPlaces } from './sites/versant.ts';
import { closest, escapeHtml, fitPadding, fmtKm, fmtM, readStored, toast, writeStored } from './ui.ts';
import type { Spot } from './places.ts';

/** The tools as a place's page uses them. */
export interface SpotTools {
  /** The tools' sections for the page of `p`, as HTML, with what has been worked out so far. */
  html(p: Spot): string;
  /** A page opened: the skyline starts being read. */
  open(p: Spot): void;
  close(): void;
}

const loadDem = createDemLoader(24);
const FORMAT = 'versant.coords';
const FORMATS: [CoordFormat, string][] = [
  ['deg', 'Degrees'],
  ['dms', 'DMS'],
  ['utm', 'UTM'],
  ['swiss', 'Swiss'],
];
const SOURCE = 'spot-tools';
const DAY = 86400000;
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

const key = (p: Spot): string => `${p.source}/${p.id}/${p.lon},${p.lat}`;
const idle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const clock = (m: number): string =>
  `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;
const timeOf = (d: Date): string => clock(d.getHours() * 60 + d.getMinutes());
const minutes = (list: readonly Span[]): number => list.reduce((n, [a, b]) => n + b - a, 0);
const degrees = (v: number): string => `${String(Math.round(v) % 360).padStart(3, '0')}°`;
const compass = (b: number): string => COMPASS[Math.round(b / 45) % 8]!;

// The terrain around a point, finer close by: zoom 12 (13 m in the Alps) within 3 km, zoom 10 (53 m) to 25 km and
// zoom 7 (420 m) to 80 km, the far skyline a high summit sees.
// shortcut: up to 17 tiles of 512 px and nothing past 80 km; a worker could read them off the main thread, and a
// zoom-6 ring reach the farthest ranges, if a phone ever stalls or a summit's sunrise is found early.
async function groundAround([lng, lat]: LngLat): Promise<Ground> {
  const levels = await Promise.all(
    (
      [
        [12, 3000],
        [10, 25000],
        [7, 80000],
      ] as const
    ).map(async ([z, reach]) => {
      const tiles = new Map<string, Grid>();
      const dLat = reach / 111320;
      const dLng = dLat / Math.cos(rad(lat));
      const n = 2 ** z;
      const jobs: Promise<unknown>[] = [];
      for (let x = Math.floor(mercX(lng - dLng) * n); x <= Math.floor(mercX(lng + dLng) * n); x++)
        for (let y = Math.floor(mercY(lat + dLat) * n); y <= Math.floor(mercY(lat - dLat) * n); y++)
          jobs.push(
            loadDem(z, x, y).then(
              (g) => tiles.set(`${x}/${y}`, g),
              () => undefined,
            ),
          );
      await Promise.all(jobs);
      return { z, reach, tiles };
    }),
  );
  return (lng, lat, d) => {
    const level = levels.find((l) => d <= l.reach) ?? levels[levels.length - 1]!;
    const n = 2 ** level.z * DEM_SIZE;
    const x = mercX(lng) * n;
    const y = mercY(lat) * n;
    const tx = Math.floor(x / DEM_SIZE);
    const ty = Math.floor(y / DEM_SIZE);
    const g = level.tiles.get(`${tx}/${ty}`);
    if (!g) return NaN;
    // Between the four pixels around the point, kept within the tile.
    const px = Math.min(DEM_SIZE - 1.001, Math.max(0, x - tx * DEM_SIZE - 0.5));
    const py = Math.min(DEM_SIZE - 1.001, Math.max(0, y - ty * DEM_SIZE - 0.5));
    const i = Math.floor(px);
    const j = Math.floor(py);
    const fx = px - i;
    const fy = py - j;
    const at = (a: number, b: number): number => g[b * DEM_SIZE + a]!;
    return (
      (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy
    );
  };
}

export function createSpotTools(map: MapLibreMap, openAt: (at: LngLat) => void): SpotTools {
  let place: Spot | null = null;
  const grounds = new Map<string, Promise<Ground>>();
  // The sun
  let day = new Date();
  let sky: { horizon: Horizon } | 'failed' | null = null;
  let sunHtml: [key: string, html: string] = ['', ''];
  // Coordinates
  let format = readStored<CoordFormat>(FORMAT, 'deg');
  // Distance and bearing
  let fromMe: LngLat | null = null;
  let target: { at: LngLat; placed: boolean } | null = null;
  let toText = '';
  let out = '';
  let measureOpen = false;
  let picking = false;
  // The sun or the moon behind a summit
  let behind: { key: string; list: Alignment[] | null } | null = null;
  let behindOpen = false;
  let picked = -1;

  function groundFor(p: Spot): Promise<Ground> {
    const k = key(p);
    let g = grounds.get(k);
    if (!g) {
      g = groundAround([p.lon, p.lat]);
      g.catch(() => grounds.delete(k));
      grounds.set(k, g);
      if (grounds.size > 4) grounds.delete(grounds.keys().next().value!);
    }
    return g;
  }

  const replace = (id: string, html: string): void => {
    const el = document.getElementById(id);
    if (el) el.outerHTML = html;
  };

  // ---- On the map ----

  function draw(features: Feature[]): void {
    const data = { type: 'FeatureCollection' as const, features };
    const source = map.getSource<GeoJSONSource>(SOURCE);
    if (source) return void source.setData(data);
    if (!features.length) return;
    map.addSource(SOURCE, { type: 'geojson', data });
    const warm = '#ffc145';
    map.addLayer({
      id: `${SOURCE}-line`,
      type: 'line',
      source: SOURCE,
      filter: ['all', ['==', ['geometry-type'], 'LineString'], ['!=', ['get', 'kind'], 'sight']],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': warm, 'line-width': 3.5 },
    });
    map.addLayer({
      id: `${SOURCE}-sight`,
      type: 'line',
      source: SOURCE,
      filter: ['==', ['get', 'kind'], 'sight'],
      paint: { 'line-color': warm, 'line-width': 1.5, 'line-dasharray': [2, 2] },
    });
    map.addLayer({
      id: `${SOURCE}-dot`,
      type: 'circle',
      source: SOURCE,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 4.5,
        'circle-color': warm,
        'circle-stroke-color': '#1a1206',
        'circle-stroke-width': 1.5,
      },
    });
    map.addLayer({
      id: `${SOURCE}-label`,
      type: 'symbol',
      source: SOURCE,
      filter: ['has', 'label'],
      layout: {
        'text-field': ['get', 'label'],
        'text-font': ['Noto Sans Bold'],
        'text-size': 12.5,
        'text-anchor': 'left',
        'text-offset': [0.8, 0],
      },
      paint: { 'text-color': '#fff', 'text-halo-color': 'rgba(12,18,28,0.85)', 'text-halo-width': 1.4 },
    });
  }

  const line = (coordinates: LngLat[], kind = 'line'): Feature => ({
    type: 'Feature',
    geometry: { type: 'LineString', coordinates },
    properties: { kind },
  });
  const dot = (at: LngLat, label?: string): Feature => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: at },
    properties: label ? { label } : {},
  });

  // Full screen is for reading a page: what is drawn or picked on the map needs the map in sight.
  const mapInSight = (): void => {
    if (document.body.classList.contains('side-full')) document.querySelector<HTMLElement>('[data-full]')?.click();
  };

  function frame(points: LngLat[]): void {
    const [first] = points;
    if (!first) return;
    mapInSight();
    const box = points.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(first, first));
    map.fitBounds(box, {
      padding: fitPadding(),
      maxZoom: 14,
      bearing: map.getBearing(),
      pitch: map.getPitch(),
      essential: true,
    });
  }

  // ---- Coordinates ----

  function coordsSection(p: Spot): string {
    const text = formatCoords(p.lat, p.lon, format);
    const about: Record<CoordFormat, string> = {
      deg: 'WGS84',
      dms: 'WGS84',
      utm: 'WGS84',
      swiss: 'LV95, swisstopo’s formulas, to about a metre',
    };
    return `<section id="spot-coords" class="spot-coords">
      <h3>Coordinates <small>${about[format]}</small></h3>
      <div class="seg small" role="group" aria-label="How coordinates are written">${FORMATS.map(
        ([f, label]) =>
          `<button type="button" data-coord-format="${f}" aria-pressed="${f === format}">${label}</button>`,
      ).join('')}</div>
      ${
        text
          ? `<p class="spot-coord"><code>${escapeHtml(text)}</code><button type="button" class="pill" data-spot-copy>Copy</button></p>`
          : '<p class="hint">The Swiss grid covers Switzerland and its borders only.</p>'
      }
    </section>`;
  }

  // ---- The sun ----

  // The skyline from the east to the west through the south, and the sun's path across it that day: solid where it
  // shines on the spot, dashed where the terrain hides it.
  function skyline(h: Horizon, p: Spot, lit: readonly Span[]): string {
    const [a0, a1, w, hgt] = [45, 315, 360, 128];
    const path: { m: number; az: number; alt: number; on: boolean }[] = [];
    for (let m = 0; m <= 1440; m += 10) {
      const s = sunSky(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m), p.lat, p.lon);
      const alt = apparent(s.altitude);
      if (alt > -4) path.push({ m, az: s.azimuth, alt, on: lit.some(([f, t]) => m >= f && m < t) });
    }
    const shown = h.angles.filter((_, i) => i * h.step >= a0 && i * h.step <= a1);
    const top = Math.min(90, Math.max(20, ...shown, ...path.map((s) => s.alt)) + 4);
    const bottom = -4;
    const X = (az: number): number => ((az - a0) / (a1 - a0)) * w;
    const Y = (a: number): number => 6 + ((top - a) / (top - bottom)) * (hgt - 22);
    const ground: string[] = [];
    for (let az = a0; az <= a1; az += 2) ground.push(`${X(az).toFixed(1)},${Y(horizonAt(h, az)).toFixed(1)}`);
    const pts = (list: typeof path): string =>
      list.map((s) => `${X(s.az).toFixed(1)},${Y(s.alt).toFixed(1)}`).join(' ');
    const litParts = path
      .map((s, i) => (s.on && path[i + 1]?.on ? `<polyline class="sun-lit" points="${pts([s, path[i + 1]!])}"/>` : ''))
      .join('');
    const hours = path
      .filter((s) => s.m % 60 === 0 && s.alt > 0)
      .map(
        (s) =>
          `<circle cx="${X(s.az).toFixed(1)}" cy="${Y(s.alt).toFixed(1)}" r="2.2" class="${s.on ? 'sun-on' : 'sun-off'}"/><text x="${X(s.az).toFixed(1)}" y="${(Y(s.alt) - 5).toFixed(1)}">${s.m / 60}</text>`,
      )
      .join('');
    const marks = (
      [
        [90, 'E'],
        [135, 'SE'],
        [180, 'S'],
        [225, 'SW'],
        [270, 'W'],
      ] as const
    )
      .map(([az, n]) => `<text class="compass" x="${X(az)}" y="${hgt - 4}">${n}</text>`)
      .join('');
    return `<svg class="skyline" viewBox="0 0 ${w} ${hgt}" role="img" aria-label="The skyline around it from east to west, and the sun’s path that day, its hours marked">
      <line class="level" x1="0" x2="${w}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}"/>
      <polygon class="ground" points="0,${hgt - 16} ${ground.join(' ')} ${w},${hgt - 16}"/>
      <polyline class="sun-path" points="${pts(path)}"/>${litParts}${hours}${marks}</svg>`;
  }

  // Night, the blue hour, the golden hour and day, with the hours the sun is on the spot beneath.
  function strip(p: Spot, lit: readonly Span[]): string {
    const NAMES = { night: 'Night', blue: 'Blue hour', golden: 'Golden hour', day: 'Day' } as const;
    const bands = lightStrip(day, p.lat, p.lon)
      .map(
        (s) =>
          `<rect class="l-${s.light}" x="${s.from / 4}" y="0" width="${(s.to - s.from) / 4}" height="12"><title>${NAMES[s.light]} ${clock(s.from)}–${clock(s.to)}</title></rect>`,
      )
      .join('');
    const on = lit
      .map(([a, b]) => `<rect class="sunlit" x="${a / 4}" y="14" width="${(b - a) / 4}" height="5"/>`)
      .join('');
    const ticks = [0, 6, 12, 18, 24].map((h) => `<text x="${h * 15}" y="30">${h}</text>`).join('');
    return `<svg class="light-strip" viewBox="-6 0 372 32" role="img" aria-label="The light through the day, and when the sun is on this spot">${bands}${on}${ticks}</svg>
      <p class="light-key"><i class="l-night"></i>Night <i class="l-blue"></i>Blue hour <i class="l-golden"></i>Golden hour <i class="l-day"></i>Day <i class="sunlit"></i>Sun here</p>`;
  }

  function sunBody(p: Spot): string {
    if (sky === 'failed') return '<p class="hint">The terrain around it could not be loaded.</p>';
    if (!sky) return '<p class="hint">Reading the skyline around it…</p>';
    const k = `${key(p)}|${day.toDateString()}`;
    if (sunHtml[0] === k) return sunHtml[1];
    const { lit, flat } = sunOnSpot(sky.horizon, day, p.lat, p.lon);
    const when = day.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    const [have, could] = [minutes(lit), minutes(flat)];
    const said = !could
      ? `<b>The sun stays below the horizon on ${when}.</b>`
      : !have
        ? `<b>No direct sun here on ${when}</b>: the terrain hides it all day, where a flat horizon would give ${formatDuration(could / 60)}.`
        : `<b>Sun here on ${when}: ${lit.map(([a, b]) => `${clock(a)}–${clock(b)}`).join(', ')}</b>, ${formatDuration(have / 60)} in all, ${
            Math.abs(could - have) < 1
              ? 'as long as over a flat horizon'
              : have < could
                ? `${formatDuration((could - have) / 60)} less than a flat horizon`
                : `${formatDuration((have - could) / 60)} more than a flat horizon: from up here one sees past it`
          }.`;
    const html = `<p class="spot-line">${said}</p>${skyline(sky.horizon, p, lit)}${strip(p, lit)}`;
    sunHtml = [k, html];
    return html;
  }

  function sunSection(p: Spot): string {
    return `<section id="spot-sun" class="spot-sun">
      <h3>Sun here <small>behind the real terrain</small></h3>
      ${sunBody(p)}
      <label class="spot-day">Day <input type="date" data-spot-day value="${day.toLocaleDateString('sv')}"></label>
      <p class="credit">The skyline is read off Mapterhorn’s terrain every 2° out to 80 km, the Earth’s curve and the air’s bending counted; the sun counts from its top edge, as a sunrise does. Trees and buildings are not in it. Times on this device’s clock.</p>
    </section>`;
  }

  // ---- Distance and bearing ----

  const origin = (p: Spot): LngLat => fromMe ?? [p.lon, p.lat];
  const declinationAt = ([lng, lat]: LngLat): number => declination(lat, lng, decimalYear(new Date()));

  function measureSection(p: Spot): string {
    return `<details class="fold spot-measure" id="spot-measure"${measureOpen ? ' open' : ''}>
      <summary>Distance and bearing <small>to a second point</small></summary>
      <div class="seg small" role="group" aria-label="Measured from">
        <button type="button" data-measure-from="place" aria-pressed="${!fromMe}">From ${escapeHtml(p.kind === 'coordinates' ? 'this point' : p.name)}</button>
        <button type="button" data-measure-from="me" aria-pressed="${!!fromMe}">From where I am</button>
      </div>
      <label class="sr-only" for="spot-to">To</label>
      <input id="spot-to" class="spot-to" type="search" data-measure-to value="${escapeHtml(toText)}" placeholder="To: a place, coordinates, or 127°, 850 m" autocomplete="off" spellcheck="false" enterkeyhint="go">
      <button type="button" class="pill" data-measure-pick>Pick it on the map</button>
      <div id="spot-measure-out" aria-live="polite">${out}</div>
    </details>`;
  }

  async function measure(): Promise<void> {
    const p = place;
    if (!p || !target) return;
    const a = origin(p);
    const b = target.at;
    const [ta, tb] = await terrainAt([a, b]);
    if (place !== p || !ta || !tb) return;
    const dec = declinationAt(a);
    const onCompass = (v: number): number => (v - dec + 360) % 360;
    const out1 = bearing(a, b);
    const back = bearing(b, a);
    const dh = tb.e - ta.e;
    const rows: [string, string][] = [
      ['Distance', `${fmtKm(haversine(a, b))} as the crow flies`],
      [
        'Height',
        Number.isFinite(dh)
          ? `${dh >= 0 ? '+' : '−'}${fmtM(Math.abs(dh))}, from ${fmtM(ta.e)} to ${fmtM(tb.e)}`
          : 'Not known here',
      ],
      ['Bearing', `${degrees(out1)} true · ${degrees(onCompass(out1))} on a compass`],
      ['Way back', `${degrees(back)} true · ${degrees(onCompass(back))} on a compass`],
    ];
    const coords = formatCoords(b[1], b[0], format) ?? formatCoords(b[1], b[0], 'deg');
    if (target.placed)
      rows.push([
        'The point',
        `${escapeHtml(coords)} <button type="button" class="link" data-measure-open>Open its page</button>`,
      ]);
    out = `<dl class="stay-rows">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
      <p class="credit">Compass bearings take today’s declination here, ${Math.abs(dec).toFixed(1)}° ${dec >= 0 ? 'east' : 'west'}, from the World Magnetic Model 2025; heights from Mapterhorn’s terrain.</p>`;
    replace('spot-measure-out', `<div id="spot-measure-out" aria-live="polite">${out}</div>`);
    draw([line([a, b]), dot(b)]);
    frame([a, b]);
  }

  async function measureTo(text: string): Promise<void> {
    const p = place;
    if (!p) return;
    toText = text;
    const from = origin(p);
    const typed = parseBearing(text);
    if (typed) {
      const t = typed.magnetic ? (typed.bearing + declinationAt(from)) % 360 : typed.bearing;
      target = { at: destination(from, t, typed.metres), placed: true };
      return measure();
    }
    const c = parseCoordinates(text);
    if (c) {
      target = { at: [c.lon, c.lat], placed: true };
      return measure();
    }
    out = '<p class="hint">Looking for it…</p>';
    replace('spot-measure-out', `<div id="spot-measure-out" aria-live="polite">${out}</div>`);
    const [hit] = await findPlaces({
      q: text,
      lon: from[0].toFixed(4),
      lat: from[1].toFixed(4),
      bias: 12,
      limit: 1,
    }).catch(() => []);
    if (place !== p) return;
    if (!hit) {
      out =
        '<p class="hint">Nothing by that name in the mountain index. Try coordinates, or a bearing and a distance.</p>';
      return replace('spot-measure-out', `<div id="spot-measure-out" aria-live="polite">${out}</div>`);
    }
    target = { at: [hit.lon, hit.lat], placed: false };
    return measure();
  }

  // ---- The sun or the full moon behind a summit ----

  function behindSection(): string {
    const list = behind?.list;
    const rows = list?.map((a, i) => {
      const first = a.sightings[0]!;
      const last = a.sightings[a.sightings.length - 1]!;
      const mid = a.sightings[Math.floor(a.sightings.length / 2)]!;
      const ds = a.sightings.map((s) => s.d);
      const lit = a.body === 'moon' ? Math.round(moonPosition(mid.at, mid.stand[1], mid.stand[0]).lit * 100) : 0;
      const title =
        a.body === 'sun'
          ? `Sun ${a.rising ? 'rising' : 'setting'} behind it`
          : `Moon ${a.rising ? 'rising' : 'setting'} behind it, ${lit} % full`;
      const date = first.at.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
      const top: LngLat = place ? [place.lon, place.lat] : mid.stand;
      return `<button type="button" class="spot-behind-row" data-behind="${i}" aria-pressed="${i === picked}">
        <b>${escapeHtml(title)}</b>
        <small>${escapeHtml(`${date}, ${timeOf(first.at)}–${timeOf(last.at)} · stand ${fmtKm(Math.min(...ds))} to ${fmtKm(Math.max(...ds))} ${compass(bearing(top, mid.stand))} of it`)}</small>
      </button>`;
    });
    const body = !behind
      ? ''
      : !list
        ? '<p class="hint">Working out the next two months…</p>'
        : rows?.length
          ? `<div class="spot-behind-list">${rows.join('')}</div><p class="hint">Tap one: the line shows where to stand, each spot with its time.</p>`
          : '<p class="hint">No such moment in the next two months: the ground around is too high, or too flat, to see it from.</p>';
    return `<details class="fold spot-behind" id="spot-behind"${behindOpen ? ' open' : ''}>
      <summary>Sun or full moon behind it <small>where to stand</small></summary>
      ${body}
      <p class="credit">Worked out from Mapterhorn’s terrain within 25 km of the top, the Earth’s curve and the air’s bending counted, the sun and moon placed to a few hundredths of a degree (Meeus). Looked for over the next 3 days for the sun and 2 months for the moon, when they stand 1° to 15° up and the moon is at least 95 % lit, from ground 1 to 25 km away: the middle of the disc right behind the top. Clouds, trees and buildings are not in it.</p>
    </details>`;
  }

  async function findBehind(p: Spot): Promise<void> {
    const k = key(p);
    behind = { key: k, list: null };
    replace('spot-behind', behindSection());
    const ground = await groundFor(p).catch(() => null);
    if (behind.key !== k || place !== p) return;
    if (!ground) {
      behind = null;
      toast('The terrain around it could not be loaded.');
      return replace('spot-behind', behindSection());
    }
    const top: LngLat = [p.lon, p.lat];
    const topE = Math.max(ground(p.lon, p.lat, 0), p.elevation ?? -Infinity);
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
    const list = alignments(ground, top, topE, 'sun', new Date(start), 3);
    // A few days at a time, so the page keeps answering meanwhile.
    for (let d = 0; d < 60; d += 5) {
      await idle();
      if (behind.key !== k) return;
      list.push(...alignments(ground, top, topE, 'moon', new Date(start + d * DAY), 5));
    }
    const now = Date.now();
    behind.list = list
      .filter((a) => a.sightings[a.sightings.length - 1]!.at.getTime() > now)
      .sort((a, b) => a.sightings[0]!.at.getTime() - b.sightings[0]!.at.getTime());
    replace('spot-behind', behindSection());
  }

  function showBehind(i: number): void {
    const a = behind?.list?.[i];
    if (!a || !place) return;
    picked = i;
    const top: LngLat = [place.lon, place.lat];
    const stands = a.sightings.map((s) => s.stand);
    const mid = a.sightings[Math.floor(a.sightings.length / 2)]!;
    const labelled = a.sightings.filter(
      (s, j) =>
        j === 0 || j === a.sightings.length - 1 || (s.at.getMinutes() % 20 < 4 && j > 1 && j < a.sightings.length - 2),
    );
    draw([line(stands), line([mid.stand, top], 'sight'), ...labelled.map((s) => dot(s.stand, timeOf(s.at)))]);
    frame([...stands, top]);
    replace('spot-behind', behindSection());
  }

  // ---- Events ----

  // Picking the second point: this click is the tools', before a line or a summit under it takes it.
  map.on('click', (e) => {
    if (!picking || !place) return;
    picking = false;
    e.preventDefault();
    toText = '';
    target = { at: [e.lngLat.lng, e.lngLat.lat], placed: true };
    void measure();
  });

  document.addEventListener('click', (e) => {
    const p = place;
    if (!p) return;
    const f = closest(e, '#place [data-coord-format]')?.dataset.coordFormat as CoordFormat | undefined;
    if (f) {
      format = f;
      writeStored(FORMAT, f);
      replace('spot-coords', coordsSection(p));
      document.querySelector<HTMLElement>(`#place [data-coord-format="${f}"]`)?.focus();
      if (target) void measure();
      return;
    }
    if (closest(e, '#place [data-spot-copy]')) {
      const text = formatCoords(p.lat, p.lon, format) ?? '';
      if (navigator.clipboard)
        navigator.clipboard.writeText(text).then(
          () => toast(`Copied ${text}`),
          () => toast(text),
        );
      else toast(text);
      return;
    }
    const from = closest(e, '#place [data-measure-from]')?.dataset.measureFrom;
    if (from === 'place') {
      fromMe = null;
      replace('spot-measure', measureSection(p));
      return void measure();
    }
    if (from === 'me')
      return navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          if (place !== p) return;
          fromMe = [coords.longitude, coords.latitude];
          replace('spot-measure', measureSection(p));
          void measure();
        },
        () => toast('Your position is not available.'),
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
      );
    if (closest(e, '#place [data-measure-pick]')) {
      picking = true;
      mapInSight();
      return toast('Tap the map where the second point is.');
    }
    if (closest(e, '#place [data-measure-open]') && target) return openAt(target.at);
    const row = closest(e, '#place [data-behind]')?.dataset.behind;
    if (row) showBehind(Number(row));
  });

  document.addEventListener('keydown', (e) => {
    const input = (e.target as Element).closest<HTMLInputElement>('#place [data-measure-to]');
    if (input && e.key === 'Enter' && input.value.trim()) void measureTo(input.value.trim());
  });

  document.addEventListener('change', (e) => {
    const input = (e.target as Element).closest<HTMLInputElement>('#place [data-spot-day]');
    if (!input || !place) return;
    // At noon: the date alone is midnight UTC, the evening before west of Greenwich.
    day = input.value ? new Date(`${input.value}T12:00`) : new Date();
    replace('spot-sun', sunSection(place));
    document.querySelector<HTMLInputElement>('#place [data-spot-day]')?.focus();
  });

  // toggle does not bubble: caught on the way down.
  document.addEventListener(
    'toggle',
    (e) => {
      const d = e.target;
      if (!(d instanceof HTMLDetailsElement) || !place) return;
      if (d.id === 'spot-measure') measureOpen = d.open;
      if (d.id !== 'spot-behind') return;
      behindOpen = d.open;
      if (d.open && !behind) void findBehind(place);
    },
    true,
  );

  return {
    html: (p) => `${coordsSection(p)}${sunSection(p)}${measureSection(p)}${p.kind === 'summit' ? behindSection() : ''}`,
    open(p) {
      if (place && key(place) === key(p)) return;
      place = p;
      [day, sky, target, fromMe, toText, out, behind, picked] = [new Date(), null, null, null, '', '', null, -1];
      measureOpen = behindOpen = picking = false;
      draw([]);
      void (async () => {
        await idle(); // the page first
        const ground = await groundFor(p).catch(() => null);
        if (place !== p) return;
        const below = ground?.(p.lon, p.lat, 0) ?? NaN;
        if (!ground || !Number.isFinite(below)) sky = 'failed';
        else {
          await idle();
          if (place !== p) return;
          // A summit's top is often a little higher than the terrain model has it.
          const eye = (p.kind === 'summit' && p.elevation ? Math.max(below, p.elevation) : below) + 2;
          sky = { horizon: horizonFrom(ground, [p.lon, p.lat], eye) };
        }
        replace('spot-sun', sunSection(p));
      })();
    },
    close() {
      place = null;
      picking = false;
      draw([]);
    },
  };
}
