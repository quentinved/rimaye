// Fly: the wind over the mountain, read the way a pilot needs it. The forecast wind on the map, its strength as
// colour and its flow as streaks steered by the valleys (windmap.ts), the Parapente card with the hour (yesterday
// to three days ahead), live wind stations (balises), the official take-offs, and for any
// take-off or any point tapped on a slope a launch card: the wind that spot needs and, for the chosen hour,
// everything that decides a take-off (direction, strength, gusts, lee side, slope, sun, cloud, rain).
// shortcut: winds.mobi, data.gouv.fr and Open-Meteo are called straight from the browser, free for a
// non-commercial app with no ads; cache them behind the Versant server before real traffic or any monetisation.
import { $, closest, escapeHtml, fmtM, fmtKm, renderText, tapBox, toast, ICON } from './ui.ts';
import { speedOf, speedUnit, temperature } from './units.ts';
import { ASPECTS, aspectLabel, haversine, formatSlope, mercX, mercY, sunPosition } from './geo.ts';
import { terrainAt } from './terrain.ts';
import type { TerrainPoint } from './terrain.ts';
import { drawImages, setVisible, viewBbox } from './map.ts';
import { MODELS, modelSeries, openMeteoForecast } from './sites/open-meteo.ts';
import type { Forecast, Model, Series } from './sites/open-meteo.ts';
import { stationsIn, stationsNear, stationById, stationHistory } from './sites/winds-mobi.ts';
import type { WindsReading, WindsStation } from './sites/winds-mobi.ts';
import { flyingSites } from './sites/ffvl.ts';
import type { FfvlSite } from './sites/ffvl.ts';
import { SPEED_COLORS, speedColor } from './flow.ts';
import type { ModelHour } from './flow.ts';
import { above, agreement, airDay, airLine, modelSays, thermals } from './air.ts';
import type { AirHour, ModelSays } from './air.ts';
import { createWindMap } from './windmap.ts';
import type { Paint } from './windmap.ts';
import {
  LIMITS,
  compass,
  sectorOf,
  sectorMask,
  sectorLabel,
  maskBearing,
  gustOf,
  windVerdict,
  launchVerdict,
  STATION_REACH,
  nearestStation,
  daySummary,
  hourVerdict,
  skyAt,
  SKY_VARS,
  launchCheck,
  launchable,
  slopeLaunch,
  levelAbove,
  hourKey,
  keyDate,
  wallClock,
  siteKind,
  siteNamed,
  aroundScore,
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
  Sky,
  Wind,
} from './wind.ts';
import type { GeoJSONSource, LngLat, Map as MapLibreMap, MapGeoJSONFeature, MapMouseEvent, Popup } from 'maplibre-gl';
import type { Feature, Point } from 'geojson';
import type { Navigate } from './types.ts';

const RANGE = { past_days: 1, forecast_days: 3 } as const; // the same hours for the field and for a launch card
// What the field on the map can show.
interface FieldLevel {
  hpa?: number;
  alt?: number;
}
const FIELD_LEVELS: readonly [FieldLevel, ...FieldLevel[]] = [
  {},
  { hpa: 800, alt: 2000 },
  { hpa: 700, alt: 3000 },
  { hpa: 600, alt: 4000 },
];
const levelName = (l: FieldLevel): string => (l.alt ? fmtM(l.alt) : 'Sol');
const levelWhere = (l: FieldLevel): string => (l.alt ? `à ${fmtM(l.alt)}` : 'au sol');
const DAY = [8, 19] as const; // the hours worth reading for a flight
// The take-offs nearest you that the list asks a forecast for, in one Open-Meteo call that counts as this many.
const AROUND = 40;
const AFTERNOON = [12, 17] as const; // when the models are compared: the hours that make or spoil a flight
// The heights a launch card reads the air at, as pressure levels; a model leaves out the ones it lacks.
const AIR_LEVELS = [900, 850, 800, 750, 700, 650, 600, 500] as const;
// The models a launch card compares: the regional ones that see the Alps best, and ECMWF's global one.
const COMPARED = MODELS.filter((m) =>
  ['meteofrance_seamless', 'icon_seamless', 'meteoswiss_icon_seamless', 'ecmwf_ifs025'].includes(m.id),
);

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
  actif_autorisation_systematique_requise: 'Autorisation nécessaire avant chaque vol.',
  interdit: 'Le vol est interdit ici.',
  interdit_sauf_autorisation: 'Interdit sauf autorisation.',
  non_praticable_temporaire: 'Temporairement impraticable.',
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
  /** The air above the launch, by the same hours. */
  air?: Map<string, AirHour>;
  meteoError?: string;
  /** The compared models' ground wind at the launch. */
  models?: { model: Model; hours: Map<string, Hour> }[];
  modelsError?: string;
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
  /** Whether the take-offs and stations lists are on screen. */
  isActive: () => boolean;
  /** Whether a tap on the bare map opens a launch card there; by default while the lists are on screen. */
  readsTaps?: () => boolean;
}
export interface Fly {
  /** Whether the wind, the take-offs and the stations are on the map, with the Parapente card. */
  readonly on: boolean;
  /** `keepWind`: the wind stays on, for a search begun in the paragliding view and the pages it opens. */
  setActive(active: boolean, options?: { keepWind?: boolean }): void;
  /** The search box's rows for the flying sites named like `q`, the nearest first; '' when none. */
  find(q: string): string;
  back(): void;
  start(): void;
}

const KIND: Record<Place['kind'], string> = {
  takeoff: 'Décollage',
  landing: 'Atterrissage',
  school: 'Pente-école',
  spot: 'Décoller ici',
};

const num = (v: unknown): number => (typeof v === 'number' ? v : NaN);
const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const km = (a: { lon: number; lat: number }, b: { lon: number; lat: number }): number =>
  haversine([a.lon, a.lat], [b.lon, b.lat]) / 1000;
const fresh = (s: Station): boolean => s.t > 0 && Date.now() / 1000 - s.t < 2 * 3600;
const kmh = (v: number): number => speedOf(v);
const point = (
  p: { lon: number; lat: number },
  properties: Record<string, string | number>,
  id?: number,
): Feature<Point> => ({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties });
function ago(t: number): string {
  const min = Math.max(0, Math.round((Date.now() / 1000 - t) / 60));
  return min < 60
    ? `il y a ${min} min`
    : min < 48 * 60
      ? `il y a ${Math.round(min / 60)} h`
      : `il y a ${Math.round(min / 1440)} jours`;
}
const windText = (w: Wind | null | undefined): string =>
  w && Number.isFinite(w.avg)
    ? `${Number.isFinite(w.dir) ? `${aspectLabel(compass(w.dir))} ` : ''}${kmh(w.avg)} ${speedUnit()}${Number.isFinite(w.gust) ? `, rafales ${kmh(w.gust)}` : ''}`
    : 'pas de mesure';
const dayWind = (s: DaySummary): string =>
  `${s.dir ? `${aspectLabel(s.dir)} ` : ''}${kmh(s.min)}–${kmh(s.max)} ${speedUnit()}, rafales jusqu’à ${kmh(s.gust)}`;
const chip = (v: Verdict): string =>
  `<span class="verdict" style="--v:${COLOR[v.level]}">${escapeHtml(v.label)}</span>`;
const titleCase = (s: string): string => s.toLowerCase().replace(/(^|[\s\-'’(/])\p{L}/gu, (m) => m.toUpperCase());

const hourOptions = (from: number, to: number, picked: number): string =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .map((h) => `<option value="${h}"${h === picked ? ' selected' : ''}>${h} h</option>`)
    .join('');

// The hours a forecast covers, by name. Open-Meteo's lists are typed by what the caller asked for: `time` is text.
const timesOf = (h: Series): string[] => h.time?.filter((t): t is string => typeof t === 'string') ?? [];
function dayName(key: string, today: string, short = false): string {
  const days = Math.round((Date.parse(key.slice(0, 10)) - Date.parse(today.slice(0, 10))) / 86400000);
  return (
    ['Hier', 'Aujourd’hui', 'Demain'][days + 1] ??
    new Date(`${key.slice(0, 10)}T12:00:00`)
      .toLocaleDateString('fr-FR', { weekday: short ? 'short' : 'long' })
      .replace(/^./, (c) => c.toUpperCase())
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
    const fill = ok & (1 << i) ? COLOR.good : nok & (1 << i) ? CLASS_COLOR[2] : 'var(--fill)';
    return `<path d="M0 0L${xy(i * 45 - 22.5, 40)}A40 40 0 0 1 ${xy(i * 45 + 22.5, 40)}Z" style="fill:${fill};stroke:var(--card)" stroke-width="2"/>`;
  }).join('');
  const names = labels
    ? [0, 2, 4, 6]
        .map(
          (i) =>
            `<text x="${at(i * 45, 52)[0].toFixed(1)}" y="${(at(i * 45, 52)[1] + 4).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" style="fill:var(--ink-3)">${aspectLabel(ASPECTS[i]!)}</text>`,
        )
        .join('')
    : '';
  const arrow = Number.isFinite(wind)
    ? `<g transform="rotate(${wind})" fill="none" style="stroke:var(--ink)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M0 -46V-8M-9 -20 0 -8 9 -20"/></g>`
    : '';
  const box = labels ? 62 : 44;
  return `<span class="rose" style="width:${size}px;height:${size}px"><svg viewBox="${-box} ${-box} ${box * 2} ${box * 2}" aria-hidden="true">${wedges}<circle r="5" style="fill:var(--ink)"/>${arrow}${names}</svg></span>`;
}

// Icons for the map layers, drawn the first time the style asks for one: `wind-<km/h>[-c]` (a station: the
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
    // `wind-<km/h>` in the map's colours, `wind-x` a station that stopped reporting. A white ring in a dark one
    // keeps it apart from snow as from forest; the pointer is the way the wind goes.
    g.beginPath();
    g.arc(m, m, 22, 0, Math.PI * 2);
    if (b !== 'c') {
      g.moveTo(m - 12, m - 17);
      g.lineTo(m, 1.5);
      g.lineTo(m + 12, m - 17);
      g.closePath();
    }
    g.lineJoin = 'round';
    g.lineWidth = 7;
    g.strokeStyle = 'rgba(12,14,19,0.75)';
    g.stroke();
    g.lineWidth = 3.5;
    g.strokeStyle = '#fff';
    g.stroke();
    g.fillStyle = a === 'x' ? '#5b6472' : `rgb(${speedColor(Number(a)).join(' ')})`;
    g.fill();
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
  if (!first || !last || rows.length < 2) return '<p class="empty">Aucune mesure sur cette période.</p>';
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
      `<path d="M${L} ${y(v)}H${W - R}" style="stroke:var(--hairline)"/><text x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${v}</text>`,
    );
  // Hours along the bottom; days once the period is long.
  const stepH = span <= 26 * 3600 ? 3 : span <= 50 * 3600 ? 6 : 24;
  const ticks: string[] = [];
  const d = new Date(t0 * 1000);
  d.setMinutes(60, 0, 0);
  for (; d.getTime() / 1000 <= t0 + span; d.setHours(d.getHours() + 1)) {
    if (d.getHours() % stepH) continue;
    const at = x(d.getTime() / 1000).toFixed(1);
    const label = d.getHours() === 0 ? d.toLocaleDateString('fr-FR', { weekday: 'short' }) : `${d.getHours()}h`;
    ticks.push(
      `<path d="M${at} ${T}V${H - B}" style="stroke:var(--hairline)" stroke-opacity="${d.getHours() === 0 ? 1 : 0.5}"/><text x="${at}" y="${H - 4}" text-anchor="middle">${label}</text>`,
    );
  }
  const arrows: string[] = [];
  for (let i = 0; i < 18; i++) {
    const r = rows[Math.round((i / 17) * (rows.length - 1))]!;
    if (!Number.isFinite(r.dir)) continue;
    const bit = 1 << sectorOf(r.dir);
    const color = !ok ? 'var(--ink-2)' : ok & bit ? COLOR.good : nok & bit ? CLASS_COLOR[2] : 'var(--ink-3)';
    arrows.push(
      `<path transform="translate(${x(r.t).toFixed(1)} ${H - B + 13}) rotate(${r.dir + 180})" d="M0 6V-6M-3.5 -2 0 -6 3.5 -2" fill="none" style="stroke:${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
  }
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Vitesse du vent et rafales au fil du temps">
    ${grid.join('')}${ticks.join('')}
    <path d="${line('gust')}" fill="none" style="stroke:var(--ink-3)" stroke-width="1.2" stroke-linejoin="round"/>
    <path d="${line('avg')}" fill="none" stroke="#ff6a3d" stroke-width="2" stroke-linejoin="round"/>
    ${arrows.join('')}
  </svg><p class="chart-key"><span><i style="background:#ff6a3d"></i>moyenne</span><span><i style="background:var(--ink-3)"></i>rafales, ${speedUnit()}</span><span>flèches\u00a0: le sens du vent</span></p>`;
}

// What a word a beginner may not know means, shown when it is tapped.
const TIPS = {
  orientation:
    'Les directions auxquelles un décollage fait face. Le vent doit venir de là, en remontant la pente, de face quand tu cours.',
  thermiques: 'L’air chauffé par le soleil au sol monte en bulles et en colonnes. Les pilotes y tournent pour monter.',
  plafond:
    'Le plus haut où montent les thermiques, ou la base des nuages si elle est plus basse\u00a0: à peu près la hauteur que tu peux atteindre.',
  'base des nuages': 'Là où l’air qui monte s’est assez refroidi pour former un cumulus. Reste bien en dessous.',
  balises: 'Des stations météo qui mesurent le vent toutes les quelques minutes, souvent sur un décollage.',
} as const;
const term = (word: keyof typeof TIPS): string =>
  `<button type="button" class="term" data-tip="${escapeHtml(TIPS[word])}" aria-label="${escapeHtml(`Ce que veut dire «\u00a0${word}\u00a0»`)}">${escapeHtml(word)}</button>`;

// A colour's ink: dark on a light wind colour, white on a dark one.
const inkOn = ([r, g, b]: readonly number[]): string =>
  0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 150 ? '#14161b' : '#fff';

// The day in the air, hours across and heights up: each square the wind at that height and hour, the way it blows
// and its speed, coloured as on the map; a strip for how each hour suits the launch; the thermals' ceiling as a
// yellow line and the cumulus base as a white pill; gusts, lift, cloud and rain under the take-off's row.
function airGrid(
  ground: number,
  hours: readonly Hour[],
  air: ReadonlyMap<string, AirHour>,
  levelOf: (r: Hour) => Level,
  selected: string,
  now: string,
): string {
  const cols = hours.map((r) => ({ r, a: air.get(r.time) }));
  // A height is a row when it is above the ground at most of these hours.
  const rows = AIR_LEVELS.map((hpa) => {
    const at = cols.flatMap(({ a }) => (a ? above(a.col).filter((l) => l.hpa === hpa) : []));
    return { hpa, alt: at.reduce((sum, l) => sum + l.alt, 0) / (at.length || 1), n: at.length };
  })
    .filter((row) => row.n >= cols.length / 2)
    .reverse();
  const W = 330,
    L = 44,
    TOP = 24,
    RH = 23,
    SMALL = 14;
  const cw = (W - L) / cols.length;
  const wind = rows.length + 1;
  const H = TOP + wind * RH + 4 * SMALL + 4;
  const x = (i: number): number => L + i * cw;
  const mid = (row: number): number => TOP + row * RH + RH / 2;
  // Heights to rows, the ground's row at the bottom, straight between two rows' heights.
  const marks = [
    { alt: ground, y: mid(rows.length) },
    ...rows.map((row, k) => ({ alt: row.alt, y: mid(k) })).reverse(),
  ];
  const yOf = (alt: number): number => {
    for (let k = 1; k < marks.length; k++) {
      const lo = marks[k - 1]!;
      const hi = marks[k]!;
      if (alt <= hi.alt) return lo.y + ((Math.max(alt, lo.alt) - lo.alt) / (hi.alt - lo.alt)) * (hi.y - lo.y);
    }
    return TOP + 3; // above the highest row: at its top
  };
  const cell = (i: number, row: number, w: { dir: number; avg: number }): string => {
    if (!Number.isFinite(w.avg)) return '';
    const fill = speedColor(w.avg);
    const ink = inkOn(fill);
    const cx = x(i) + cw / 2;
    const cy = mid(row);
    const arrow = Number.isFinite(w.dir)
      ? `<path transform="translate(${cx.toFixed(1)} ${(cy - 4).toFixed(1)}) rotate(${Math.round(w.dir + 180)})" d="M0 4.5V-4.5M-3 -1.5 0 -4.5 3 -1.5" fill="none" stroke="${ink}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`
      : '';
    return `<rect x="${(x(i) + 1).toFixed(1)}" y="${TOP + row * RH + 1}" width="${(cw - 2).toFixed(1)}" height="${RH - 2}" rx="3" fill="rgb(${fill.join(' ')})"/>${arrow}<text x="${cx.toFixed(1)}" y="${(cy + 8.5).toFixed(1)}" text-anchor="middle" style="fill:${ink}">${kmh(w.avg)}</text>`;
  };
  const below = (k: number): number => TOP + wind * RH + 4 + k * SMALL;
  const label = (y: number, text: string): string =>
    `<text x="${L - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end">${escapeHtml(text)}</text>`;
  const out: string[] = [];
  cols.forEach(({ r, a }, i) => {
    const cx = (x(i) + cw / 2).toFixed(1);
    out.push(
      `<text x="${cx}" y="9" text-anchor="middle"${r.time === now ? ' class="now"' : ''}>${r.h}</text>`,
      `<rect x="${(x(i) + 1).toFixed(1)}" y="13" width="${(cw - 2).toFixed(1)}" height="5" rx="2" fill="${COLOR[levelOf(r)]}"/>`,
    );
    rows.forEach((row, k) => {
      const l = a?.col.layers.find((v) => v.hpa === row.hpa);
      if (l && l.alt > ground + 150) out.push(cell(i, k, l));
    });
    out.push(cell(i, rows.length, r));
    const t = a ? thermals(a.col) : null;
    out.push(
      `<text x="${cx}" y="${below(0) + 10}" text-anchor="middle">${Number.isFinite(r.gust) ? kmh(r.gust) : ''}</text>`,
      `<text x="${cx}" y="${below(1) + 10}" text-anchor="middle">${t && t.lift >= 0.3 ? t.lift.toFixed(1) : ''}</text>`,
    );
    if (Number.isFinite(r.cloud)) {
      const h = (SMALL - 4) * (r.cloud / 100);
      const low = (SMALL - 4) * ((Number.isFinite(r.low) ? r.low : 0) / 100);
      out.push(
        `<rect class="track" x="${(x(i) + 3).toFixed(1)}" y="${below(2) + 2}" width="${(cw - 6).toFixed(1)}" height="${SMALL - 4}" rx="2"/>`,
        `<rect x="${(x(i) + 3).toFixed(1)}" y="${(below(2) + 2 + SMALL - 4 - h).toFixed(1)}" width="${(cw - 6).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="#94a3b8"/>`,
        `<rect x="${(x(i) + 3).toFixed(1)}" y="${(below(2) + 2 + SMALL - 4 - low).toFixed(1)}" width="${(cw - 6).toFixed(1)}" height="${low.toFixed(1)}" rx="2" fill="#475569"/>`,
      );
    }
    if (r.rain >= 0.1)
      out.push(
        `<text x="${cx}" y="${below(3) + 10}" text-anchor="middle" class="rain">${r.rain >= 1 ? Math.round(r.rain) : r.rain.toFixed(1)}</text>`,
      );
  });
  // The ceiling, joined across the hours that have thermals; a break where they stop at the ground.
  const runs: [x: number, y: number][][] = [[]];
  const clouds: string[] = [];
  cols.forEach(({ a }, i) => {
    const t = a ? thermals(a.col) : null;
    const cx = x(i) + cw / 2;
    if (!t || t.ceiling - ground < 100) return void runs.push([]);
    runs[runs.length - 1]?.push([cx, yOf(t.ceiling)]);
    if (t.cumulus)
      clouds.push(
        `<rect x="${(cx - 7).toFixed(1)}" y="${(yOf(t.base) - 3.5).toFixed(1)}" width="14" height="7" rx="3.5" fill="#f8fafc" stroke="#334155" stroke-width="1"/>`,
      );
  });
  const lines = runs.map((run) => {
    const [first] = run;
    const points = run.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
    if (!first) return '';
    return run.length === 1
      ? `<circle cx="${first[0].toFixed(1)}" cy="${first[1].toFixed(1)}" r="3" fill="#facc15" stroke="#1f2937" stroke-width="1.2"/>`
      : `<polyline points="${points}" fill="none" stroke="#1f2937" stroke-opacity="0.7" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/><polyline points="${points}" fill="none" stroke="#facc15" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`;
  });
  const labels = [
    ...rows.map((row, k) => label(mid(k), fmtM(Math.round(row.alt / 50) * 50))),
    label(mid(rows.length), 'Déco'),
    label(below(0) + 7, 'Rafales'),
    label(below(1) + 7, 'Vz m/s'),
    label(below(2) + 7, 'Nuages'),
    label(below(3) + 7, 'Pluie mm'),
  ];
  const sel = cols.findIndex(({ r }) => r.time === selected);
  const pick = cols.map(
    ({ r }, i) =>
      `<rect class="air-col" data-time="${escapeHtml(r.time)}" x="${x(i).toFixed(1)}" y="0" width="${cw.toFixed(1)}" height="${H}"><title>${r.h} h\u00a0: ${escapeHtml(windText(r))} au décollage</title></rect>`,
  );
  return `<svg class="air-grid" viewBox="0 0 ${W} ${H}" role="img" aria-label="Le vent à chaque altitude et à chaque heure, avec les thermiques et la base des nuages">
    ${out.join('')}${lines.join('')}${clouds.join('')}${labels.join('')}
    ${sel >= 0 ? `<rect class="air-sel" x="${(x(sel) + 0.5).toFixed(1)}" y="0.5" width="${(cw - 1).toFixed(1)}" height="${H - 1}" rx="4"/>` : ''}
    ${pick.join('')}
  </svg>`;
}

export function createFly(map: MapLibreMap, { navigate, isActive, readsTaps = isActive }: FlyOptions): Fly {
  const state: {
    on: boolean;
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
    /** Where you are, once the browser has said; null while asking, or when it cannot. */
    me: { lon: number; lat: number } | null;
    locating: boolean;
    /** The nearest take-offs to `from` (you, or the map's centre) with their own ground wind. */
    around: { key: string; at: number; from: { lon: number; lat: number }; spots: { site: Site; h: Series }[] } | null;
    aroundAsked: string;
    /** The hours of the day the list reads, both included. */
    span: [from: number, to: number];
  } = {
    on: false,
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
    me: null,
    locating: false,
    around: null,
    aroundAsked: '',
    span: [DAY[0], DAY[1]],
  };
  let sitesLoading: Promise<void> | null = null;
  // What was last asked to open wins, whatever order the answers come back in.
  let asks = 0;
  const marker = new maplibregl.Marker({
    element: Object.assign(document.createElement('div'), { className: 'hover-dot' }),
  });
  // The take-offs and stations in view: wherever the page puts #fly-home, its parts are drawn here.
  $('#fly-home').innerHTML = `
    <h3 class="section-title">Parapente <button type="button" class="acts-button" data-lines aria-controls="lines-menu" title="Choisis une autre activité&nbsp;: les mêmes interrupteurs que Lignes sur la carte">Changer d’activité</button></h3>
    <p class="hint"><b>Touche une pente sur la carte</b> pour voir si tu pourrais y décoller, et quand. Le panneau Parapente, sur la carte, fait défiler le vent prévu heure par heure, d’hier à dans trois jours.</p>
    <h3 class="section-title">Où voler autour de toi <small id="fly-when">aujourd’hui</small></h3>
    <div class="fly-pick">
      <div class="seg small" id="fly-days" role="group" aria-label="Jour"></div>
      <label>de <select id="fly-from" aria-label="À partir de">${hourOptions(5, 21, state.span[0])}</select></label>
      <label>à <select id="fly-to" aria-label="Jusqu’à">${hourOptions(6, 22, state.span[1] + 1)}</select></label>
    </div>
    <div id="fly-sites" class="list"></div>
    <h3 class="section-title">Balises <small>en direct</small></h3>
    <p id="fly-hint" class="hint" hidden>Zoome sur une vallée ou un massif pour voir ses balises.</p>
    <div id="fly-stations" class="list"></div>
    <p class="footnote">Sites officiels\u00a0: données ouvertes de la FFVL (France). Vent en direct de la FFVL, d’OpenWindMap, de Holfuy, de MétéoSuisse et d’autres réseaux, via winds.mobi. Données météo par Open-Meteo.com\u202f; sur la carte, son vent au sol est guidé par le relief, une estimation. Une indication, jamais un feu vert\u00a0: c’est toi qui décides au décollage.</p>`;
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
  // The flying hours of the chosen day, which the list of take-offs reads.
  const dayLabel = (): string =>
    `${state.time ? dayName(wall(state.time), wall(nowKey())) : 'Aujourd’hui'}, de ${state.span[0]} h à ${state.span[1] + 1} h`;

  // The list's day is the bar's: a day button moves the bar to that day, at this hour today, at noon after.
  $('#fly-days').addEventListener('click', (e) => {
    const day = closest(e, '[data-day]')?.dataset.day;
    if (!day) return;
    play(false);
    setTime(day === wall(nowKey()).slice(0, 10) ? nowKey() : state.times?.find((t) => wall(t) === `${day}T12:00`));
  });
  const readSpan = (): void => {
    const from = Number($<HTMLSelectElement>('#fly-from').value);
    const to = Number($<HTMLSelectElement>('#fly-to').value) - 1;
    state.span = [from, Math.max(from, to)];
    $('#fly-when').textContent = dayLabel();
    renderHome();
  };
  $('#fly-from').addEventListener('change', readSpan);
  $('#fly-to').addEventListener('change', readSpan);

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

  const gradient = `linear-gradient(90deg, ${SPEED_COLORS.map(([v, [r, g, b]]) => `rgb(${r} ${g} ${b}) ${(v / SCALE_TOP) * 100}%`).join(', ')})`;
  // What the map draws for paragliding, each switched from its own chip: lit while the map shows it.
  const SHOW = [
    [
      'wind',
      'Vent',
      'La force du vent en couleur, et des traînées qui vont où il va',
      `<i class="dot" style="background:${gradient}"></i>`,
    ],
    ['stations', 'Balises', 'Les balises en direct, avec leur vent maintenant', '<i class="dot k-station"></i>'],
    [
      'sites',
      'Décos, attéros',
      'Les décollages et les atterrissages officiels, les décollages en vert quand l’heure leur convient',
      '<i class="dot k-site"></i>',
    ],
    [
      'rings',
      'Pentes d’envol',
      'Les pentes d’où décoller dans le vent dessiné là (vent au sol, de près)',
      '<i class="dot k-ring"></i>',
    ],
    [
      'thermals',
      'Thermiques',
      'Là où des pilotes ont trouvé des thermiques, d’après leurs traces (thermal.kk7.ch)',
      '<i class="dot k-thermal"></i>',
    ],
  ] as const;
  type Shown = (typeof SHOW)[number][0];
  const SHOW_LAYERS: Record<Exclude<Shown, 'wind'>, string[]> = {
    stations: ['wind-stations'],
    sites: ['fly-sites-halo', 'fly-sites'],
    rings: ['wind-field'],
    thermals: ['thermals'],
  };
  const shown = new Set<Shown>(['wind', 'stations', 'sites', 'rings']);
  bar.innerHTML = `
    <div class="wind-head">
      <button type="button" class="icon-btn" id="wind-play" aria-label="Faire défiler la prévision heure par heure" title="Faire défiler la prévision heure par heure">${ICON.play}</button>
      <div class="wind-line"><b id="wind-time">Chargement du vent…</b><span id="wind-what"></span></div>
      <button type="button" class="pill" id="wind-now">Maintenant</button>
    </div>
    <div class="wind-track"><div id="wind-days" class="wind-days"></div><input id="wind-slider" type="range" min="0" max="95" step="1" value="0" aria-label="Heure"></div>
    <span class="wind-scale" role="img" aria-label="Couleur du vent, du calme à ${speedOf(SCALE_TOP)} ${speedUnit()} et plus"><em>${speedUnit()}</em><span><i style="background:${gradient}"></i>${[0, 15, 25, 35, 50, 70].map((v) => `<small style="left:${(v / SCALE_TOP) * 100}%">${speedOf(v)}</small>`).join('')}</span></span>
    <p class="pick-label" id="wind-level-name">Altitude</p>
    <div class="seg small wind-seg" id="wind-level" role="group" aria-labelledby="wind-level-name">${FIELD_LEVELS.map((l, i) => `<button type="button" data-level="${i}" aria-pressed="${!i}">${levelName(l)}</button>`).join('')}</div>
    <p class="pick-label" id="wind-show-name">Sur la carte</p>
    <div class="chips picks" id="wind-show" role="group" aria-labelledby="wind-show-name">${SHOW.map(([k, name, title, dot]) => `<button type="button" data-show="${k}" aria-pressed="${shown.has(k)}" title="${title}">${dot}${name}</button>`).join('')}</div>
    <button type="button" class="pill wind-where" data-tab="fly" title="Les décollages les plus proches de toi, classés pour le jour et les heures que tu choisis">${ICON.locate}Où voler autour de toi</button>
    <details class="wind-more">
      <summary>Réglages</summary>
      <div class="wind-settings">
        <span id="wind-paint-name">Couleur</span><div class="seg small" id="wind-paint" role="group" aria-labelledby="wind-paint-name"><button type="button" data-paint="wind" aria-pressed="true">Vent moyen</button><button type="button" data-paint="gust" aria-pressed="false">Rafales</button></div>
        <span id="wind-motion-name">Traînées</span><div class="seg small" id="wind-motion" role="group" aria-labelledby="wind-motion-name" title="Des traînées qui dérivent avec le vent"><button type="button" data-moving="true" aria-pressed="${windmap.moving}">Animées</button><button type="button" data-moving="false" aria-pressed="${!windmap.moving}">Figées</button></div>
        <label for="wind-model">Modèle</label><select id="wind-model" class="wind-model" title="Le modèle météo qui dessine le vent">${MODELS.map((m) => `<option value="${m.id}">${escapeHtml(m.name)} · ${escapeHtml(m.by)}</option>`).join('')}</select>
      </div>
    </details>`;
  // Each chip switches its own layers; the colour and the streaks go with the wind map itself.
  function paintShown(): void {
    for (const [k, ids] of Object.entries(SHOW_LAYERS)) setVisible(map, ids, state.on && shown.has(k as Shown));
    windmap.setOn(state.on && shown.has('wind'));
    for (const b of bar.querySelectorAll<HTMLElement>('[data-show]'))
      b.setAttribute('aria-pressed', String(shown.has(b.dataset.show as Shown)));
  }
  $('#wind-show').addEventListener('click', (e) => {
    const k = closest(e, '[data-show]')?.dataset.show as Shown | undefined;
    if (!k) return;
    if (!shown.delete(k)) shown.add(k);
    paintShown();
  });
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
  $('#wind-motion').addEventListener('click', (e) => {
    const moving = closest(e, '[data-moving]')?.dataset.moving;
    if (!moving) return;
    windmap.setMoving(moving === 'true');
    bar
      .querySelectorAll<HTMLElement>('[data-moving]')
      .forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.moving === String(windmap.moving))));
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
    const kind = isNow() ? 'Maintenant' : state.time < nowKey() ? 'Ce qui a soufflé (modèle)' : 'Prévision';
    const view = windmap.inView();
    const range =
      view && (kmh(view.low) === kmh(view.high) ? `${kmh(view.low)}` : `${kmh(view.low)}–${kmh(view.high)}`);
    const said = view
      ? ` · ${view.dir ? `secteur ${aspectLabel(view.dir)}` : 'calme'}, ${range} ${speedUnit()}${Number.isFinite(view.gust) ? `, rafales ${kmh(view.gust)}` : ''}`
      : '';
    $('#wind-what').textContent = state.grid?.blank
      ? `${state.model.name} ne donne pas de vent ${levelWhere(state.level)}\u00a0: choisis un autre modèle`
      : `${kind} ${levelWhere(state.level)}${said}`;
    // Folded, the card's title still says the hour and the wind.
    $('#wind-sum').textContent = [
      timeLabel(),
      view && `${view.dir ? `${aspectLabel(view.dir)} ` : ''}${range} ${speedUnit()}`,
    ]
      .filter(Boolean)
      .join(' · ');
    $('#fly-when').textContent = dayLabel();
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
      if (!state.grid) $('#wind-time').textContent = 'Vent prévu indisponible';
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

  // The field's node nearest a place; null outside the field.
  function nodeAt(p: { lon: number; lat: number }): FieldNode | null {
    const g = state.grid;
    if (!g || p.lon < g.box[0] || p.lon > g.box[2] || p.lat < g.box[1] || p.lat > g.box[3]) return null;
    return g.pts.reduce((a, b) => (km(b, p) < km(a, p) ? b : a));
  }
  const groundWind = (h: Series, i: number): Wind => ({
    dir: value(h, 'wind_direction_10m', i),
    avg: value(h, 'wind_speed_10m', i),
    gust: value(h, 'wind_gusts_10m', i),
  });

  // The model's ground wind at the chosen hour, from the field's nearest node; null outside the field.
  function modelWind(p: { lon: number; lat: number }): Wind | null {
    const node = nodeAt(p);
    const i = timeIndex();
    return node && i >= 0 ? groundWind(node.h, i) : null;
  }

  // A forecast's ground wind at a place over the chosen hours of the chosen day, in daylight as `launchable`
  // wants it (a winter day ends long before the hours asked may).
  function dayAt(h: Series, p: { lon: number; lat: number }): (Wind & Sky & { h: number })[] {
    if (!state.time || !state.times) return [];
    const day = wall(state.time).slice(0, 10);
    const [from, to] = state.span;
    return state.times.flatMap((t, i) => {
      const local = wall(t);
      const hour = Number(local.slice(11, 13));
      const lit = sunPosition(keyDate(t, state.offset), p.lat, p.lon).altitude > 0;
      return local.startsWith(day) && hour >= from && hour <= to && lit
        ? [{ ...groundWind(h, i), ...skyAt(h, i), h: hour }]
        : [];
    });
  }

  // ---- Data: sites and stations ----
  // Asked once per time the wind is turned on; a refusal or no answer leaves the list around the map's centre.
  function locate(): void {
    if (state.me || state.locating || !navigator.geolocation) return;
    state.locating = true;
    const done = (): void => {
      state.locating = false;
      refreshAround();
    };
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        state.me = { lon: coords.longitude, lat: coords.latitude };
        done();
      },
      done,
      { timeout: 10000, maximumAge: 600000 },
    );
  }

  // The ground wind at the take-offs nearest you, whatever the map shows, by the model the bar names.
  async function refreshAround(): Promise<void> {
    if (!state.on || !state.sites || state.locating) return;
    const c = map.getCenter();
    const from = state.me ?? { lon: c.lng, lat: c.lat };
    // Without your position the list follows the map's centre, asked again every 20 km or so.
    const step = state.me ? 100 : 5;
    const key = `${state.model.id}:${Math.round(from.lon * step)},${Math.round(from.lat * step)}`;
    const fresh = state.around?.key === key && Date.now() - state.around.at < 3600000;
    if (fresh || state.aroundAsked === key) return;
    state.aroundAsked = key;
    const near = [...state.sites.values()]
      .filter((p) => p.kind !== 'landing' && !p.closed)
      .map((site) => ({ site, d: km(site, from) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, AROUND)
      .map(({ site }) => site);
    try {
      const rows = [
        await openMeteoForecast<Forecast | Forecast[]>({
          latitude: near.map((p) => p.lat.toFixed(3)).join(','),
          longitude: near.map((p) => p.lon.toFixed(3)).join(','),
          hourly: `wind_speed_10m,wind_direction_10m,wind_gusts_10m,${SKY_VARS}`,
          models: state.model.id,
          ...RANGE,
        }),
      ].flat();
      if (state.aroundAsked !== key) return;
      const [first] = rows;
      if (!first || rows.length < near.length) throw new Error(`${rows.length} forecasts for ${near.length} take-offs`);
      state.around = { key, at: Date.now(), from, spots: near.map((site, i) => ({ site, h: rows[i]!.hourly })) };
      adoptTimes(timesOf(first.hourly), first.utc_offset_seconds, first.timezone);
      later();
    } catch (err) {
      console.warn('take-offs around', err);
      if (state.aroundAsked === key) state.aroundAsked = '';
      if (!state.around)
        $('#fly-sites').innerHTML = '<p class="empty">Prévision indisponible pour les décollages autour de toi.</p>';
    }
  }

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
        toast(`Sites de vol indisponibles (${reason(err)})`);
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
        // Colours in 5 km/h steps: one icon each, drawn when first needed.
        const step = Math.min(70, Math.round(s.avg / 5) * 5);
        return point(s, {
          id: s.id,
          icon: `wind-${live ? step : 'x'}${pointer ? '' : '-c'}`,
          rot: pointer ? (s.dir + 180) % 360 : 0,
          label: live ? String(kmh(s.avg)) : '',
          ink: live ? inkOn(speedColor(step)) : '#fff',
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
    if (!station && !forecast)
      return { verdict: { level: 'unknown', label: 'Pas de données de vent' }, wind: null, from: '' };
    const verdict = launchVerdict(station?.station ?? null, forecast, p.ok, p.nok);
    if (station && verdict.by === 'measured')
      return { verdict, wind: station.station, from: `${station.station.name}, ${fmtKm(station.km * 1000)}` };
    return {
      verdict,
      wind: forecast,
      from: station ? `prévision · mesuré ${windText(station.station)} à ${station.station.name}` : 'prévision',
    };
  }
  const needs = (p: Place): string =>
    p.ok ? `vent demandé\u00a0: ${sectorLabel(p.ok)}` : 'orientation non renseignée';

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
    refreshAround();
    const today = wall(nowKey()).slice(0, 10);
    const shown = state.time ? wall(state.time).slice(0, 10) : today;
    const days = [...new Set((state.times ?? []).map((t) => wall(t).slice(0, 10)))].filter((d) => d >= today);
    $('#fly-days').innerHTML = days
      .map(
        (d) =>
          `<button type="button" data-day="${d}" aria-pressed="${d === shown}">${escapeHtml(dayName(d, today))}</button>`,
      )
      .join('');
    const around = state.around;
    // The whole span of the chosen day, not the bar's hour alone: where to go that day, and when.
    const sites = (around?.spots ?? [])
      .map(({ site: p, h }) => {
        const day = daySummary(dayAt(h, p), p.ok, p.nok, (r) => hourVerdict(r, p.alt, p.ok, p.nok));
        const d = around ? km(p, around.from) : 0;
        return { p, day, d, score: aroundScore(day, d) };
      })
      .sort((a, b) => b.score - a.score || a.d - b.d)
      .slice(0, 25);
    const where = state.me ? 'de toi' : 'du centre de la carte (ta position n’est pas disponible)';
    const legend = `<p class="list-key">Les décollages officiels les plus proches ${where}, les plus longs créneaux d’abord, un peu moins quand c’est loin. ${escapeHtml(dayLabel())}, la barre dit comment le vent au sol, les nuages et la pluie prévus conviennent à chacun : <i class="key good">vert</i> aux heures indiquées, <i class="key ok">orange</i> limite au mieux, <i class="key bad">rouge</i> mal orienté, trop fort, dans le nuage ou sous la pluie tout le créneau. Ouvre un décollage pour le vent en altitude et les thermiques. La rose donne son ${term('orientation')} : le vent doit venir du côté vert, et la flèche montre d’où il souffle la plus grande partie du créneau.</p>`;
    if (!state.sites || !around) $('#fly-sites').innerHTML = '<div class="card ghost"></div>'.repeat(3);
    else
      $('#fly-sites').innerHTML = sites.length
        ? legend +
          sites
            .map(
              ({ p, day, d }) => `<button type="button" class="card" data-fly-site="${p.id}">
            <span class="card-bar" style="background:${COLOR[day?.level ?? 'unknown']}"></span>
            <span class="card-body"><b>${escapeHtml(p.name)}</b>
              <small>à ${fmtKm(d * 1000)} · ${fmtM(p.alt)} · ${needs(p)}</small>
              <span class="facts">${day ? `${chip(day)}<span>${dayWind(day)}</span>` : chip({ level: 'unknown', label: 'Pas de prévision sur ce créneau' })}</span>
            </span>${rose(p.ok, p.nok, { wind: day?.dir ? ASPECTS.indexOf(day.dir) * 45 : undefined })}
          </button>`,
            )
            .join('')
        : '<p class="empty">Aucun décollage officiel connu près d’ici. Touche une pente sur la carte pour sa fiche de déco.</p>';
    const zoomedOut = map.getZoom() < 8;
    $('#fly-hint').hidden = !zoomedOut;
    if (zoomedOut) return void ($('#fly-stations').innerHTML = '');
    const [w, s, e, n] = box(1.1, 60);
    const c = map.getCenter();
    const centre = { lon: c.lng, lat: c.lat };
    const inView = (p: { lon: number; lat: number }): boolean => p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n;
    const stations = state.stations
      .filter(inView)
      .sort((a, b) => km(a, centre) - km(b, centre))
      .slice(0, 30);
    $('#fly-stations').innerHTML = stations.length
      ? `<p class="list-key">Les ${term('balises')} en direct en vue, les plus proches d’abord\u00a0: le vent qu’elles ont mesuré ces dernières minutes, en ${speedUnit()}, avec les couleurs de la carte.</p>${stations.map(stationCard).join('')}`
      : '<p class="empty">Aucune balise en vue.</p>';
  }

  function stationCard(s: Station): string {
    const live = fresh(s) && Number.isFinite(s.avg);
    return `<button type="button" class="card" data-fly-station="${escapeHtml(s.id)}">
      <span class="card-bar" style="background:${live ? `rgb(${speedColor(s.avg).join(' ')})` : COLOR.unknown}"></span>
      <span class="card-body"><b>${escapeHtml(s.name)}</b>
        <small>${fmtM(s.alt)} · ${s.t ? ago(s.t) : 'pas de mesure'}</small>
        <span class="facts"><span>${windText(s)}</span>${Number.isFinite(s.temp) ? `<span>${temperature(s.temp)}</span>` : ''}</span>
      </span>
    </button>`;
  }

  // ---- The launch card: an official site, or any point of the mountain ----
  async function spotAt(lngLat: LngLat): Promise<Place | null> {
    const [t] = await terrainAt([[lngLat.lng, lngLat.lat]], 11); // ~25 m cells: the slope of the launch, not of a boulder
    if (!t || !Number.isFinite(t.e)) {
      toast('Pas de données de relief ici.');
      return null;
    }
    return {
      kind: 'spot',
      name: 'Décoller ici',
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

  // One Open-Meteo answer as hours by key, each with what the launch check reads; `h` is one model's lists
  // when the answer holds several.
  function toHours(m: Forecast, level: AirLevel, h: Series = m.hourly): Map<string, Hour> {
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
  // The air above the launch at each hour of the same answer.
  function toAir(m: Forecast, alt: number): Map<string, AirHour> {
    const h = m.hourly;
    return new Map(
      timesOf(h).map((time, i) => [
        time,
        {
          h: Number(wallClock(time, m.utc_offset_seconds, m.timezone).slice(11, 13)),
          rain: value(h, 'precipitation', i),
          cape: value(h, 'cape', i),
          col: {
            alt,
            temp: value(h, 'temperature_2m', i),
            dew: value(h, 'dew_point_2m', i),
            sun: value(h, 'shortwave_radiation', i),
            layers: AIR_LEVELS.map((hpa) => ({
              hpa,
              alt: value(h, `geopotential_height_${hpa}hPa`, i),
              temp: value(h, `temperature_${hpa}hPa`, i),
              dir: value(h, `wind_direction_${hpa}hPa`, i),
              avg: value(h, `wind_speed_${hpa}hPa`, i),
            })),
          },
        },
      ]),
    );
  }

  const checkRow = (c: Check): string =>
    `<li style="--v:${COLOR[c.level]}"><b>${escapeHtml(c.title)}</b><span>${escapeHtml(c.text)}</span></li>`;

  // The chosen hour, in full: the verdict, the wind this launch needs, the day in the air around it, the
  // checklist, and what the other models say of that afternoon.
  function paintHour(): void {
    const el = sheet.querySelector<HTMLElement>('#fly-hour');
    if (!state.card || !el) return;
    const { place: p, data: d } = state.card;
    const fill = (id: string, html: string): void => {
      const part = sheet.querySelector<HTMLElement>(id);
      if (part) part.innerHTML = html;
    };
    fill('#fly-models', modelsBlock(d));
    if (d.meteoError)
      return void (el.innerHTML = `<p class="empty">Prévision indisponible (${escapeHtml(d.meteoError)}).</p>`);
    const hour = state.time ? d.hours?.get(state.time) : undefined;
    if (!hour || !state.time)
      return void (el.innerHTML = '<div class="skeleton"></div><div class="skeleton short"></div>');
    const r = rate(p, hour);
    const live =
      isNow() && d.best
        ? `<p class="live"><b>Mesuré maintenant</b> à ${escapeHtml(d.best.station.name)}\u00a0: ${windText(d.best.station)} ${chip(windVerdict(d.best.station, p.ok, p.nok))}</p>`
        : '';
    const facts =
      p.kind === 'spot'
        ? p.facing !== null && p.slope !== null
          ? `La pente est orientée ${aspectLabel(compass(p.facing))}, ${formatSlope(p.slope)}`
          : 'Terrain presque plat\u00a0: pas de côté pour décoller'
        : p.nok
          ? `À éviter\u00a0: ${sectorLabel(p.nok)}`
          : p.ok
            ? ''
            : 'La FFVL ne donne pas de vent favorable ici';
    el.innerHTML = `
      <div class="verdict-banner" style="--v:${COLOR[r.level]}">
        <button type="button" class="icon-btn" data-step="-1" aria-label="Heure précédente">${ICON.chevronL}</button>
        <div><b>${escapeHtml(r.label)}</b><span>${escapeHtml(timeLabel())} · ${state.time < nowKey() ? 'ce que le modèle a vu' : 'prévision'}</span></div>
        <button type="button" class="icon-btn" data-step="1" aria-label="Heure suivante">${ICON.chevronR}</button>
      </div>
      <div class="need">${rose(p.ok, p.nok, { size: 124, labels: true, wind: hour.dir })}
        <div><small>${p.ok ? 'Vent demandé' : 'Orientation du décollage'}</small><b class="need-dir">${p.ok ? sectorLabel(p.ok) : 'inconnue'}</b>
          ${facts ? `<p>${facts}</p>` : ''}<p class="blows">Vent\u00a0: ${windText(hour)}</p></div>
      </div>
      ${live}`;
    fill('#fly-air', airBlock(p, d));
    fill(
      '#fly-checks',
      `<h3>${escapeHtml(`${timeLabel()}, point par point`)}</h3><ul class="checks">${r.checks.map(checkRow).join('')}</ul>`,
    );
  }

  // The day of the chosen hour, as a pilot reads it off a windgram: a line on the day, then the wind at every
  // height hour by hour, with the thermals and the cloud base drawn on it.
  function airBlock(p: Place, d: CardData): string {
    if (!d.hours || !d.air || !state.time) return '';
    const air = d.air;
    const today = wall(nowKey()).slice(0, 10);
    const dateOf = (key: string): string => wall(key).slice(0, 10);
    const day = dateOf(state.time);
    const days = [...new Set([...d.hours.keys()].map(dateOf))];
    const hours = [...d.hours.values()].filter((r) => dateOf(r.time) === day && r.h >= DAY[0] && r.h <= DAY[1]);
    const columns = hours.map((r) => air.get(r.time)).filter((a) => a !== undefined);
    const s = daySummary(hours, p.ok, p.nok, (r) => rate(p, r));
    const reading = airLine(airDay(columns), {
      flyable: s?.flyable ?? [],
      ground: p.alt,
      usual: s?.label ?? 'pas de prévision',
    });
    const heights = new Set(columns.flatMap((a) => above(a.col).map((l) => l.hpa))).size;
    const from = heights
      ? `Lu dans ${state.model.name} (${state.model.by})\u00a0: le vent et la température à ${heights} altitude${heights > 1 ? 's' : ''} au-dessus du décollage, le point de rosée, les nuages, la pluie et l’ensoleillement. Une estimation, jamais un feu vert.`
      : `Lu dans ${state.model.name} (${state.model.by}), qui ne donne le vent qu’au sol\u00a0: pas de thermiques ni de base des nuages ici. AROME ou ICON-D2 donnent l’air au-dessus.`;
    const local = (t: number): string => wall(hourKey(t * 1000, state.offset));
    const rows = (d.best && day <= today ? (d.history ?? []) : [])
      .filter((r) => local(r.t).slice(0, 10) === day)
      .map((r) => ({ ...r, h: Number(local(r.t).slice(11, 13)) }))
      .filter((r) => r.h >= DAY[0] && r.h <= DAY[1]);
    const m = daySummary(rows, p.ok, p.nok);
    const measured =
      m && d.best
        ? `<p class="day-sum"><b>Mesuré</b> à ${escapeHtml(d.best.station.name)}\u00a0: ${dayWind(m)} ${chip(m)}</p>`
        : '';
    return `
      <div class="air-head"><h3>La journée en l’air</h3>
        <div class="seg small" role="group" aria-label="Jour">${days
          .map(
            (k) =>
              `<button type="button" data-air-day="${escapeHtml(k)}" aria-pressed="${k === day}">${escapeHtml(dayName(k, today, true))}</button>`,
          )
          .join('')}</div></div>
      <p class="air-reading" style="--v:${COLOR[reading.level]}">${escapeHtml(reading.text)}</p>
      ${measured}
      ${hours.length ? airGrid(p.alt, hours, air, (r) => rate(p, r).level, state.time, nowKey()) : '<p class="empty">Pas de prévision pour ce jour.</p>'}
      <p class="hours-key">Chaque case est le vent à cette altitude et à cette heure\u00a0: la flèche donne son sens, le nombre sa vitesse en ${speedUnit()}, avec les couleurs de la carte. La bande du haut dit comment l’heure convient à ce décollage. La ligne jaune est le ${term('plafond')} des ${term('thermiques')}, une pastille blanche la ${term('base des nuages')} où se forment les cumulus. Touche une heure pour la lire au-dessus.</p>
      <p class="air-from">${escapeHtml(from)}</p>`;
  }

  // The same afternoon by four models, and where they part.
  function modelsBlock(d: CardData): string {
    if (d.modelsError)
      return `<p class="empty">Les autres modèles sont indisponibles (${escapeHtml(d.modelsError)}).</p>`;
    if (!d.models || !state.time) return '<div class="skeleton"></div>';
    const day = wall(state.time).slice(0, 10);
    const rows = d.models
      .map(({ model, hours }) => ({
        model,
        says: modelSays({
          name: model.name,
          hours: [...hours.values()].filter(
            (r) => wall(r.time).slice(0, 10) === day && r.h >= AFTERNOON[0] && r.h <= AFTERNOON[1],
          ),
        }),
      }))
      .filter((r): r is { model: Model; says: ModelSays } => r.says !== null);
    if (!rows.length) return '<p class="empty">Aucun modèle ne donne le vent de cet après-midi ici.</p>';
    const when = `${dayName(day, wall(nowKey()).slice(0, 10))}, de ${AFTERNOON[0]} à ${AFTERNOON[1] + 1} h, au décollage.`;
    return `<h3>Ce que disent les modèles</h3>
      <p class="air-reading">${escapeHtml(when)} ${agreement(rows.map((r) => r.says))
        .map(escapeHtml)
        .join(' ')}</p>
      <table class="models"><thead><tr><th>Modèle</th><th>Vent</th><th>Rafales</th><th>Pluie</th></tr></thead><tbody>${rows
        .map(
          ({ model, says: m }) => `<tr${model.id === state.model.id ? ' class="sel"' : ''}>
          <td><button type="button" class="link" data-fly-model="${escapeHtml(model.id)}" title="Lire toute la fiche avec ce modèle">${escapeHtml(model.name)}</button> <small>${escapeHtml(model.by)}</small></td>
          <td>${m.dir === null ? '' : `${aspectLabel(compass(m.dir))} `}${kmh(m.low)}–${kmh(m.high)}</td><td>${kmh(m.gust)}</td><td>${m.rain >= 0.1 ? `${m.rain.toFixed(1)} mm` : '–'}</td></tr>`,
        )
        .join('')}</tbody></table>
      <p class="hours-key">${speedUnit()} au décollage. Touche un modèle pour lire toute la fiche avec lui. Là où ils divergent, la prévision est incertaine\u00a0: regarde à nouveau plus tard, et regarde les balises en direct.</p>`;
  }

  function nowBlock(p: Place, d: CardData): string {
    if (!d.stations) return '<div class="skeleton"></div>';
    const best = d.best?.station.id;
    const near = d.stations
      .map((s) => ({ s, km: km(p, s) }))
      .sort((a, b) => Number(best === b.s.id) - Number(best === a.s.id) || a.km - b.km)
      .slice(0, 4);
    if (!near.length)
      return `<p class="empty">Aucune balise en direct à moins de ${fmtKm(20000)}\u00a0: fie-toi à la prévision, et à ce que tu sens au décollage.</p>`;
    return near
      .map(
        ({ s, km: dist }) => `<button type="button" class="card" data-fly-station="${escapeHtml(s.id)}">
      <span class="card-bar" style="background:${COLOR[windVerdict(s, p.ok, p.nok).level]}"></span>
      <span class="card-body"><b>${escapeHtml(s.name)}</b>
        <small>à ${fmtKm(dist * 1000)} · ${fmtM(s.alt)}${p.alt && s.alt ? ` (${s.alt > p.alt ? '+' : '−'}${fmtM(Math.abs(s.alt - p.alt))})` : ''} · ${ago(s.t)}</small>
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
    const compared = COMPARED.map((m) => `${m.name} (${m.by})`).join(', ');
    article.innerHTML = `
      <header class="detail-head">
        <p class="eyebrow" style="color:#d946ef">${p.kind === 'spot' ? 'Fiche de déco · lue sur le relief' : `${KIND[p.kind]} · site officiel FFVL`}</p>
        <h2>${escapeHtml(p.name)}</h2>
        <p class="sub">${[p.city && escapeHtml(p.city), fmtM(p.alt), raw?.possible_usages_text && escapeHtml(raw.possible_usages_text.replace(/;/g, ', '))].filter(Boolean).join(' · ')}</p>
      </header>
      <p class="card-lead">${p.kind === 'spot' ? 'Pourrais-tu décoller de cette pente, et quand\u202f? Le vent prévu à l’heure que tu choisis, face à l’orientation de la pente.' : 'Pourrais-tu décoller ici, et quand\u202f? Le vent prévu à l’heure que tu choisis, face au vent que demande ce décollage.'}</p>
      ${status ? `<p class="note warn">${status}</p>` : ''}
      ${raw?.alert_msg ? `<p class="note warn">${escapeHtml(raw.alert_msg)}</p>` : ''}
      <div id="fly-hour"></div>
      <section id="fly-air"></section>
      <section id="fly-checks"></section>
      <section id="fly-models"></section>
      <section><h3>Les ${term('balises')} en direct à proximité</h3><div class="list">${nowBlock(p, d)}</div></section>
      ${d.history && d.best ? `<section><h3>Mesuré à ${escapeHtml(d.best.station.name)} · dernières 48 h</h3>${chart(d.history, p)}</section>` : ''}
      ${text('Conditions idéales', raw?.ideal_conditions_description)}
      ${text('Mises en garde', raw?.warnings)}
      ${text('Le site', raw?.description)}
      ${text('Règles', [raw?.restrictions, raw?.flying_rules_description].filter(Boolean).join('\n\n'))}
      ${text('Accès', raw?.access_description)}
      ${text('Marche et vol', raw?.hike_and_fly_description)}
      ${p.kind === 'spot' ? '' : `<div class="button-row"><a class="pill" href="https://federation.ffvl.fr/terrain/${p.id}" target="_blank" rel="noopener">Fiche FFVL</a></div>`}
      <p class="credit">${p.kind === 'spot' ? 'L’orientation et la pente du décollage sont lues sur le modèle de terrain, pas vérifiées sur place\u00a0: les obstacles, la neige, l’atterrissage et l’espace aérien, c’est à toi d’en juger.' : 'Site © <a href="https://federation.ffvl.fr" target="_blank" rel="noopener">FFVL</a>, Licence Ouverte 2.0.'}
        Données météo par <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0), modèle ${escapeHtml(state.model.name)} (${escapeHtml(state.model.by)}), maille de ${state.model.mesh}\u00a0: il ne voit ni un couloir ni une brise locale. Comparé avec ${escapeHtml(compared)}\u202f; données de Météo-France sous Licence Ouverte. Les thermiques, leur plafond et la base des nuages sont des estimations de Rimaye à partir des températures du modèle. Vent en direct via <a href="https://winds.mobi" target="_blank" rel="noopener">winds.mobi</a>.
        Vert\u00a0: un vent dans l’axe du décollage sous ${speedOf(LIMITS.brisk)} ${speedUnit()}, rafales sous ${speedOf(LIMITS.gusty)}\u202f; rouge\u00a0: vent arrière, plus de ${speedOf(LIMITS.maxAvg)} ${speedUnit()}, rafales de ${speedOf(LIMITS.maxGust)}, côté sous le vent, pluie ou nuit. Une indication, jamais un feu vert.</p>`;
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
    if (move)
      map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 12.5), duration: 1400, essential: true });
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
    const ground = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'precipitation'];
    const vars = new Set([
      ...ground,
      'temperature_2m',
      'dew_point_2m',
      'cloud_cover',
      'cloud_cover_low',
      'cape',
      'freezing_level_height',
      'shortwave_radiation',
      ...[...AIR_LEVELS, level.hpa].flatMap((hpa) => [
        `wind_speed_${hpa}hPa`,
        `wind_direction_${hpa}hPa`,
        `temperature_${hpa}hPa`,
        `geopotential_height_${hpa}hPa`,
      ]),
    ]);
    const at = {
      latitude: p.lat.toFixed(4),
      longitude: p.lon.toFixed(4),
      elevation: p.alt ? Math.round(p.alt) : undefined,
      ...RANGE,
    };
    openMeteoForecast<Forecast>({ ...at, hourly: [...vars].join(','), models: state.model.id })
      .then((m) => {
        if (token !== state.token) return;
        adoptTimes(timesOf(m.hourly), m.utc_offset_seconds, m.timezone);
        d.hours = toHours(m, level);
        d.air = toAir(m, p.alt);
      })
      .catch((err: unknown) => void (d.meteoError = reason(err)))
      .then(paint);
    // The same ground wind by the models compared, in one answer.
    openMeteoForecast<Forecast>({ ...at, hourly: ground.join(','), models: COMPARED.map((m) => m.id).join(',') })
      .then((m) => {
        d.models = COMPARED.map((model) => ({ model, hours: toHours(m, level, modelSeries(m.hourly, model.id)) }));
      })
      .catch((err: unknown) => void (d.modelsError = reason(err)))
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
      return toast(`Balise indisponible (${reason(err)})`);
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
        <p class="eyebrow">Balise · ${escapeHtml(station.provider)}</p>
        <h2>${escapeHtml(station.name)}</h2>
        <p class="sub">${fmtM(station.alt)} · ${station.t ? `mise à jour ${ago(station.t)}` : 'pas de mesure'}</p>
      </header>
      ${live ? '' : '<p class="note warn">Cette balise n’a rien transmis depuis plus de deux heures.</p>'}
      <dl class="stat-grid">
        <div><dt>Direction</dt><dd>${Number.isFinite(station.dir) ? `${aspectLabel(compass(station.dir))} · ${Math.round(station.dir)}°` : '–'}</dd></div>
        <div><dt>Moyen</dt><dd>${Number.isFinite(station.avg) ? `${kmh(station.avg)} ${speedUnit()}` : '–'}</dd></div>
        <div><dt>Rafales</dt><dd>${Number.isFinite(station.gust) ? `${kmh(station.gust)} ${speedUnit()}` : '–'}</dd></div>
        ${Number.isFinite(station.temp) ? `<div><dt>Température</dt><dd>${temperature(station.temp)}</dd></div>` : ''}
      </dl>
      <section><h3>Historique</h3>
        <div class="seg small" role="group" aria-label="Période">${(
          [
            [24, '24 h'],
            [48, '48 h'],
            [168, '7 jours'],
          ] as const
        )
          .map(([h, label], i) => `<button type="button" data-history="${h}" aria-pressed="${!i}">${label}</button>`)
          .join('')}</div>
        <div id="fly-history"><div class="skeleton"></div></div>
      </section>
      ${
        around.length
          ? `<section><h3>Les décollages qu’elle renseigne</h3><div class="list">${around
              .map(
                ({ p, d }) => `<button type="button" class="card" data-fly-site="${p.id}">
          <span class="card-bar" style="background:${COLOR[windVerdict(reading, p.ok, p.nok).level]}"></span>
          <span class="card-body"><b>${escapeHtml(p.name)}</b><small>à ${fmtKm(d * 1000)} · ${fmtM(p.alt)} · ${needs(p)}</small>
            <span class="facts">${chip(windVerdict(reading, p.ok, p.nok))}</span></span>${rose(p.ok, p.nok, { wind: reading?.dir })}
        </button>`,
              )
              .join('')}</div></section>`
          : ''
      }
      <div class="button-row"><a class="pill" href="https://winds.mobi/stations/${encodeURIComponent(station.id)}" target="_blank" rel="noopener">Ouvrir sur winds.mobi</a></div>
      <p class="credit">Mesure\u00a0: ${escapeHtml(station.provider || 'réseau de la balise')}, via <a href="https://winds.mobi" target="_blank" rel="noopener">winds.mobi</a>.</p>`;
    let period = 0; // the one last asked for: a slower answer for another period is not shown
    const history = async (hours: number): Promise<void> => {
      const el = sheet.querySelector<HTMLElement>('#fly-history');
      const wanted = (): boolean => token === state.token && hours === period;
      period = hours;
      try {
        const rows = (await stationHistory(station.id, hours)).map(toReading).reverse();
        if (el && wanted()) el.innerHTML = chart(rows);
      } catch (err) {
        if (el && wanted()) el.innerHTML = `<p class="empty">Historique indisponible (${escapeHtml(reason(err))}).</p>`;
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
    paintShown();
    $('#wind-card').hidden = !on;
    if (on) {
      loadSites();
      locate();
      refreshStations();
      refreshField();
      paintField();
    } else {
      play(false);
      tip?.remove();
    }
  }

  const HIT = ['wind-stations', 'fly-sites'];
  const featureAt = (pt: { x: number; y: number }): MapGeoJSONFeature | undefined =>
    map.queryRenderedFeatures(tapBox(pt, 10), { layers: HIT.filter((id) => map.getLayer(id)) })[0];
  // Registered before the catalogue's and the planner's click handlers: a station or a site under the finger
  // wins over an itinerary line (they check defaultPrevented).
  map.on('click', async (e) => {
    if (!state.on || e.defaultPrevented) return;
    const f = featureAt(e.point);
    if (f) {
      e.preventDefault();
      if (f.layer.id === 'fly-sites') openPlace(state.sites?.get(Number(f.properties.id)));
      else openStation(String(f.properties.id));
    } else if (readsTaps()) {
      e.preventDefault();
      const ask = ++asks;
      const spot = await spotAt(e.lngLat);
      if (spot && ask === asks) openPlace(spot);
    }
  });
  map.on('mousemove', (e) => {
    const over = featureAt(e.point);
    if (readsTaps()) map.getCanvas().style.cursor = over ? 'pointer' : 'crosshair';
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
        <small class="tip-kind">${escapeHtml(timeLabel())} · ${escapeHtml(levelName(state.level))} · ${escapeHtml(state.model.name)}</small>
        <b><span class="wind-dir" style="transform:rotate(${Math.round(wind.dir + 180)}deg)">↑</span> ${aspectLabel(compass(wind.dir))} ${kmh(wind.avg)} ${speedUnit()}</b>
        ${ground && Number.isFinite(wind.gust) ? `<span class="facts"><span>Rafales ${kmh(wind.gust)} ${speedUnit()}</span></span>` : ''}
        <small class="tip-hint">${ground ? 'Vent du modèle guidé par le relief\u00a0: une estimation' : 'Vent du modèle, en air libre'}</small>`,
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

  // From any view: a take-off by its FFVL number, a station, or any point (`data-fly-spot="lon,lat"`, with
  // `data-fly-name` and the way the slope faces in `data-fly-facing`, read from the terrain when left out).
  document.addEventListener('click', async (e) => {
    const site = closest(e, '[data-fly-site]')?.dataset.flySite;
    if (site) {
      if (!state.sites) await loadSites();
      return openPlace(state.sites?.get(Number(site)), { move: true });
    }
    const station = closest(e, '[data-fly-station]')?.dataset.flyStation;
    if (station) return void openStation(station, { move: true });
    const el = closest(e, '[data-fly-spot]');
    const [lon = NaN, lat = NaN] = (el?.dataset.flySpot ?? '').split(',').map(Number);
    if (!el || !Number.isFinite(lon) || !Number.isFinite(lat)) return;
    const ask = ++asks;
    const spot = await spotAt(new maplibregl.LngLat(lon, lat));
    const facing = Number(el.dataset.flyFacing);
    if (!spot || ask !== asks) return;
    openPlace(
      {
        ...spot,
        name: el.dataset.flyName || spot.name,
        ...(el.dataset.flyFacing && Number.isFinite(facing) ? { ok: 1 << sectorOf(facing), facing } : {}),
      },
      { move: true },
    );
  });
  // In the launch card: an hour or a day of the windgram, the arrows either side of the verdict, a model.
  sheet.addEventListener('click', (e) => {
    const model = closest(e, '[data-fly-model]')?.dataset.flyModel;
    if (model) {
      const select = $<HTMLSelectElement>('#wind-model');
      select.value = model;
      return void select.dispatchEvent(new Event('change'));
    }
    const day = closest(e, '[data-air-day]')?.dataset.airDay;
    const keys =
      day && state.card?.data.hours ? [...state.card.data.hours.keys()].filter((k) => wall(k).startsWith(day)) : [];
    // Another day at the same hour, or early afternoon.
    const clock = (key: string): string => wall(key).slice(11, 13);
    const time =
      closest(e, '[data-time]')?.dataset.time ??
      keys.find((k) => state.time && clock(k) === clock(state.time)) ??
      keys.find((k) => clock(k) === '13');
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
    // Paragliding turns the wind on, and off again on leaving.
    setActive(active, { keepWind = false } = {}) {
      if (active !== state.on && (active || !keepWind)) setOn(active);
      if (!active && state.open) back();
      if (!active) map.getCanvas().style.cursor = '';
      if (active) renderHome();
    },
    find(q) {
      // shortcut: only the sites already loaded (Fly or Wind was on); sync FFVL into /api/places if a search
      // from Explore should find them too.
      if (q.length < 2 || !state.sites) return '';
      const c = map.getCenter();
      const centre = { lon: c.lng, lat: c.lat };
      const named = [...state.sites.values()]
        .filter((p) => siteNamed(q, { name: p.name, city: p.city, uses: p.raw.flying_functions_text }))
        .sort((a, b) => km(a, centre) - km(b, centre))
        .slice(0, 6);
      return named.length
        ? `<h3>Sites de vol <small>FFVL</small></h3>${named
            .map(
              (p) => `<button type="button" class="place-hit" data-fly-site="${p.id}">${ICON.wind}
              <span><b>${escapeHtml(p.name)}</b><small>${escapeHtml([KIND[p.kind], p.city, p.closed && 'fermé'].filter(Boolean).join(' · '))}</small></span>
              ${p.alt ? `<em>${fmtM(p.alt)}</em>` : ''}</button>`,
            )
            .join('')}`
        : '';
    },
    back,
    // Once the map style is in: the layers exist now.
    start: () => setOn(state.on),
  };
}
