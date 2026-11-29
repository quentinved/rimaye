// Fly: the wind over the mountain, read the way a pilot needs it. The forecast wind on the map, its strength as
// colour and its flow as streaks steered by the valleys (windmap.ts), a time bar (yesterday to three days
// ahead), live wind stations (balises), the official take-offs, and for any
// take-off or any point tapped on a slope a launch card: the wind that spot needs and, for the chosen hour,
// everything that decides a take-off (direction, strength, gusts, lee side, slope, sun, cloud, rain).
// shortcut: winds.mobi, data.gouv.fr and Open-Meteo are called straight from the browser, free for a
// non-commercial app with no ads; cache them behind the Versant server before real traffic or any monetisation.
import { $, closest, escapeHtml, fmtM, fmtKm, renderText, toast, ICON } from './ui.ts';
import { ASPECTS, haversine, formatSlope, mercX, mercY, sunPosition } from './geo.ts';
import { terrainAt } from './terrain.ts';
import type { TerrainPoint } from './terrain.ts';
import { drawImages, setVisible, viewBbox } from './map.ts';
import { MODELS, openMeteoForecast } from './sites/open-meteo.ts';
import type { Forecast, Model, Series } from './sites/open-meteo.ts';
import { stationsIn, stationsNear, stationById, stationHistory } from './sites/winds-mobi.ts';
import type { WindsReading, WindsStation } from './sites/winds-mobi.ts';
import { flyingSites } from './sites/ffvl.ts';
import type { FfvlSite } from './sites/ffvl.ts';
import { SPEED_COLORS, speedColor } from './flow.ts';
import type { ModelHour } from './flow.ts';
import { createWindMap } from './windmap.ts';
import type { Paint } from './windmap.ts';
import {
  LIMITS,
  compass,
  sectorOf,
  sectorMask,
  sectorLabel,
  maskBearing,
  speedClass,
  gustOf,
  windVerdict,
  launchVerdict,
  STATION_REACH,
  nearestStation,
  daySummary,
  launchCheck,
  launchable,
  slopeLaunch,
  levelAbove,
  hourKey,
  keyDate,
  wallClock,
  siteKind,
} from './wind.ts';
import type {
  AirLevel,
  Check,
  DaySummary,
  Hour,
  Launch,
  LaunchVerdict,
  Level,
  Located,
  Nearest,
  SiteKind,
  Verdict,
  Wind,
} from './wind.ts';
import type {
  GeoJSONSource,
  LngLat,
  Map as MapLibreMap,
  MapGeoJSONFeature,
  MapMouseEvent,
  PointLike,
  Popup,
} from 'maplibre-gl';
import type { Feature, Point } from 'geojson';
import type { Navigate } from './types.ts';

const RANGE = { past_days: 1, forecast_days: 3 } as const; // the same hours for the field and for a launch card
// What the field on the map can show.
interface FieldLevel {
  label: string;
  what: string;
  hpa?: number;
  alt?: number;
}
const FIELD_LEVELS: readonly [FieldLevel, ...FieldLevel[]] = [
  { label: 'Ground', what: 'at ground level' },
  { label: '2 000 m', what: 'at 2 000 m', hpa: 800, alt: 2000 },
  { label: '3 000 m', what: 'at 3 000 m', hpa: 700, alt: 3000 },
  { label: '4 000 m', what: 'at 4 000 m', hpa: 600, alt: 4000 },
];
const DAY = [8, 19] as const; // the hours worth reading for a flight

const COLOR: Record<Level | 'info', string> = {
  good: '#22c55e',
  ok: '#f59e0b',
  bad: '#ef4444',
  unknown: '#85858f',
  info: '#7c8ba1',
};
const CLASS_COLOR = ['#8a97ad', '#22c55e', '#ff8a1f', '#ef4444'] as const;
const SCALE_TOP = 70; // km/h at the right end of the colour scale
const STATUS: Record<string, string> = {
  actif_autorisation_systematique_requise: 'Authorisation required before every flight.',
  interdit: 'Flying is prohibited here.',
  interdit_sauf_autorisation: 'Prohibited unless you hold an authorisation.',
  non_praticable_temporaire: 'Temporarily out of use.',
};
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

// ---- What the app makes of what the three services send (their own shapes: sites/winds-mobi.ts, ffvl.ts, open-meteo.ts) ----

/** A wind station (balise) and its last reading; `t` is when, in Unix seconds (0: never). */
interface Station extends Reading, Located {
  id: string;
  name: string;
  provider: string;
}
interface Reading extends Wind {
  t: number;
  temp: number;
}
/** Somewhere to take off from: an official site, or a point tapped on the mountain. */
interface Place extends Located {
  kind: SiteKind | 'spot';
  name: string;
  ok: number;
  nok: number;
  facing: number | null;
  slope: number | null;
  id?: number;
  city?: string;
  closed?: boolean;
  icon?: string;
  raw?: FfvlSite;
}
interface Site extends Place {
  kind: SiteKind;
  id: number;
  city: string;
  closed: boolean;
  icon: string;
  raw: FfvlSite;
}
/** What a launch card has gathered so far; each part arrives on its own. */
interface CardData {
  hours?: Map<string, Hour>;
  meteoError?: string;
  stations?: Station[];
  best?: Nearest<Station> | null;
  history?: Reading[];
}
interface FieldNode {
  lon: number;
  lat: number;
  h: Series;
}
/** The forecast on a lattice of nx × ny nodes over `box` (west, south, east, north), at one pressure level. */
interface Field {
  box: [w: number, s: number, e: number, n: number];
  nx: number;
  ny: number;
  hpa: number | undefined;
  model: string;
  /** The model gave no wind at this level, at any node or hour. */
  blank: boolean;
  zoom: number;
  at: number;
  pts: FieldNode[];
}
interface Judged {
  verdict: Verdict;
  wind: Wind | null;
  from: string;
}
interface FlyOptions {
  navigate: Navigate;
  isActive: () => boolean;
  onToggle?: (on: boolean) => void;
}
export interface Fly {
  readonly on: boolean;
  toggle(): void;
  setActive(active: boolean): void;
  back(): void;
  start(): void;
}

const KIND: Record<Place['kind'], string> = {
  takeoff: 'Take-off',
  landing: 'Landing',
  school: 'Training slope',
  spot: 'Launch here',
};

const num = (v: unknown): number => (typeof v === 'number' ? v : NaN);
const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const km = (a: { lon: number; lat: number }, b: { lon: number; lat: number }): number =>
  haversine([a.lon, a.lat], [b.lon, b.lat]) / 1000;
const fresh = (s: Station): boolean => s.t > 0 && Date.now() / 1000 - s.t < 2 * 3600;
const kmh = (v: number): number => Math.round(v);
const point = (
  p: { lon: number; lat: number },
  properties: Record<string, string | number>,
  id?: number,
): Feature<Point> => ({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties });
function ago(t: number): string {
  const min = Math.max(0, Math.round((Date.now() / 1000 - t) / 60));
  return min < 60
    ? `${min} min ago`
    : min < 48 * 60
      ? `${Math.round(min / 60)} h ago`
      : `${Math.round(min / 1440)} days ago`;
}
const windText = (w: Wind | null | undefined): string =>
  w && Number.isFinite(w.avg)
    ? `${Number.isFinite(w.dir) ? `${compass(w.dir)} ` : ''}${kmh(w.avg)} km/h${Number.isFinite(w.gust) ? `, gusts ${kmh(w.gust)}` : ''}`
    : 'no reading';
const dayWind = (s: DaySummary): string =>
  `${s.dir ? `${s.dir} ` : ''}${kmh(s.min)}–${kmh(s.max)} km/h, gusts to ${kmh(s.gust)}`;
const chip = (v: Verdict): string =>
  `<span class="verdict" style="--v:${COLOR[v.level]}">${escapeHtml(v.label)}</span>`;
const titleCase = (s: string): string => s.toLowerCase().replace(/(^|[\s\-'’(/])\p{L}/gu, (m) => m.toUpperCase());

// The hours a forecast covers, by name. Open-Meteo's lists are typed by what the caller asked for: `time` is text.
const timesOf = (h: Series): string[] => h.time?.filter((t): t is string => typeof t === 'string') ?? [];
function dayName(key: string, today: string, short = false): string {
  const days = Math.round((Date.parse(key.slice(0, 10)) - Date.parse(today.slice(0, 10))) / 86400000);
  return (
    ['Yesterday', 'Today', 'Tomorrow'][days + 1] ??
    new Date(`${key.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { weekday: short ? 'short' : 'long' })
  );
}

const toStation = (s: WindsStation): Station => ({
  id: s._id,
  name: (s.short || s.name || s._id).trim(),
  alt: s.alt ?? 0,
  lon: s.loc.coordinates[0],
  lat: s.loc.coordinates[1],
  provider: s['pv-name'] ?? '',
  t: s.last?._id ?? 0,
  dir: num(s.last?.['w-dir']),
  avg: num(s.last?.['w-avg']),
  gust: num(s.last?.['w-max']),
  temp: num(s.last?.temp),
});
const toReading = (r: WindsReading): Reading => ({
  t: r._id ?? 0,
  dir: num(r['w-dir']),
  avg: num(r['w-avg']),
  gust: num(r['w-max']),
  temp: num(r.temp),
});

function toSite(s: FfvlSite): Site | null {
  const kind = siteKind(s.flying_functions_text);
  if (!kind || typeof s.latitude !== 'number' || typeof s.longitude !== 'number') return null;
  const ok = sectorMask(s.wind_orientations_ok);
  const nok = sectorMask(s.wind_orientations_nok) & ~ok;
  const closed = s.status === 'interdit' || s.status === 'non_praticable_temporaire';
  return {
    id: s.suid,
    kind,
    name: titleCase(s.toponym ?? 'Site'),
    city: titleCase(s.city ?? ''),
    lon: s.longitude,
    lat: s.latitude,
    alt: s.altitude ?? 0,
    ok,
    nok,
    // The way the site faces, for the lee-side check: where its good sectors point on the whole.
    facing: maskBearing(ok),
    slope: null,
    closed,
    raw: s,
    icon: closed ? 'closed' : kind === 'landing' ? 'land' : `rose-${ok}-${nok}`,
  };
}

// ---- Drawings: the wind rose of a launch, a station's disc, the field's arrows ----

// Green where the wind suits the launch, orange where it must not come from; the arrow is the wind blowing in.
function rose(
  ok: number,
  nok: number,
  { size = 34, wind = NaN, labels = false }: { size?: number; wind?: number; labels?: boolean } = {},
): string {
  const at = (deg: number, r: number): [x: number, y: number] => [
    r * Math.sin((deg * Math.PI) / 180),
    -r * Math.cos((deg * Math.PI) / 180),
  ];
  const xy = (deg: number, r: number): string =>
    at(deg, r)
      .map((v) => v.toFixed(1))
      .join(' ');
  const wedges = ASPECTS.map((_, i) => {
    const fill = ok & (1 << i) ? COLOR.good : nok & (1 << i) ? CLASS_COLOR[2] : 'rgba(255,255,255,0.1)';
    return `<path d="M0 0L${xy(i * 45 - 22.5, 40)}A40 40 0 0 1 ${xy(i * 45 + 22.5, 40)}Z" fill="${fill}" stroke="rgba(16,18,24,0.9)" stroke-width="2"/>`;
  }).join('');
  const names = labels
    ? [0, 2, 4, 6]
        .map(
          (i) =>
            `<text x="${at(i * 45, 52)[0].toFixed(1)}" y="${(at(i * 45, 52)[1] + 4).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="#85858f">${ASPECTS[i]}</text>`,
        )
        .join('')
    : '';
  const arrow = Number.isFinite(wind)
    ? `<g transform="rotate(${wind})" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M0 -46V-8M-9 -20 0 -8 9 -20"/></g>`
    : '';
  const box = labels ? 62 : 44;
  return `<span class="rose" style="width:${size}px;height:${size}px"><svg viewBox="${-box} ${-box} ${box * 2} ${box * 2}" aria-hidden="true">${wedges}<circle r="5" fill="rgba(16,18,24,0.9)"/>${arrow}${names}</svg></span>`;
}

// Icons for the map layers, drawn the first time the style asks for one: `wind-<class>[-c]` (a station: the
// layer turns its pointer the way the wind goes), `flow` (a gold ring around the way the wind blows: a slope to
// launch from), `rose-<ok>-<nok>` (a take-off), `land`, `closed`.
function drawIcon(id: string): ImageData {
  const S = 72; // drawn at 2×
  const m = S / 2;
  const canvas = Object.assign(document.createElement('canvas'), { width: S, height: S });
  const g = canvas.getContext('2d');
  if (!g) return new ImageData(S, S);
  const [kind, a, b] = id.split('-');
  const outline = (fill: string): void => {
    g.fillStyle = fill;
    g.fill();
    g.lineWidth = 3;
    g.lineJoin = 'round';
    g.strokeStyle = '#fff';
    g.stroke();
  };
  const disc = (r: number, fill: string): void => {
    g.beginPath();
    g.arc(m, m, r, 0, Math.PI * 2);
    outline(fill);
  };
  if (kind === 'flow') {
    g.beginPath();
    g.arc(m, m, 32, 0, Math.PI * 2);
    g.fillStyle = 'rgba(255, 209, 102, 0.28)';
    g.fill();
    g.lineWidth = 5;
    g.strokeStyle = '#ffd166';
    g.stroke();
    const arrow: [x: number, y: number][] = [
      [m, 6],
      [m + 11, 26],
      [m + 3.5, 24],
      [m + 3.5, 64],
      [m - 3.5, 64],
      [m - 3.5, 24],
      [m - 11, 26],
    ];
    g.beginPath();
    arrow.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.strokeStyle = 'rgba(12,14,19,0.8)';
    g.stroke();
    g.fillStyle = '#fff';
    g.fill();
  } else if (kind === 'wind') {
    const fill = CLASS_COLOR[Number(a)] ?? '#5b6472'; // `wind-x`: a station that stopped reporting
    if (b !== 'c') {
      g.beginPath();
      g.moveTo(m - 12, m - 14);
      g.lineTo(m, 3);
      g.lineTo(m + 12, m - 14);
      g.closePath();
      outline(fill);
    }
    disc(19, fill);
  } else if (kind === 'rose') {
    const ok = Number(a);
    const nok = Number(b);
    disc(22, '#12141a');
    for (let i = 0; i < 8; i++) {
      if (!((ok | nok) & (1 << i))) continue;
      const from = ((i * 45 - 22.5 - 90) * Math.PI) / 180;
      g.beginPath();
      g.moveTo(m, m);
      g.arc(m, m, 20, from + 0.06, from + Math.PI / 4 - 0.06);
      g.closePath();
      g.fillStyle = ok & (1 << i) ? COLOR.good : CLASS_COLOR[2];
      g.fill();
    }
    g.beginPath();
    g.arc(m, m, 5, 0, Math.PI * 2);
    g.fillStyle = '#fff';
    g.fill();
  } else {
    disc(15, kind === 'closed' ? '#5b6472' : '#2f6fec');
    g.strokeStyle = '#fff';
    g.lineWidth = 4;
    g.lineCap = g.lineJoin = 'round';
    g.beginPath();
    if (kind === 'closed') {
      g.moveTo(m - 7, m + 7);
      g.lineTo(m + 7, m - 7);
    } else {
      g.moveTo(m - 7, m - 3);
      g.lineTo(m, m + 5);
      g.lineTo(m + 7, m - 3);
    }
    g.stroke();
  }
  return g.getImageData(0, 0, S, S);
}

// Wind speed and gusts over time, with the direction as a row of arrows (green when it suits the launch).
function chart(all: readonly Reading[], { ok = 0, nok = 0 }: { ok?: number; nok?: number } = {}): string {
  const rows = all.filter((r) => Number.isFinite(r.avg));
  const [first] = rows;
  const last = rows.at(-1);
  if (!first || !last || rows.length < 2) return '<p class="empty">No readings for this period.</p>';
  const W = 340,
    H = 140,
    L = 24,
    R = 6,
    T = 8,
    B = 40;
  const t0 = first.t;
  const span = last.t - t0;
  const top = Math.max(30, Math.ceil(Math.max(...rows.map(gustOf)) / 10) * 10);
  const x = (t: number): number => L + ((t - t0) / span) * (W - L - R);
  const y = (v: number): number => T + (1 - v / top) * (H - T - B);
  const line = (key: 'avg' | 'gust'): string =>
    rows
      .filter((r) => Number.isFinite(r[key]))
      .map((r, i) => `${i ? 'L' : 'M'}${x(r.t).toFixed(1)} ${y(r[key]).toFixed(1)}`)
      .join('');
  const grid: string[] = [];
  for (let v = 0; v <= top; v += top > 40 ? 20 : 10)
    grid.push(
      `<path d="M${L} ${y(v)}H${W - R}" stroke="rgba(255,255,255,0.08)"/><text x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${v}</text>`,
    );
  // Hours along the bottom; days once the period is long.
  const stepH = span <= 26 * 3600 ? 3 : span <= 50 * 3600 ? 6 : 24;
  const ticks: string[] = [];
  const d = new Date(t0 * 1000);
  d.setMinutes(60, 0, 0);
  for (; d.getTime() / 1000 <= t0 + span; d.setHours(d.getHours() + 1)) {
    if (d.getHours() % stepH) continue;
    const at = x(d.getTime() / 1000).toFixed(1);
    const label = d.getHours() === 0 ? d.toLocaleDateString(undefined, { weekday: 'short' }) : `${d.getHours()}h`;
    ticks.push(
      `<path d="M${at} ${T}V${H - B}" stroke="rgba(255,255,255,${d.getHours() === 0 ? 0.16 : 0.05})"/><text x="${at}" y="${H - 4}" text-anchor="middle">${label}</text>`,
    );
  }
  const arrows: string[] = [];
  for (let i = 0; i < 18; i++) {
    const r = rows[Math.round((i / 17) * (rows.length - 1))]!;
    if (!Number.isFinite(r.dir)) continue;
    const bit = 1 << sectorOf(r.dir);
    const color = !ok ? '#b4b4bd' : ok & bit ? COLOR.good : nok & bit ? CLASS_COLOR[2] : '#85858f';
    arrows.push(
      `<path transform="translate(${x(r.t).toFixed(1)} ${H - B + 13}) rotate(${r.dir + 180})" d="M0 6V-6M-3.5 -2 0 -6 3.5 -2" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
  }
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Wind speed and gusts over time">
    ${grid.join('')}${ticks.join('')}
    <path d="${line('gust')}" fill="none" stroke="rgba(255,255,255,0.42)" stroke-width="1.2" stroke-linejoin="round"/>
    <path d="${line('avg')}" fill="none" stroke="#ff6a3d" stroke-width="2" stroke-linejoin="round"/>
    ${arrows.join('')}
  </svg><p class="chart-key"><span><i style="background:#ff6a3d"></i>average</span><span><i style="background:rgba(255,255,255,0.42)"></i>gusts, km/h</span><span>arrows: where the wind blows</span></p>`;
}

export function createFly(map: MapLibreMap, { navigate, isActive, onToggle }: FlyOptions): Fly {
  const state: {
    on: boolean;
    auto: boolean;
    stations: Station[];
    sites: Map<number, Site> | null;
    token: number;
    seq: number;
    /** What the sheet shows, for the marker; `card` when it is a launch card. */
    open: { lon: number; lat: number } | null;
    card: { place: Place; data: CardData } | null;
    /** The hour everything shows: null until a forecast names the hours, then one of `times`. */
    time: string | null;
    times: string[] | null;
    offset: number;
    zone: string;
    follow: boolean;
    level: FieldLevel;
    model: Model;
    paint: Paint;
    grid: Field | null;
    fieldSeq: number;
    timer: ReturnType<typeof setInterval> | undefined;
    /** The ground under each arrow of the field, for the lattice named by `key` (`wanted`: the one being read). */
    terrain: { key: string; pts: TerrainPoint[] } | null;
    wanted: string;
  } = {
    on: false,
    auto: false,
    stations: [],
    sites: null,
    token: 0,
    seq: 0,
    open: null,
    card: null,
    time: null,
    times: null,
    offset: -new Date().getTimezoneOffset() * 60,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    follow: true,
    level: FIELD_LEVELS[0],
    model: MODELS[0],
    paint: 'wind',
    grid: null,
    fieldSeq: 0,
    timer: undefined,
    terrain: null,
    wanted: '',
  };
  let sitesLoading: Promise<void> | null = null;
  // What was last asked to open wins, whatever order the answers come back in.
  let asks = 0;
  const marker = new maplibregl.Marker({
    element: Object.assign(document.createElement('div'), { className: 'hover-dot' }),
  });
  const sheet = $('#fly-sheet');
  const article = $('article', sheet);
  const bar = $('#wind-bar');
  const windmap = createWindMap(map, {
    onDraw: () => {
      paintRings();
      paintBar();
    },
  });
  const source = (id: string): GeoJSONSource | undefined => map.getSource<GeoJSONSource>(id);
  const box = (factor: number, capKm: number): [number, number, number, number] => {
    const [w, s, e, n] = viewBbox(map, factor, capKm).split(',').map(Number);
    return [w!, s!, e!, n!]; // viewBbox writes "west,south,east,north"
  };

  // ---- Time: one hour drives the field, the take-offs and the launch card ----
  const nowKey = (): string => hourKey(Date.now(), state.offset);
  const wall = (key: string): string => wallClock(key, state.offset, state.zone);
  const isNow = (): boolean => !state.time || state.time === nowKey();
  const timeIndex = (): number => (state.times && state.time ? state.times.indexOf(state.time) : -1);
  const timeLabel = (): string =>
    state.time ? `${dayName(wall(state.time), wall(nowKey()))} · ${wall(state.time).slice(11, 16)}` : '';

  function adoptTimes(times: string[], offset: number, zone: string): void {
    if (state.times?.[0] === times[0]) return;
    state.times = times;
    state.offset = offset;
    state.zone = zone;
    const today = nowKey();
    slider.max = String(times.length - 1);
    $('#wind-days').innerHTML = times
      .map((t, i) =>
        wall(t).endsWith('T00:00')
          ? `<i style="left:${(i / (times.length - 1)) * 100}%"></i><span style="left:${((i + 12) / (times.length - 1)) * 100}%">${dayName(wall(t), wall(today), true)}</span>`
          : '',
      )
      .join('');
    if (!state.time || !times.includes(state.time)) setTime(times.includes(today) ? today : times[0]);
  }

  let laterTimer: ReturnType<typeof setTimeout> | undefined;
  const later = (): void => {
    clearTimeout(laterTimer);
    laterTimer = setTimeout(() => {
      paintSites();
      renderHome();
    }, 120);
  };

  function setTime(key: string | undefined): void {
    if (!key || !state.times?.includes(key)) return;
    state.time = key;
    state.follow = key === nowKey();
    paintBar();
    paintField();
    paintHour();
    later();
  }
  const step = (by: number): void =>
    setTime(state.times?.[Math.min(state.times.length - 1, Math.max(0, timeIndex() + by))]);

  function play(on: boolean): void {
    clearInterval(state.timer);
    state.timer = on
      ? setInterval(() => (timeIndex() >= (state.times?.length ?? 0) - 1 ? play(false) : step(1)), 650)
      : undefined;
    $('#wind-play').innerHTML = on ? ICON.pause : ICON.play;
  }

  bar.innerHTML = `
    <button type="button" class="icon-btn" id="wind-play" aria-label="Play the forecast">${ICON.play}</button>
    <div class="wind-main">
      <div class="wind-line"><b id="wind-time">Loading the wind…</b><span id="wind-what"></span><select id="wind-model" class="wind-model" aria-label="Forecast model" title="Which weather model draws the wind">${MODELS.map((m) => `<option value="${m.id}">${escapeHtml(m.name)} · ${escapeHtml(m.by)}</option>`).join('')}</select></div>
      <div class="wind-track"><div id="wind-days" class="wind-days"></div><input id="wind-slider" type="range" min="0" max="95" step="1" value="0" aria-label="Hour"></div>
      <div class="wind-foot">
        <div class="seg small" id="wind-level" role="group" aria-label="Wind at">${FIELD_LEVELS.map((l, i) => `<button type="button" data-level="${i}" aria-pressed="${!i}">${l.label}</button>`).join('')}</div>
        <div class="seg small" id="wind-paint" role="group" aria-label="Colour shows"><button type="button" data-paint="wind" aria-pressed="true">Wind</button><button type="button" data-paint="gust" aria-pressed="false">Gusts</button></div>
        <div class="seg small"><button type="button" id="wind-motion" aria-pressed="${windmap.moving}" title="Streaks that drift with the wind">Animate</button></div>      </div>
      <div class="wind-key">
        <span class="wind-scale" role="img" aria-label="Colour of the wind, from calm to ${SCALE_TOP} km/h and more"><span><i style="background:linear-gradient(90deg, ${SPEED_COLORS.map(([v, [r, g, b]]) => `rgb(${r} ${g} ${b}) ${(v / SCALE_TOP) * 100}%`).join(', ')})"></i>${[0, 15, 25, 35, 50, 70].map((v) => `<small style="left:${(v / SCALE_TOP) * 100}%">${v}</small>`).join('')}</span><em>km/h</em></span>
        <p class="wind-note"><i></i>Gold ring: a slope you could launch from at that hour (ground wind, zoomed in)</p>
      </div>
    </div>
    <button type="button" class="pill" id="wind-now">Now</button>`;
  const slider = $<HTMLInputElement>('#wind-slider');
  slider.addEventListener('input', () => {
    play(false);
    setTime(state.times?.[Number(slider.value)]);
  });
  $('#wind-now').addEventListener('click', () => {
    play(false);
    setTime(nowKey());
  });
  $('#wind-play').addEventListener('click', () => state.times && play(!state.timer));
  $('#wind-level').addEventListener('click', (e) => {
    const b = closest(e, '[data-level]');
    if (!b) return;
    const level = FIELD_LEVELS[Number(b.dataset.level)];
    if (!level) return;
    state.level = level;
    bar.querySelectorAll('[data-level]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    // The model gives gusts at the ground only.
    const gusts = bar.querySelector<HTMLButtonElement>('[data-paint="gust"]');
    if (gusts) gusts.disabled = Boolean(level.hpa);
    if (level.hpa) setPaint('wind');
    paintBar();
    refreshField();
  });
  function setPaint(paint: Paint): void {
    state.paint = paint;
    bar
      .querySelectorAll<HTMLElement>('[data-paint]')
      .forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.paint === paint)));
    paintField();
  }
  $('#wind-motion').addEventListener('click', () => {
    windmap.setMoving(!windmap.moving);
    $('#wind-motion').setAttribute('aria-pressed', String(windmap.moving));
  });
  $('#wind-paint').addEventListener('click', (e) => {
    const paint = closest(e, '[data-paint]')?.dataset.paint;
    if (paint === 'wind' || paint === 'gust') setPaint(paint);
  });
  $<HTMLSelectElement>('#wind-model').addEventListener('change', (e) => {
    state.model = MODELS.find((m) => m.id === (e.target as HTMLSelectElement).value) ?? MODELS[0];
    // Drop the other model's field rather than show it under this one's name while the new one loads.
    state.grid = null;
    paintField();
    paintBar();
    refreshField();
    if (state.card) openPlace(state.card.place);
  });

  function paintBar(): void {
    if (!state.time) return;
    slider.value = String(timeIndex());
    $('#wind-time').textContent = timeLabel();
    const kind = isNow() ? 'Now' : state.time < nowKey() ? 'What blew (model)' : 'Forecast';
    const view = windmap.inView();
    const range =
      view && (kmh(view.low) === kmh(view.high) ? `${kmh(view.low)}` : `${kmh(view.low)}–${kmh(view.high)}`);
    const said = view
      ? ` · ${view.dir ? `from the ${view.dir}` : 'calm'}, ${range} km/h${Number.isFinite(view.gust) ? `, gusts ${kmh(view.gust)}` : ''}`
      : '';
    $('#wind-what').textContent = state.grid?.blank
      ? `${state.model.name} gives no wind ${state.level.what}: pick another model`
      : `${kind} ${state.level.what}${said}`;
    $('#fly-when').textContent = isNow() ? 'best wind first' : timeLabel();
    // Stations measure the present: fade them when the map shows another hour.
    if (map.getLayer('wind-stations')) {
      map.setPaintProperty('wind-stations', 'icon-opacity', isNow() ? 1 : 0.3);
      map.setPaintProperty('wind-stations', 'text-opacity', isNow() ? 1 : 0.3);
    }
  }

  // ---- The field: forecast wind on a grid over the view, drawn by the wind map ----
  const levelKeys = (hpa: number | undefined): [speed: string, from: string] =>
    hpa ? [`wind_speed_${hpa}hPa`, `wind_direction_${hpa}hPa`] : ['wind_speed_10m', 'wind_direction_10m'];
  const value = (h: Series, key: string, i: number): number => num(h[key]?.[i]);

  async function refreshField(): Promise<void> {
    if (!state.on) return;
    const [w, s, e, n] = box(1.8, 200);
    const c = map.getCenter();
    const g = state.grid;
    const hpa = state.level.hpa;
    // Keep the field while the view stays well inside it, at a similar scale, and the forecast is recent.
    if (
      g &&
      g.hpa === hpa &&
      g.model === state.model.id &&
      Date.now() - g.at < 3600000 &&
      Math.abs(g.zoom - map.getZoom()) < 0.8 &&
      Math.abs(c.lng - (g.box[0] + g.box[2]) / 2) < (g.box[2] - g.box[0]) / 4 &&
      Math.abs(c.lat - (g.box[1] + g.box[3]) / 2) < (g.box[3] - g.box[1]) / 4
    )
      return;
    // Nodes no closer than the model's own mesh (a bit over 1 km): more would repeat the same cell.
    const nx = Math.min(9, Math.max(3, Math.round((e - w) / 0.016) + 1));
    const ny = Math.min(7, Math.max(3, Math.round((n - s) / 0.011) + 1));
    const pts: { lon: number; lat: number }[] = [];
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) pts.push({ lon: w + (i * (e - w)) / (nx - 1), lat: s + (j * (n - s)) / (ny - 1) });
    const vars = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', ...(hpa ? levelKeys(hpa) : [])];
    const seq = ++state.fieldSeq;
    const model = state.model.id;
    try {
      // Several points come back as a list, a single one as an object.
      const rows = [
        await openMeteoForecast<Forecast | Forecast[]>({
          latitude: pts.map((p) => p.lat.toFixed(3)).join(','),
          longitude: pts.map((p) => p.lon.toFixed(3)).join(','),
          hourly: vars.join(','),
          models: model,
          ...RANGE,
        }),
      ].flat();
      if (seq !== state.fieldSeq) return;
      const [first] = rows;
      if (!first || rows.length < pts.length) throw new Error(`${rows.length} forecasts for ${pts.length} points`);
      state.grid = {
        box: [w, s, e, n],
        nx,
        ny,
        hpa,
        model,
        blank: !rows.some((r) => r.hourly[levelKeys(hpa)[0]]?.some((v) => typeof v === 'number')),
        zoom: map.getZoom(),
        at: Date.now(),
        pts: pts.map((p, i) => ({ ...p, h: rows[i]!.hourly })),
      };
      adoptTimes(timesOf(first.hourly), first.utc_offset_seconds, first.timezone);
      paintField();
      later();
    } catch (err) {
      console.warn('wind field', err);
      if (!state.grid) $('#wind-time').textContent = 'Forecast wind unavailable';
    }
  }

  // The chosen hour of the field, for the wind map.
  function modelHour(): ModelHour | null {
    const g = state.grid;
    const t = timeIndex();
    if (!g || t < 0) return null;
    const [speed, from] = levelKeys(g.hpa);
    return {
      bounds: g.box,
      nx: g.nx,
      ny: g.ny,
      dir: g.pts.map((p) => value(p.h, from, t)),
      speed: g.pts.map((p) => value(p.h, speed, t)),
      gust: g.pts.map((p) => value(p.h, 'wind_gusts_10m', t)),
      alt: g.hpa ? (FIELD_LEVELS.find((l) => l.hpa === g.hpa)?.alt ?? null) : null,
    };
  }
  function paintField(): void {
    windmap.show(state.on ? modelHour() : null, state.paint);
  }

  // A gold ring about every 85 px where a slope could launch in the wind drawn there. Only for the ground wind,
  // and close in: from far away a ring would stand for kilometres of mountain.
  function paintRings(): void {
    const rings = source('wind-field');
    const g = state.grid;
    if (!rings) return;
    if (!state.on || !g || g.hpa || timeIndex() < 0 || map.getZoom() < 10) return void rings.setData(EMPTY);
    const [w, s, e, n] = g.box;
    const world = 512 * 2 ** map.getZoom(); // the map's width in pixels at this zoom
    const cols = Math.min(30, Math.max(g.nx, Math.round(((mercX(e) - mercX(w)) * world) / 85)));
    const rows = Math.min(20, Math.max(g.ny, Math.round(((mercY(s) - mercY(n)) * world) / 85)));
    const at = (c: number, r: number): { lon: number; lat: number } => ({
      lon: w + (c / (cols - 1)) * (e - w),
      lat: s + (r / (rows - 1)) * (n - s),
    });
    // The ground under each ring (its slope and facing), read once per lattice.
    const key = `${g.at}:${cols}x${rows}`;
    if (state.terrain?.key !== key && state.wanted !== key) {
      state.wanted = key;
      const spots: [number, number][] = [];
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) spots.push([at(c, r).lon, at(c, r).lat]);
      // Terrain cells of 25 to 100 m, coarser when the view is wide: a launch slope, not a boulder.
      terrainAt(spots, Math.min(11, Math.max(9, Math.round(map.getZoom()) - 1))).then(
        (pts) => {
          if (state.wanted !== key) return;
          state.terrain = { key, pts };
          paintRings();
        },
        (err: unknown) => console.warn('terrain under the wind field', err),
      );
    }
    const terrain = state.terrain?.key === key ? state.terrain.pts : null;
    if (!terrain) return void rings.setData(EMPTY);
    const sun = state.time ? sunPosition(keyDate(state.time, state.offset), (s + n) / 2, (w + e) / 2) : null;
    const features: Feature<Point>[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const p = at(c, r);
        const land = terrain[r * cols + c];
        const wind = windmap.at(p.lon, p.lat);
        if (wind && land?.aspect !== undefined && launchable(land.slope, ASPECTS.indexOf(land.aspect) * 45, wind, sun))
          features.push(point(p, { icon: 'flow', rot: (wind.dir + 180) % 360, size: 1 }));
      }
    }
    rings.setData({ type: 'FeatureCollection', features });
  }

  // The model's ground wind at the chosen hour, from the field's nearest node; null outside the field.
  function modelWind(p: { lon: number; lat: number }): Wind | null {
    const g = state.grid;
    const i = timeIndex();
    if (!g || i < 0 || p.lon < g.box[0] || p.lon > g.box[2] || p.lat < g.box[1] || p.lat > g.box[3]) return null;
    const near = g.pts.reduce((a, b) => (km(b, p) < km(a, p) ? b : a));
    return {
      dir: value(near.h, 'wind_direction_10m', i),
      avg: value(near.h, 'wind_speed_10m', i),
      gust: value(near.h, 'wind_gusts_10m', i),
    };
  }

  // ---- Data: sites and stations ----
  function loadSites(): Promise<void> {
    sitesLoading ??= flyingSites()
      .then((rows) => {
        const sites = rows.map(toSite).filter((s) => s !== null);
        state.sites = new Map(sites.map((s) => [s.id, s]));
        source('fly-sites')?.setData({
          type: 'FeatureCollection',
          features: sites.map((s) => point(s, { id: s.id, name: s.name, icon: s.icon }, s.id)),
        });
        later();
      })
      .catch((err: unknown) => {
        sitesLoading = null;
        toast(`Flying sites are unavailable (${reason(err)})`);
      });
    return sitesLoading;
  }

  function setStations(list: Station[]): void {
    state.stations = list;
    source('wind-stations')?.setData({
      type: 'FeatureCollection',
      features: list.map((s) => {
        const live = fresh(s) && Number.isFinite(s.avg);
        const pointer = live && Number.isFinite(s.dir) && s.avg >= 1;
        return point(s, {
          id: s.id,
          icon: `wind-${live ? speedClass(s.avg, gustOf(s)) : 'x'}${pointer ? '' : '-c'}`,
          rot: pointer ? (s.dir + 180) % 360 : 0,
          label: live ? String(kmh(s.avg)) : '',
        });
      }),
    });
    later();
  }

  async function refreshStations(): Promise<void> {
    const seq = ++state.seq;
    if (!state.on || map.getZoom() < 7) return setStations([]);
    const [w, s, e, n] = box(1.6, 120);
    try {
      const rows = await stationsIn(w, s, e, n);
      if (seq === state.seq) setStations(rows.map(toStation));
    } catch (err) {
      console.warn('wind stations', err);
    }
  }

  // ---- The tab: what is in view ----
  // A take-off against the wind of the chosen hour: the model's, and when that hour is now and a live station
  // speaks for the launch, the worse of the two (wind.ts launchVerdict).
  function judge(p: Place): Judged {
    const near = isNow() ? nearestStation(p, state.stations.filter(fresh)) : null;
    const station = near && near.score <= STATION_REACH ? near : null;
    const forecast = modelWind(p);
    if (!station && !forecast) return { verdict: { level: 'unknown', label: 'No wind data' }, wind: null, from: '' };
    const verdict = launchVerdict(station?.station ?? null, forecast, p.ok, p.nok);
    if (station && verdict.by === 'measured')
      return { verdict, wind: station.station, from: `${station.station.name}, ${fmtKm(station.km * 1000)}` };
    return {
      verdict,
      wind: forecast,
      from: station ? `forecast · measured ${windText(station.station)} at ${station.station.name}` : 'forecast',
    };
  }
  const needs = (p: Place): string => (p.ok ? `needs ${sectorLabel(p.ok)}` : 'orientation not given');

  // A ring around each take-off in the field: green when the chosen hour suits it.
  function paintSites(): void {
    if (!source('fly-sites') || !state.sites) return;
    map.removeFeatureState({ source: 'fly-sites' });
    const field = state.grid?.box;
    if (!state.on || !field) return;
    for (const p of state.sites.values()) {
      if (
        p.closed ||
        p.kind === 'landing' ||
        !p.ok ||
        p.lon < field[0] ||
        p.lon > field[2] ||
        p.lat < field[1] ||
        p.lat > field[3]
      )
        continue;
      const { level } = judge(p).verdict;
      if (level !== 'unknown') map.setFeatureState({ source: 'fly-sites', id: p.id }, { v: level });
    }
  }

  function renderHome(): void {
    if (!isActive() || state.open) return;
    const zoomedOut = map.getZoom() < 8;
    $('#fly-hint').hidden = !zoomedOut;
    if (zoomedOut) return void ($('#fly-sites').innerHTML = $('#fly-stations').innerHTML = '');
    const [w, s, e, n] = box(1.1, 60);
    const c = map.getCenter();
    const centre = { lon: c.lng, lat: c.lat };
    const inView = (p: { lon: number; lat: number }): boolean => p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n;
    const rank: Record<Level, number> = { good: 0, ok: 1, unknown: 2, bad: 3 };
    const sites = [...(state.sites?.values() ?? [])]
      .filter((p) => p.kind !== 'landing' && inView(p))
      .map((p) => ({ p, ...judge(p), d: km(p, centre) }))
      .sort(
        (a, b) => Number(a.p.closed) - Number(b.p.closed) || rank[a.verdict.level] - rank[b.verdict.level] || a.d - b.d,
      )
      .slice(0, 40);
    $('#fly-sites').innerHTML = !state.sites
      ? '<div class="card ghost"></div>'.repeat(3)
      : sites.length
        ? sites
            .map(
              ({ p, verdict, wind, from }) => `<button type="button" class="card" data-fly-site="${p.id}">
            <span class="card-bar" style="background:${p.closed ? COLOR.unknown : COLOR[verdict.level]}"></span>
            <span class="card-body"><b>${escapeHtml(p.name)}</b>
              <small>${fmtM(p.alt)} · ${needs(p)}</small>
              <span class="facts">${p.closed ? '<span>Closed</span>' : `${chip(verdict)}${wind ? `<span>${windText(wind)} · ${escapeHtml(from)}</span>` : ''}`}</span>
            </span>${rose(p.ok, p.nok, { wind: wind?.dir })}
          </button>`,
            )
            .join('')
        : '<p class="empty">No official take-off in view. Tap any slope on the map for its launch card.</p>';
    const stations = state.stations
      .filter(inView)
      .sort((a, b) => km(a, centre) - km(b, centre))
      .slice(0, 30);
    $('#fly-stations').innerHTML = stations.length
      ? stations.map(stationCard).join('')
      : '<p class="empty">No wind station in view.</p>';
  }

  function stationCard(s: Station): string {
    const live = fresh(s) && Number.isFinite(s.avg);
    return `<button type="button" class="card" data-fly-station="${escapeHtml(s.id)}">
      <span class="card-bar" style="background:${live ? CLASS_COLOR[speedClass(s.avg, gustOf(s))] : COLOR.unknown}"></span>
      <span class="card-body"><b>${escapeHtml(s.name)}</b>
        <small>${fmtM(s.alt)} · ${s.t ? ago(s.t) : 'no reading'}</small>
        <span class="facts"><span>${windText(s)}</span>${Number.isFinite(s.temp) ? `<span>${Math.round(s.temp)} °C</span>` : ''}</span>
      </span>
    </button>`;
  }

  // ---- The launch card: an official site, or any point of the mountain ----
  async function spotAt(lngLat: LngLat): Promise<Place | null> {
    const [t] = await terrainAt([[lngLat.lng, lngLat.lat]], 11); // ~25 m cells: the slope of the launch, not of a boulder
    if (!t || !Number.isFinite(t.e)) {
      toast('No terrain data here.');
      return null;
    }
    return {
      kind: 'spot',
      name: 'Launch here',
      lon: lngLat.lng,
      lat: lngLat.lat,
      alt: Math.round(t.e),
      ...slopeLaunch(t.slope, t.aspect),
    };
  }

  const launchOf = (p: Place): Launch => ({
    ok: p.ok,
    nok: p.nok,
    facing: p.facing,
    slope: p.slope,
    alt: p.alt,
    site: p.kind !== 'spot',
  });
  const rate = (p: Place, hour: Hour): LaunchVerdict =>
    launchCheck(launchOf(p), hour, sunPosition(keyDate(hour.time, state.offset), p.lat, p.lon));

  // One Open-Meteo answer as hours by key, each with what the launch check reads.
  function toHours(m: Forecast, level: AirLevel): Map<string, Hour> {
    const h = m.hourly;
    return new Map(
      timesOf(h).map((time, i) => [
        time,
        {
          time,
          h: Number(wallClock(time, m.utc_offset_seconds, m.timezone).slice(11, 13)),
          dir: value(h, 'wind_direction_10m', i),
          avg: value(h, 'wind_speed_10m', i),
          gust: value(h, 'wind_gusts_10m', i),
          temp: value(h, 'temperature_2m', i),
          dew: value(h, 'dew_point_2m', i),
          cloud: value(h, 'cloud_cover', i),
          low: value(h, 'cloud_cover_low', i),
          rain: value(h, 'precipitation', i),
          cape: value(h, 'cape', i),
          zero: value(h, 'freezing_level_height', i),
          up: {
            dir: value(h, `wind_direction_${level.hpa}hPa`, i),
            avg: value(h, `wind_speed_${level.hpa}hPa`, i),
            alt: level.alt,
          },
        },
      ]),
    );
  }

  const checkRow = (c: Check): string =>
    `<li style="--v:${COLOR[c.level]}"><b>${escapeHtml(c.title)}</b><span>${escapeHtml(c.text)}</span></li>`;

  // The chosen hour, in full: the verdict, the wind this launch needs, and the checklist.
  function paintHour(): void {
    const el = sheet.querySelector<HTMLElement>('#fly-hour');
    if (!state.card || !el) return;
    const { place: p, data: d } = state.card;
    if (d.meteoError)
      return void (el.innerHTML = `<p class="empty">The forecast is unavailable (${escapeHtml(d.meteoError)}).</p>`);
    const hour = state.time ? d.hours?.get(state.time) : undefined;
    if (!hour || !state.time)
      return void (el.innerHTML = '<div class="skeleton"></div><div class="skeleton short"></div>');
    const r = rate(p, hour);
    const live =
      isNow() && d.best
        ? `<p class="live"><b>Measured now</b> at ${escapeHtml(d.best.station.name)}: ${windText(d.best.station)} ${chip(windVerdict(d.best.station, p.ok, p.nok))}</p>`
        : '';
    const facts =
      p.kind === 'spot'
        ? p.facing !== null && p.slope !== null
          ? `The slope faces ${compass(p.facing)}, ${formatSlope(p.slope)}`
          : 'Almost flat ground: no launch side'
        : p.nok
          ? `Avoid ${sectorLabel(p.nok)}`
          : p.ok
            ? ''
            : 'FFVL gives no favourable wind here';
    el.innerHTML = `
      <div class="verdict-banner" style="--v:${COLOR[r.level]}">
        <button type="button" class="icon-btn" data-step="-1" aria-label="Previous hour">${ICON.chevronL}</button>
        <div><b>${escapeHtml(r.label)}</b><span>${escapeHtml(timeLabel())} · ${state.time < nowKey() ? 'what the model saw' : 'forecast'}</span></div>
        <button type="button" class="icon-btn" data-step="1" aria-label="Next hour">${ICON.chevronR}</button>
      </div>
      <div class="need">${rose(p.ok, p.nok, { size: 124, labels: true, wind: hour.dir })}
        <div><small>${p.ok ? 'Needs wind from' : 'Launch direction'}</small><b class="need-dir">${p.ok ? sectorLabel(p.ok) : 'not known'}</b>
          ${facts ? `<p>${facts}</p>` : ''}<p class="blows">Blows ${windText(hour)}</p></div>
      </div>
      ${live}
      <ul class="checks">${r.checks.map(checkRow).join('')}</ul>`;
    sheet.querySelectorAll<HTMLElement>('.hr').forEach((x) => x.classList.toggle('sel', x.dataset.time === state.time));
  }

  function dayBlocks(p: Place, d: CardData): string {
    if (d.meteoError) return '';
    if (!d.hours) return '<div class="skeleton"></div><div class="skeleton short"></div>';
    const today = nowKey();
    const date = wall(today).slice(0, 10);
    const local = (t: number): string => wall(hourKey(t * 1000, state.offset));
    const days = new Map<string, Hour[]>();
    for (const hour of d.hours.values()) {
      if (hour.h < DAY[0] || hour.h > DAY[1]) continue;
      const day = wall(hour.time).slice(0, 10);
      days.set(day, [...(days.get(day) ?? []), hour]);
    }
    const measured = (day: string): string => {
      if (!d.history || !d.best) return '';
      const rows = d.history
        .filter((r) => local(r.t).slice(0, 10) === day)
        .map((r) => ({ ...r, h: Number(local(r.t).slice(11, 13)) }))
        .filter((r) => r.h >= DAY[0] && r.h <= DAY[1]);
      const s = daySummary(rows, p.ok, p.nok);
      return s
        ? `<p class="day-sum"><b>Measured</b> at ${escapeHtml(d.best.station.name)}: ${dayWind(s)} ${chip(s)}</p>`
        : '';
    };
    return (
      [...days]
        .map(([day, hours]) => {
          const s = daySummary(hours, p.ok, p.nok, (r) => rate(p, r));
          if (!s) return '';
          const past = day < date;
          return `<div class="day">
        <div class="day-head"><b>${dayName(day, date)}</b><small>${new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</small>${chip(s)}</div>
        <p class="day-sum">${past ? 'Model' : 'Forecast'}: ${dayWind(s)}</p>
        ${day <= date ? measured(day) : ''}
        <div class="hours">${hours
          .map(
            (
              r,
            ) => `<button type="button" class="hr${r.time === today ? ' now' : ''}" data-time="${escapeHtml(r.time)}" style="--v:${COLOR[rate(p, r).level]}" title="${r.h} h: ${windText(r)}">
            <small>${r.h}</small><i style="transform:rotate(${r.dir + 180}deg)">↑</i><b>${kmh(r.avg)}</b><em>${kmh(r.gust)}</em>${r.rain > 0.1 ? '<u></u>' : ''}</button>`,
          )
          .join('')}</div>
      </div>`;
        })
        .join('') +
      '<p class="hours-key">Tap an hour to read it in full above. Each column: where the wind blows, its speed, then gusts (km/h). A blue dot is rain or snow.</p>'
    );
  }

  function nowBlock(p: Place, d: CardData): string {
    if (!d.stations) return '<div class="skeleton"></div>';
    const best = d.best?.station.id;
    const near = d.stations
      .map((s) => ({ s, km: km(p, s) }))
      .sort((a, b) => Number(best === b.s.id) - Number(best === a.s.id) || a.km - b.km)
      .slice(0, 4);
    if (!near.length)
      return '<p class="empty">No live wind station within 20 km: go by the forecast, and by what you feel at the launch.</p>';
    return near
      .map(
        ({ s, km: dist }) => `<button type="button" class="card" data-fly-station="${escapeHtml(s.id)}">
      <span class="card-bar" style="background:${COLOR[windVerdict(s, p.ok, p.nok).level]}"></span>
      <span class="card-body"><b>${escapeHtml(s.name)}</b>
        <small>${fmtKm(dist * 1000)} away · ${fmtM(s.alt)}${p.alt && s.alt ? ` (${s.alt > p.alt ? '+' : '−'}${fmtM(Math.abs(s.alt - p.alt))})` : ''} · ${ago(s.t)}</small>
        <span class="facts">${chip(windVerdict(s, p.ok, p.nok))}<span>${windText(s)}</span></span>
      </span>
    </button>`,
      )
      .join('');
  }

  function renderPlace(p: Place, d: CardData): void {
    const raw: FfvlSite | undefined = p.raw;
    const text = (title: string, body: string | null | undefined): string =>
      body && body.trim().toLowerCase() !== 'ras'
        ? `<section class="text"><h3>${title}</h3>${renderText(body)}</section>`
        : '';
    const status = raw?.status ? STATUS[raw.status] : undefined;
    article.innerHTML = `
      <header class="detail-head">
        <p class="eyebrow" style="color:#d946ef">${p.kind === 'spot' ? 'Launch card · read from the terrain' : `${KIND[p.kind]} · official FFVL site`}</p>
        <h2>${escapeHtml(p.name)}</h2>
        <p class="sub">${[p.city && escapeHtml(p.city), fmtM(p.alt), raw?.possible_usages_text && escapeHtml(raw.possible_usages_text.replace(/;/g, ', '))].filter(Boolean).join(' · ')}</p>
      </header>
      ${status ? `<p class="note warn">${status}</p>` : ''}
      ${raw?.alert_msg ? `<p class="note warn">${escapeHtml(raw.alert_msg)}</p>` : ''}
      <div id="fly-hour"></div>
      <section><h3>Pick an hour</h3>${dayBlocks(p, d)}</section>
      <section><h3>Live wind stations nearby</h3><div class="list">${nowBlock(p, d)}</div></section>
      ${d.history && d.best ? `<section><h3>Measured at ${escapeHtml(d.best.station.name)} · last 48 h</h3>${chart(d.history, p)}</section>` : ''}
      ${text('Ideal conditions', raw?.ideal_conditions_description)}
      ${text('Warnings', raw?.warnings)}
      ${text('The site', raw?.description)}
      ${text('Rules', [raw?.restrictions, raw?.flying_rules_description].filter(Boolean).join('\n\n'))}
      ${text('Access', raw?.access_description)}
      ${text('Hike and fly', raw?.hike_and_fly_description)}
      ${p.kind === 'spot' ? '' : `<div class="button-row"><a class="pill" href="https://federation.ffvl.fr/terrain/${p.id}" target="_blank" rel="noopener">FFVL sheet</a></div>`}
      <p class="credit">${p.kind === 'spot' ? 'The launch side and slope are read from the terrain model, not checked on the ground: obstacles, snow, the landing and airspace are yours to judge.' : 'Site © <a href="https://federation.ffvl.fr" target="_blank" rel="noopener">FFVL</a>, Licence Ouverte 2.0.'}
        Forecast by <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0), model ${escapeHtml(state.model.name)} (${escapeHtml(state.model.by)}) with a mesh of ${state.model.mesh}: it does not see a gully or a local breeze. Live wind via <a href="https://winds.mobi" target="_blank" rel="noopener">winds.mobi</a>.
        Green is wind on the launch’s axis under ${LIMITS.brisk} km/h with gusts under ${LIMITS.gusty}; red is from behind, above ${LIMITS.maxAvg} km/h, gusts of ${LIMITS.maxGust}, the lee side, rain or night. An indication, never a go.</p>`;
    paintHour();
  }

  function show(p: { lon: number; lat: number }, move: boolean): number {
    state.open = p;
    state.card = null;
    navigate('fly');
    $('#fly-home').hidden = true;
    sheet.hidden = false;
    $('.views').scrollTop = 0;
    marker.setLngLat([p.lon, p.lat]).addTo(map);
    if (move) map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 12.5), duration: 1400 });
    asks++;
    return ++state.token;
  }

  function openPlace(p: Place | undefined, { move = false }: { move?: boolean } = {}): void {
    if (!p) return;
    const token = show(p, move);
    const d: CardData = {};
    state.card = { place: p, data: d };
    const paint = (): void => {
      if (token === state.token) renderPlace(p, d);
    };
    paint();
    const level = levelAbove(p.alt);
    const vars = [
      'wind_speed_10m',
      'wind_direction_10m',
      'wind_gusts_10m',
      'temperature_2m',
      'dew_point_2m',
      'cloud_cover',
      'cloud_cover_low',
      'precipitation',
      'cape',
      'freezing_level_height',
      `wind_speed_${level.hpa}hPa`,
      `wind_direction_${level.hpa}hPa`,
    ];
    openMeteoForecast<Forecast>({
      latitude: p.lat.toFixed(4),
      longitude: p.lon.toFixed(4),
      elevation: p.alt ? Math.round(p.alt) : undefined,
      hourly: vars.join(','),
      models: state.model.id,
      ...RANGE,
    })
      .then((m) => {
        if (token !== state.token) return;
        adoptTimes(timesOf(m.hourly), m.utc_offset_seconds, m.timezone);
        d.hours = toHours(m, level);
      })
      .catch((err: unknown) => void (d.meteoError = reason(err)))
      .then(paint);
    stationsNear(p.lat, p.lon)
      .then(
        (rows) => rows.map(toStation).filter(fresh),
        (): Station[] => [],
      )
      .then((stations) => {
        d.stations = stations;
        d.best = nearestStation(p, stations);
        paint();
        return d.best && token === state.token ? stationHistory(d.best.station.id, 48) : null;
      })
      .then((rows) => {
        if (!rows) return;
        d.history = rows.map(toReading).reverse(); // oldest first
        paint();
      })
      .catch((err: unknown) => console.warn('station history', err));
  }

  // ---- A wind station ----
  async function openStation(id: string, { move = false }: { move?: boolean } = {}): Promise<void> {
    let s = state.stations.find((x) => x.id === id);
    const ask = ++asks;
    try {
      s ??= toStation(await stationById(id));
    } catch (err) {
      return toast(`Station unavailable (${reason(err)})`);
    }
    if (ask !== asks) return;
    const station = s;
    const token = show(station, move);
    const live = fresh(station) && Number.isFinite(station.avg);
    const reading = live ? station : null;
    const around = [...(state.sites?.values() ?? [])]
      .filter((p) => p.kind !== 'landing' && !p.closed)
      .map((p) => ({ p, d: km(p, station) }))
      .filter((x) => x.d <= 8)
      .sort((a, b) => a.d - b.d)
      .slice(0, 6);
    article.innerHTML = `
      <header class="detail-head">
        <p class="eyebrow" style="color:${live ? CLASS_COLOR[speedClass(station.avg, gustOf(station))] : COLOR.unknown}">Wind station · ${escapeHtml(station.provider)}</p>
        <h2>${escapeHtml(station.name)}</h2>
        <p class="sub">${fmtM(station.alt)} · ${station.t ? `updated ${ago(station.t)}` : 'no reading'}</p>
      </header>
      ${live ? '' : '<p class="note warn">This station has not reported for over two hours.</p>'}
      <dl class="stat-grid">
        <div><dt>Wind from</dt><dd>${Number.isFinite(station.dir) ? `${compass(station.dir)} · ${Math.round(station.dir)}°` : '–'}</dd></div>
        <div><dt>Average</dt><dd>${Number.isFinite(station.avg) ? `${kmh(station.avg)} km/h` : '–'}</dd></div>
        <div><dt>Gusts</dt><dd>${Number.isFinite(station.gust) ? `${kmh(station.gust)} km/h` : '–'}</dd></div>
        ${Number.isFinite(station.temp) ? `<div><dt>Temperature</dt><dd>${station.temp.toFixed(1)} °C</dd></div>` : ''}
      </dl>
      <section><h3>History</h3>
        <div class="seg small" role="group" aria-label="Period">${(
          [
            [24, '24 h'],
            [48, '48 h'],
            [168, '7 days'],
          ] as const
        )
          .map(([h, label], i) => `<button type="button" data-history="${h}" aria-pressed="${!i}">${label}</button>`)
          .join('')}</div>
        <div id="fly-history"><div class="skeleton"></div></div>
      </section>
      ${
        around.length
          ? `<section><h3>Take-offs it speaks for</h3><div class="list">${around
              .map(
                ({ p, d }) => `<button type="button" class="card" data-fly-site="${p.id}">
          <span class="card-bar" style="background:${COLOR[windVerdict(reading, p.ok, p.nok).level]}"></span>
          <span class="card-body"><b>${escapeHtml(p.name)}</b><small>${fmtKm(d * 1000)} away · ${fmtM(p.alt)} · ${needs(p)}</small>
            <span class="facts">${chip(windVerdict(reading, p.ok, p.nok))}</span></span>${rose(p.ok, p.nok, { wind: reading?.dir })}
        </button>`,
              )
              .join('')}</div></section>`
          : ''
      }
      <div class="button-row"><a class="pill" href="https://winds.mobi/stations/${encodeURIComponent(station.id)}" target="_blank" rel="noopener">Open on winds.mobi</a></div>
      <p class="credit">Reading from ${escapeHtml(station.provider || 'the station’s network')}, via <a href="https://winds.mobi" target="_blank" rel="noopener">winds.mobi</a>.</p>`;
    let period = 0; // the one last asked for: a slower answer for another period is not shown
    const history = async (hours: number): Promise<void> => {
      const el = sheet.querySelector<HTMLElement>('#fly-history');
      const wanted = (): boolean => token === state.token && hours === period;
      period = hours;
      try {
        const rows = (await stationHistory(station.id, hours)).map(toReading).reverse();
        if (el && wanted()) el.innerHTML = chart(rows);
      } catch (err) {
        if (el && wanted()) el.innerHTML = `<p class="empty">History unavailable (${escapeHtml(reason(err))}).</p>`;
      }
    };
    article.querySelectorAll<HTMLElement>('[data-history]').forEach((b) =>
      b.addEventListener('click', () => {
        article.querySelectorAll('[data-history]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        history(Number(b.dataset.history));
      }),
    );
    history(24);
  }

  function back(): void {
    state.open = state.card = null;
    state.token++;
    marker.remove();
    sheet.hidden = true;
    $('#fly-home').hidden = false;
    renderHome();
  }

  // ---- Map: the layers, clicks ----
  function setOn(on: boolean): void {
    state.on = on;
    setVisible(map, ['wind-field', 'fly-sites-halo', 'fly-sites', 'wind-stations'], on);
    windmap.setOn(on);
    bar.hidden = !on;
    if (on) {
      loadSites();
      refreshStations();
      refreshField();
      paintField();
    } else {
      play(false);
      tip?.remove();
    }
    onToggle?.(on);
  }

  const HIT = ['wind-stations', 'fly-sites'];
  const featureAt = (pt: { x: number; y: number }): MapGeoJSONFeature | undefined => {
    const around: [PointLike, PointLike] = [
      [pt.x - 10, pt.y - 10],
      [pt.x + 10, pt.y + 10],
    ];
    return map.queryRenderedFeatures(around, { layers: HIT.filter((id) => map.getLayer(id)) })[0];
  };
  // Registered before the catalogue's and the planner's click handlers: a station or a site under the finger
  // wins over an itinerary line (they check defaultPrevented).
  map.on('click', async (e) => {
    if (!state.on) return;
    const f = featureAt(e.point);
    if (f) {
      e.preventDefault();
      if (f.layer.id === 'fly-sites') openPlace(state.sites?.get(Number(f.properties.id)));
      else openStation(String(f.properties.id));
    } else if (isActive()) {
      e.preventDefault();
      const ask = ++asks;
      const spot = await spotAt(e.lngLat);
      if (spot && ask === asks) openPlace(spot);
    }
  });
  map.on('mousemove', (e) => {
    const over = featureAt(e.point);
    if (isActive()) map.getCanvas().style.cursor = over ? 'pointer' : 'crosshair';
    readout(e, over);
  });
  map.on('mouseout', () => tip?.remove());

  // With a mouse, the wind under the pointer, the way the map draws it. Not over a station or a site, nor while
  // another tip (an itinerary's) is showing.
  let tip: Popup | null = null;
  const pointer = matchMedia('(hover: hover)').matches;
  function readout(e: MapMouseEvent, over: MapGeoJSONFeature | undefined): void {
    const wind =
      pointer && state.on && !over && !document.querySelector('.map-tip:not(.wind-tip)')
        ? windmap.at(e.lngLat.lng, e.lngLat.lat)
        : null;
    if (!wind) return void tip?.remove();
    const shown = state.paint === 'gust' && Number.isFinite(wind.gust) ? wind.gust : wind.avg;
    const [r, g, b] = speedColor(shown);
    const ground = !state.grid?.hpa;
    tip ??= new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: 'map-tip wind-tip',
      offset: 18,
      maxWidth: '260px',
    });
    tip
      .setLngLat(e.lngLat)
      .setHTML(
        `<i class="tip-bar" style="background:rgb(${r} ${g} ${b})"></i>
        <small class="tip-kind">${escapeHtml(timeLabel())} · ${escapeHtml(state.level.label)} · ${escapeHtml(state.model.name)}</small>
        <b><span class="wind-dir" style="transform:rotate(${Math.round(wind.dir + 180)}deg)">↑</span> ${compass(wind.dir)} ${kmh(wind.avg)} km/h</b>
        ${ground && Number.isFinite(wind.gust) ? `<span class="facts"><span>Gusts ${kmh(wind.gust)} km/h</span></span>` : ''}
        <small class="tip-hint">${ground ? 'Model wind turned by the relief: an estimate' : 'Model wind, free air'}</small>`,
      )
      .addTo(map);
  }
  drawImages((id) => (/^(wind|flow|rose|land|closed)\b/.test(id) ? drawIcon(id) : null));
  // After a flight the terrain under the new centre settles later than MapLibre's last move event, which
  // leaves a marker floating off its spot: put it back once the map is still.
  map.on('idle', () => {
    if (state.open) marker.setLngLat([state.open.lon, state.open.lat]);
  });

  let moveTimer: ReturnType<typeof setTimeout> | undefined;
  map.on('moveend', () => {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      if (!state.on) return;
      refreshStations();
      refreshField();
      paintBar();
    }, 400);
  });
  // Stations report every 5 to 10 minutes; "now" moves on with the clock.
  setInterval(
    () => {
      if (!state.on || document.hidden) return;
      refreshStations();
      refreshField();
      if (state.follow && state.times && !state.timer) setTime(nowKey());
    },
    5 * 60 * 1000,
  );

  document.addEventListener('click', (e) => {
    const site = closest(e, '[data-fly-site]')?.dataset.flySite;
    if (site) return openPlace(state.sites?.get(Number(site)), { move: true });
    const station = closest(e, '[data-fly-station]')?.dataset.flyStation;
    if (station) openStation(station, { move: true });
  });
  // In the launch card: an hour of the day strips, or the arrows either side of the verdict.
  sheet.addEventListener('click', (e) => {
    const time = closest(e, '[data-time]')?.dataset.time;
    const by = closest(e, '[data-step]')?.dataset.step;
    if (!time && !by) return;
    play(false);
    if (time) setTime(time);
    else step(Number(by));
  });
  $('#fly-back').addEventListener('click', back);

  return {
    get on() {
      return state.on;
    },
    // The dock's Wind button: the field, stations and sites over any view.
    toggle() {
      state.auto = false;
      setOn(!state.on);
    },
    // The Fly tab turns the wind on, and off again on leaving if it was the one to turn it on.
    setActive(active) {
      if (active && !state.on) {
        state.auto = true;
        setOn(true);
      } else if (!active && state.auto) {
        state.auto = false;
        setOn(false);
      }
      if (!active && state.open) back();
      if (!active) map.getCanvas().style.cursor = '';
      if (active) renderHome();
    },
    back,
    // Once the map style is in: the layers exist now.
    start: () => setOn(state.on),
  };
}
