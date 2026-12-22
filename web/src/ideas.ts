// Ideas, a tab of its own: "rock climbing, up to 6a, around here", answered with a few places to go and why each
// one fits. Routes come from our server (/api/ideas: Camptocamp's and Skitour's, with the trip reports
// on each), take-offs from FFVL's list (France only) with the wind Open-Meteo forecasts at each. The area is a
// circle dragged on the map, an avalanche warning region tapped on it (EAWS), or a circle around the person.
import { haversine } from './geo.ts';
import type { LngLat } from './geo.ts';
import { DIFFICULTY, difficulty, facts } from './difficulty.ts';
import { MONTHS, scaleOf } from './filters.ts';
import type { Scale } from './filters.ts';
import { LAYER, regionSource } from './avalanche.ts';
import { daySummary, hourVerdict, skyAt, SKY_VARS, sectorLabel, sectorMask, siteKind } from './wind.ts';
import type { DaySummary, Sky, Wind } from './wind.ts';
import { api } from './sites/versant.ts';
import { fetchRegionNames } from './sites/eaws.ts';
import { flyingSites } from './sites/ffvl.ts';
import type { FfvlSite } from './sites/ffvl.ts';
import { openMeteoForecast } from './sites/open-meteo.ts';
import type { Forecast, Series } from './sites/open-meteo.ts';
import { forecastsAt, levelsAt } from './safety.ts';
import { FRESH, bestDay, dayName, daySignals, defaultWhen, freshOuting, outlookLine, whenDates } from './outlook.ts';
import type { Ground, Signals, When } from './outlook.ts';
import {
  $,
  CONDITIONS,
  ICON,
  activityColor,
  closest,
  escapeHtml,
  fitPadding,
  fmtDate,
  fmtKm,
  fmtM,
  onPhone,
  readStored,
  toast,
  writeStored,
} from './ui.ts';
import { speed, speedOf } from './units.ts';
import type { DocCard, DocRef, Place } from './types.ts';
import type { Weather } from './safety.ts';
import { dayOf } from './nights.ts';
import type { Open } from './nights.ts';
import { planTrips, stretch } from './trips.ts';
import type { Trip, TripParts } from './trips.ts';
import type { FilterSpecification, GeoJSONSource, Map as MapLibreMap, Marker } from 'maplibre-gl';
import type { Feature, LineString, Point, Polygon } from 'geojson';

/** Something to do, as the form offers it. */
export interface Activity {
  id: string;
  /** As its chip reads. */
  name: string;
  /** The Camptocamp activities it stands for; none for flying. */
  acts: string[];
  /** What the forecast is judged for. */
  ground: Ground;
  /** The grades the hardest is picked from, easiest first, with the API parameter that filters by them. No
   *  scale: the four steps of difficulty.ts, judged here. */
  scale: Scale | null;
  /** The hardest grade offered first. */
  cap: string;
  fly?: true;
}

const STEPS = DIFFICULTY.slice(1).map((d) => d.label);

function cut(id: string, from: string, to: string): Scale | null {
  const s = scaleOf(id);
  return s ? { param: s.param, values: s.values.slice(s.values.indexOf(from), s.values.indexOf(to) + 1) } : null;
}

export const ACTIVITIES: readonly [Activity, ...Activity[]] = [
  { id: 'hiking', name: 'Randonnée', acts: ['hiking'], ground: 'other', scale: cut('hiking', 'T1', 'T6'), cap: 'T3' },
  {
    id: 'ski',
    name: 'Ski de rando',
    acts: ['skitouring'],
    ground: 'snow',
    scale: cut('ski', '1.1', '5.6'),
    cap: '3.1',
  },
  { id: 'rock', name: 'Escalade', acts: ['rock_climbing'], ground: 'rock', scale: cut('rock', '3a', '8c+'), cap: '6a' },
  {
    id: 'alpine',
    name: 'Alpinisme',
    acts: ['mountain_climbing', 'snow_ice_mixed'],
    ground: 'snow',
    scale: cut('alpine', 'F', 'ED+'),
    cap: 'AD',
  },
  { id: 'ferrata', name: 'Via ferrata', acts: ['via_ferrata'], ground: 'rock', scale: null, cap: DIFFICULTY[2].label },
  { id: 'fly', name: 'Parapente', acts: [], ground: 'other', scale: null, cap: '', fly: true },
  { id: 'snowshoe', name: 'Raquettes', acts: ['snowshoeing'], ground: 'snow', scale: null, cap: DIFFICULTY[2].label },
  {
    id: 'ice',
    name: 'Cascade de glace',
    acts: ['ice_climbing'],
    ground: 'snow',
    scale: null,
    cap: DIFFICULTY[2].label,
  },
  { id: 'mtb', name: 'VTT', acts: ['mountain_biking'], ground: 'other', scale: null, cap: DIFFICULTY[2].label },
];

export const gradesOf = (a: Activity): readonly string[] => a.scale?.values ?? STEPS;

/** Where to look: the middle and how far from it, in metres, and for a region its outline and name. */
export interface Area {
  center: LngLat;
  radius: number;
  rings?: LngLat[][];
  name?: string;
}

/** Inside a ring, by the even-odd rule. */
function inRing([x, y]: LngLat, ring: readonly LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export const inArea = (p: LngLat, a: Area): boolean =>
  a.rings ? a.rings.some((ring) => inRing(p, ring)) : haversine(p, a.center) <= a.radius;

/** The area's bounding box as the API takes it: west, south, east, north. */
export function areaBox(a: Area): string {
  const points = a.rings?.flat() ?? [];
  if (!points.length) {
    const dLat = a.radius / 111_195;
    const dLon = dLat / Math.cos((a.center[1] * Math.PI) / 180);
    points.push([a.center[0] - dLon, a.center[1] - dLat], [a.center[0] + dLon, a.center[1] + dLat]);
  }
  const lons = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)].map((v) => v.toFixed(4)).join();
}

/** A circle on the map, as a polygon of `steps` sides. */
export function circle([lon, lat]: LngLat, radius: number, steps = 72): LngLat[] {
  const dLat = radius / 111_195;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  return Array.from({ length: steps + 1 }, (_, i): LngLat => {
    const t = (2 * Math.PI * i) / steps;
    return [lon + dLon * Math.sin(t), lat + dLat * Math.cos(t)];
  });
}

/** A route as /api/ideas sends it: its card, how well its page is written (0 to 4), and the trip reports on it. */
export interface IdeaDoc extends DocCard {
  rank: number;
  reports: number;
  last_report: string | null;
  last_condition: string | null;
  /** Trip reports done within a month of the month asked; null when no month was asked. */
  in_season: number | null;
}

/** What the person asked for. */
export interface Ask {
  activity: Activity;
  /** The hardest grade wanted, one of the activity's grades. */
  cap: string;
  /** 1 to 12; null for any month. */
  month: number | null;
  area: Area;
  /** YYYY-MM-DD. */
  today: string;
  /** The days asked, YYYY-MM-DD; none for a month. */
  dates?: string[];
  /** More than one: a trip with nights in huts. */
  days?: number;
}

/** One place to go, and what put it where it is in the list. */
export interface Idea {
  key: string;
  at: LngLat;
  doc: IdeaDoc;
  /** Metres from the middle of the area. */
  far: number;
  /** Its grade on the scale asked; '' when its page gives none there. */
  grade: string;
  score: number;
  /** What the day asked looks like there, its best day for a weekend; none for a month. */
  outlook?: Signals;
}

/** A route's grade on an activity's scale: the part of its headline grade ("2.3 · PD+") on it, or the step of
 *  difficulty.ts for an activity with no scale of its own. */
export function gradeOn(doc: Pick<DocCard, 'activities' | 'grade'>, a: Activity): string {
  if (a.scale)
    return (
      doc.grade
        ?.split(' · ')
        .find((g) => a.scale?.values.includes(g.trim()))
        ?.trim() ?? ''
    );
  return STEPS[difficulty(doc.activities[0], doc.grade) - 1] ?? '';
}

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / DAY_MS;

/** The routes inside the area and within the grade asked, the most worth suggesting first. What counts, and
 *  nothing else: a grade near the one asked (someone asking for 6a wants to climb 6a, not 3a), how many trip
 *  reports, how many from around the month asked, how recent the latest is, a track to follow, how well the
 *  page is written, how near the middle of the area. A route with no grade on the scale comes last of its kind. */
export function rankIdeas(docs: readonly IdeaDoc[], ask: Ask): Idea[] {
  const grades = gradesOf(ask.activity);
  const capAt = grades.indexOf(ask.cap);
  // One full grade, as far as the scale goes: six steps of 6a, 6a+, 6b... three of PD-, PD, PD+.
  const span = Math.max(1, grades.length / 6);
  return docs
    .flatMap((doc): Idea[] => {
      const at: LngLat = [doc.lon, doc.lat];
      const grade = gradeOn(doc, ask.activity);
      const g = grades.indexOf(grade);
      if (!inArea(at, ask.area) || g > capAt) return [];
      const far = haversine(at, ask.area.center);
      const ago = doc.last_report ? daysBetween(doc.last_report, ask.today) : Infinity;
      const season = ask.month && doc.in_season != null ? doc.in_season : null;
      const score =
        Math.max(0, 1 - (capAt - g) / span) +
        0.6 * Math.log2(1 + doc.reports) +
        (season ? 1.5 * Math.min(1, season / 3) : 0) -
        (season === 0 && doc.reports >= 3 ? 0.8 : 0) +
        (ago <= 365 ? 1 : ago <= 3 * 365 ? 0.4 : 0) +
        (doc.has_line ? 0.5 : 0) +
        0.25 * doc.rank +
        (1 - Math.min(1, far / ask.area.radius));
      return [{ key: `${doc.source}/${doc.id}`, at, doc, far, grade, score }];
    })
    .sort((a, b) => Number(!a.grade) - Number(!b.grade) || b.score - a.score);
}

/** Why too little is known to judge a route, in a sentence; '' when enough is. */
export function thinNote(idea: Idea): string {
  if (!idea.grade)
    return 'Sa page ne donne pas de cotation sur cette échelle\u00a0: vérifie sa difficulté avant d’y aller.';
  if (idea.doc.rank <= 1) return 'Sa page en dit très peu\u00a0: lis-la, et cherche d’autres sources avant d’y aller.';
  if (!idea.doc.reports && !idea.doc.has_line)
    // The season note above has already said nobody reported on it.
    return 'Pas de trace à suivre non plus\u00a0: on en sait peu sur cet itinéraire.';
  return '';
}

/** What the trip reports on a route say of the month asked, in a sentence. */
export function seasonNote(doc: IdeaDoc, month: number | null): string {
  const n = doc.reports;
  const name = month ? (MONTHS[month - 1]?.[1] ?? '') : '';
  const k = doc.in_season ?? 0;
  if (!n) return 'Personne n’y a encore raconté de sortie, ni sur Camptocamp ni sur Skitour.';
  if (!name) return n === 1 ? 'Une sortie racontée.' : `${n} sorties racontées.`;
  if (n === 1)
    return k
      ? `Sa seule sortie racontée a eu lieu vers ${name}.`
      : `Sa seule sortie racontée a eu lieu à une autre période de l’année.`;
  if (k === n) return `Ses ${n} sorties racontées ont toutes eu lieu vers ${name}.`;
  if (k) return `${k} de ses ${n} sorties racontées ${k === 1 ? 'a' : 'ont'} eu lieu vers ${name}.`;
  return `Aucune de ses ${n} sorties racontées n’a eu lieu vers ${name}.`;
}

/** How many of the best routes get a forecast: one Open-Meteo call. */
export const POOL = 40;

/** The ranking with the day asked taken in: the POOL best routes, each with its forecast (`weather`, in the same
 *  order) and today's avalanche danger (`levels`), and the freshest outing on it or nearby among `docs`, go up or
 *  down by how good their best day looks (outlook.ts); the rest follow as they were. */
export function withOutlook(
  ranked: readonly Idea[],
  docs: readonly IdeaDoc[],
  ask: Ask,
  weather: readonly (Weather | null)[],
  levels: readonly (number | null)[],
): Idea[] {
  const dates = ask.dates ?? [];
  if (!dates.length) return [...ranked];
  const judged = ranked.slice(0, POOL).map((p, i): Idea => {
    const outing = freshOuting(p.doc, docs, ask.today);
    const days = daySignals(weather[i] ?? null, dates, ask.today).map((d): Signals => ({
      ...d,
      danger: levels[i] ?? null,
      outing,
    }));
    const best = bestDay(days, ask.activity.ground);
    return { ...p, outlook: days[best.at], score: p.score + best.score };
  });
  judged.sort((a, b) => Number(!a.grade) - Number(!b.grade) || b.score - a.score);
  return [...judged, ...ranked.slice(POOL)];
}

/** The next pick to show: the best not seen yet, a kilometre or more from those on screen, so that five picks
 *  are five places to go rather than five lines of one crag. Undefined when none is left. */
export function nextPick<T extends { key: string; at: LngLat }>(
  ranked: readonly T[],
  shown: readonly T[],
  seen: ReadonlySet<string>,
  apart = 1000,
): T | undefined {
  const fresh = ranked.filter((p) => !seen.has(p.key));
  return fresh.find((p) => shown.every((s) => haversine(s.at, p.at) >= apart)) ?? fresh[0];
}

// ---- Flying ----

/** An official take-off, as far as ranking it goes: the wind sectors it takes and must avoid. */
export interface Takeoff {
  id: number;
  name: string;
  city: string;
  at: LngLat;
  alt: number;
  ok: number;
  nok: number;
}

const titleCase = (s: string): string => s.toLowerCase().replace(/(^|[\s'’-])\p{L}/gu, (c) => c.toUpperCase());

// shortcut: the few lines of fly.ts's toSite this needs, copied: fly.ts keeps its own private; import its export
// once fly.ts gives one.
/** A take-off from FFVL's list, null for a landing, a training slope, a closed site or one with no position. */
export function takeoffOf(s: FfvlSite): Takeoff | null {
  const closed = s.status === 'interdit' || s.status === 'non_praticable_temporaire';
  if (closed || siteKind(s.flying_functions_text) !== 'takeoff') return null;
  if (typeof s.latitude !== 'number' || typeof s.longitude !== 'number') return null;
  const ok = sectorMask(s.wind_orientations_ok);
  return {
    id: s.suid,
    name: titleCase(s.toponym ?? 'Décollage'),
    city: titleCase(s.city ?? ''),
    at: [s.longitude, s.latitude],
    alt: s.altitude ?? 0,
    ok,
    nok: sectorMask(s.wind_orientations_nok) & ~ok,
  };
}

/** The hours worth flying, as for the launch cards of Fly. */
const FLY_HOURS = [8, 19] as const;

/** The forecast hours of one day at a take-off, from `from` o'clock on, within the hours worth flying. */
export function windHours(hourly: Series, date: string, from = 0): (Wind & Sky & { h: number })[] {
  const num = (k: string, i: number): number => {
    const v = hourly[k]?.[i];
    return typeof v === 'number' ? v : NaN;
  };
  return (hourly.time ?? []).flatMap((t, i) => {
    const key = String(t);
    const h = Number(key.slice(11, 13));
    if (key.slice(0, 10) !== date || h < Math.max(from, FLY_HOURS[0]) || h > FLY_HOURS[1]) return [];
    return [
      {
        h,
        dir: num('wind_direction_10m', i),
        avg: num('wind_speed_10m', i),
        gust: num('wind_gusts_10m', i),
        ...skyAt(hourly, i),
      },
    ];
  });
}

/** A take-off picked for the day, with the wind the forecast gives it. */
export interface FlyIdea {
  key: string;
  at: LngLat;
  site: Takeoff;
  far: number;
  /** null: no forecast hour left for that day. */
  day: DaySummary | null;
  score: number;
}

const LEVEL_SCORE = { good: 3, ok: 1, bad: 0, unknown: -1 } as const;

/** The take-offs of the area, those whose forecast wind fits the longest first, then the nearest. Wind alone,
 *  as Fly judges it: its direction against the sectors the site takes, its strength and its gusts. */
export function rankTakeoffs(
  sites: readonly Takeoff[],
  days: ReadonlyMap<number, DaySummary | null>,
  area: Area,
): FlyIdea[] {
  return sites
    .flatMap((site): FlyIdea[] => {
      if (!inArea(site.at, area)) return [];
      const day = days.get(site.id) ?? null;
      const far = haversine(site.at, area.center);
      const hours = day?.flyable.reduce((n, [a, b]) => n + b - a + 1, 0) ?? 0;
      const score = LEVEL_SCORE[day?.level ?? 'unknown'] + hours / 4 - Math.min(1, far / area.radius);
      return [{ key: `ffvl/${site.id}`, at: site.at, site, far, day, score }];
    })
    .sort((a, b) => b.score - a.score);
}

/** What the forecast says of a take-off's day, in a sentence. */
export function whyTakeoff(p: FlyIdea, when: string): string {
  const d = p.day;
  if (!d) return `Il ne reste aucune heure de prévision ${when} entre ${FLY_HOURS[0]} et ${FLY_HOURS[1]} h.`;
  const wind = `${speedOf(d.min)} à ${speed(d.max)}, rafales à ${speedOf(d.gust)}`;
  if (d.level === 'good')
    return `Le vent prévu lui convient ${when} ${d.flyable.map(([a, b]) => `${a}–${b + 1} h`).join(', ')}\u00a0: ${wind}.`;
  if (d.level === 'ok') return `Le vent prévu est limite ici ${when} (${d.label.toLowerCase()})\u00a0: ${wind}.`;
  return `Le vent prévu ne lui convient pas ${when} (${d.label.toLowerCase()})\u00a0: ${wind}.`;
}

// ---- The feature ----

/** What Ideas needs from the rest of the app. */
export interface IdeasOptions {
  /** Opens a route on its own page. */
  open: (doc: DocRef) => void;
  /** Hands a pick to Plan, as where the day goes. */
  planTo: (place: { name: string; lon: number; lat: number }) => void;
  /** Shows a take-off in Fly. */
  showFly: (at: LngLat) => void;
  /** Opens a hut on its own page. */
  openPlace: (p: Place) => void;
}

export interface Ideas {
  /** The Ideas tab on screen or not: the area and the picks are on the map only while it is. The first time, it
   *  asks at once, around the middle of the map, so the tab opens on ideas rather than on a form. */
  setActive(on: boolean): void;
}

type Where = 'circle' | 'region' | 'me';

/** What the form remembers on this device. */
interface Stored {
  act: string;
  caps: Record<string, string>;
  km: number;
  days: number;
}

const STORE = 'versant.ideas';
const SHOWN = 5;
const KM = [1, 50] as const;
const REGIONS = 'ideas-regions';
const AREA = 'ideas-area';
const TRIP = 'ideas-trip';
// The activities a trip with nights in huts is asked for, and its longest.
const TRIPS = new Set(['ski', 'hiking', 'alpine', 'snowshoe']);
const MAX_DAYS = 5;
// A trip's days, one colour each, on the map and in its card.
const DAY_COLORS = ['#3d7bff', '#f08c00', '#2f9e44', '#ae3ec9', '#e03131'];
const dayColor = (i: number): string => DAY_COLORS[i % DAY_COLORS.length] ?? '#3d7bff';
// What a night in a hut is in the month asked, after "En mars : ".
const NIGHT_WORDS: Record<Open, string> = {
  kept: 'gardé',
  room: 'non gardé, un local reste ouvert',
  open: 'ouvert, gardiennage non précisé',
  free: 'ouvert, sans gardien',
  key: 'fermé à clé, la clé est dans la vallée',
  closed: 'fermé',
  unknown: 'ouverture non précisée, appelle avant',
};

/** How far along its track a range input's thumb is, for the track's filled part. */
function track(input: HTMLInputElement): void {
  const [min, max, v] = [Number(input.min), Number(input.max), Number(input.value)];
  input.style.setProperty('--at', `${max > min ? ((v - min) / (max - min)) * 100 : 0}%`);
}

export function createIdeas(map: MapLibreMap, { open, planTo, showFly, openPlace }: IdeasOptions): Ideas {
  const root = $('#ideas');
  const capInput = $<HTMLInputElement>('#ideas-cap');
  const monthSelect = $<HTMLSelectElement>('#ideas-month');
  const radiusInput = $<HTMLInputElement>('#ideas-km');
  const picksEl = $('#ideas-picks');
  // shortcut: the climb chips and the radius keep their metric steps, written in feet and miles for imperial
  // readers (1 640 ft, 31 mi), round imperial steps if those readers find them odd.
  for (const b of root.querySelectorAll<HTMLElement>('[data-up]'))
    if (b.dataset.up) b.textContent = fmtM(+b.dataset.up);

  const stored = readStored<Partial<Stored>>(STORE, {});
  const caps: Record<string, string> = { ...stored.caps };
  let activity = ACTIVITIES.find((a) => a.id === stored.act) ?? ACTIVITIES[0];
  // Nothing chosen yet on this device: the first ask is for the season's activity.
  let chosen = activity.id === stored.act;
  let where: Where = 'circle';
  let center: LngLat | null = null;
  let km = stored.km ? Math.min(KM[1], Math.max(KM[0], Math.round(stored.km))) : 0;
  let days = Math.min(MAX_DAYS, Math.max(1, Math.round(stored.days ?? 1)));
  const daysOf = (a: Activity): number => (TRIPS.has(a.id) ? days : 1);
  // The trip drawn on the map: the one under the pointer, else the one last shown, else the first.
  let hotKey: string | null = null;
  let litTrip: string | null = null;
  // Most ascent in metres, '' for any.
  let up = '';
  // The day asked; "month" plans for a month, with no forecast.
  let when: When | 'month' = defaultWhen(new Date());
  // The handle's side of the circle: where it was last let go.
  let bearing = 90;
  let region: (Area & { id: string }) | null = null;
  let hovered: string | number | null = null;
  let sizing = false;
  let active = false;
  let asked = false;
  let asking: AbortController | undefined;
  let ranked: (Idea | FlyIdea | Trip)[] = [];
  let shown: (Idea | FlyIdea | Trip)[] = [];
  const seen = new Set<string>();
  let lastAsk: Ask | null = null;
  let failed = '';
  let pins: Marker[] = [];
  let mid: Marker | null = null;
  let handle: Marker | null = null;
  let names: Promise<Record<string, string>> | null = null;
  let sites: Promise<Takeoff[]> | null = null;
  const covers = new Map<string, string | null>();
  // The cards already on screen: only a new one comes in with a fade.
  let drawn = new Set<string>();

  function defaultActivity(): Activity {
    const winter = document.body.dataset.season === 'winter';
    return ACTIVITIES.find((a) => a.id === (winter ? 'ski' : 'hiking')) ?? ACTIVITIES[0];
  }

  const save = (): void => void writeStored(STORE, { act: activity.id, caps, km, days } satisfies Stored);
  const today = (): string => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const capOf = (a: Activity): string => {
    const kept = caps[a.id];
    return kept && gradesOf(a).includes(kept) ? kept : a.cap;
  };

  // ---- The question ----

  $('#ideas-act').innerHTML = ACTIVITIES.map(
    (a) =>
      `<button type="button" data-act="${a.id}" aria-pressed="false" style="--c:${activityColor(a.fly ? 'paragliding' : a.acts[0])}"><i></i>${escapeHtml(a.name)}</button>`,
  ).join('');
  monthSelect.innerHTML =
    '<option value="">toute l’année</option>' +
    MONTHS.map(([, label], i) => `<option value="${i + 1}">${escapeHtml(label)}</option>`).join('');
  monthSelect.value = String(new Date().getMonth() + 1);

  const press = (selector: string, on: (b: HTMLElement) => boolean): void => {
    for (const b of root.querySelectorAll<HTMLElement>(selector)) b.setAttribute('aria-pressed', String(on(b)));
  };

  /** The folded settings, as one line. */
  function summarize(): void {
    const around =
      where === 'region'
        ? region
          ? (region.name ?? '')
          : 'choisis une région'
        : `à moins de ${fmtKm(km * 1000)}${where === 'me' ? ' de toi' : ''}`;
    const parts = activity.fly
      ? [around]
      : [
          `Jusqu’à ${$('#ideas-cap-value').textContent ?? ''}`,
          when === 'month' ? (monthSelect.selectedOptions[0]?.textContent ?? '') : '',
          daysOf(activity) > 1
            ? `${days} jours, nuits en refuge`
            : up
              ? `${fmtM(Number(up))} de dénivelé au plus`
              : 'dénivelé indifférent',
          around,
        ];
    $('#ideas-summary').textContent = parts.filter(Boolean).join(' · ');
  }

  function showCap(): void {
    $('#ideas-cap-value').textContent = gradesOf(activity)[Number(capInput.value)] ?? '';
    track(capInput);
    summarize();
  }

  function showKm(): void {
    $('#ideas-km-value').textContent = fmtKm(km * 1000);
    track(radiusInput);
    summarize();
  }

  function renderForm(): void {
    press('[data-act]', (b) => b.dataset.act === activity.id);
    const grades = gradesOf(activity);
    capInput.max = String(grades.length - 1);
    capInput.value = String(grades.indexOf(capOf(activity)));
    showCap();
    $('#ideas-cap-row').hidden = $('#ideas-up-row').hidden = !!activity.fly;
    // Flying is judged on the forecast wind alone: no month without one.
    if (activity.fly && when === 'month') when = defaultWhen(new Date());
    $('#ideas-month-row').hidden = when !== 'month';
    press('[data-when]', (b) => b.dataset.when === when);
    for (const b of root.querySelectorAll<HTMLElement>('[data-when="month"]')) b.hidden = !!activity.fly;
    // A trip's days are each one route's share: the ascent asked of a day out does not apply.
    if (daysOf(activity) > 1) $('#ideas-up-row').hidden = true;
    $('#ideas-days-row').hidden = !TRIPS.has(activity.id);
    press('[data-days]', (b) => b.dataset.days === String(days));
    press('[data-up]', (b) => b.dataset.up === up);
    press('[data-where]', (b) => b.dataset.where === where);
    radiusInput.value = String(km);
    showKm();
    $('#ideas-circle-row').hidden = where === 'region';
    $('#ideas-circle-row small').textContent =
      where === 'me'
        ? 'Autour de toi. Appuie sur la carte pour déplacer le cercle, fais glisser son bord pour changer sa taille.'
        : 'Appuie sur la carte pour déplacer le cercle, fais glisser son bord pour changer sa taille.';
    $('#ideas-region-row').innerHTML =
      where !== 'region'
        ? ''
        : region
          ? `Région\u00a0: <b>${escapeHtml(region.name ?? '')}</b>. Appuie sur une autre région de la carte pour en changer.`
          : 'Appuie sur une région de la carte\u00a0: ce sont les régions des bulletins d’avalanche, à peu près un massif chacune.';
    $('#ideas-region-row').hidden = where !== 'region';
  }

  function area(): Area | null {
    if (where === 'region') return region;
    return center ? { center, radius: km * 1000 } : null;
  }

  // ---- The area on the map ----

  const accent = (): string =>
    getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#3d7bff';

  function addLayers(): void {
    map.addSource(AREA, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({
      id: `${AREA}-fill`,
      type: 'fill',
      source: AREA,
      paint: { 'fill-color': accent(), 'fill-opacity': 0.1 },
    });
    map.addLayer({
      id: `${AREA}-line`,
      type: 'line',
      source: AREA,
      paint: { 'line-color': accent(), 'line-width': 2, 'line-dasharray': [2, 1.5] },
    });
    map.addSource(TRIP, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    const lines: FilterSpecification = ['==', ['geometry-type'], 'LineString'];
    const round = { 'line-join': 'round', 'line-cap': 'round' } as const;
    map.addLayer({
      id: `${TRIP}-casing`,
      type: 'line',
      source: TRIP,
      filter: lines,
      layout: round,
      paint: { 'line-color': '#ffffff', 'line-width': 7, 'line-opacity': 0.8 },
    });
    map.addLayer({
      id: `${TRIP}-line`,
      type: 'line',
      source: TRIP,
      filter: lines,
      layout: round,
      paint: { 'line-color': ['get', 'color'], 'line-width': 4 },
    });
    map.addLayer({
      id: `${TRIP}-huts`,
      type: 'circle',
      source: TRIP,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 6,
        'circle-color': '#ffffff',
        'circle-stroke-color': ['get', 'color'],
        'circle-stroke-width': 3,
      },
    });
    map.addSource(REGIONS, regionSource());
    // Regions change every autumn and the tiles keep the old ones: only those in force today.
    const day = today();
    const inForce: FilterSpecification = [
      'all',
      ['any', ['!', ['has', 'start_date']], ['<=', ['get', 'start_date'], day]],
      ['any', ['!', ['has', 'end_date']], ['>', ['get', 'end_date'], day]],
    ];
    map.addLayer({
      id: `${REGIONS}-fill`,
      type: 'fill',
      source: REGIONS,
      'source-layer': LAYER,
      filter: inForce,
      layout: { visibility: 'none' },
      paint: {
        'fill-color': accent(),
        'fill-opacity': [
          'case',
          ['boolean', ['feature-state', 'picked'], false],
          0.28,
          ['boolean', ['feature-state', 'hover'], false],
          0.14,
          0.02,
        ],
      },
    });
    map.addLayer({
      id: `${REGIONS}-line`,
      type: 'line',
      source: REGIONS,
      'source-layer': LAYER,
      filter: inForce,
      layout: { visibility: 'none' },
      paint: { 'line-color': '#ffffff', 'line-opacity': 0.7, 'line-width': 1 },
    });
    drawArea();
  }

  function marker(className: string, html: string, at: LngLat, draggable = false): Marker {
    const el = document.createElement('div');
    el.className = className;
    el.innerHTML = html;
    // A click on a marker, or the one that ends its drag, is not a tap on the map that moves the circle.
    el.addEventListener('click', (e) => e.stopPropagation());
    return new maplibregl.Marker({ element: el, draggable, opacityWhenCovered: '1' }).setLngLat(at).addTo(map);
  }

  const handleAt = (c: LngLat): LngLat => {
    const dLat = (km * 1000) / 111_195;
    const t = (bearing * Math.PI) / 180;
    return [c[0] + (dLat * Math.sin(t)) / Math.cos((c[1] * Math.PI) / 180), c[1] + dLat * Math.cos(t)];
  };

  function drawArea(): void {
    if (!map.getSource(AREA)) return;
    const visibility = active && where === 'region' ? 'visible' : 'none';
    for (const id of [`${REGIONS}-fill`, `${REGIONS}-line`]) map.setLayoutProperty(id, 'visibility', visibility);
    const ring = active && where !== 'region' && center ? circle(center, km * 1000) : null;
    const shape: Feature<Polygon>[] = ring
      ? [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }]
      : [];
    map.getSource<GeoJSONSource>(AREA)?.setData({ type: 'FeatureCollection', features: shape });
    if (!ring || !center) {
      mid?.remove();
      handle?.remove();
      mid = handle = null;
      return;
    }
    if (!mid) {
      mid = marker('ideas-mid', '', center, true);
      mid.on('drag', () => {
        center = mid?.getLngLat().toArray() ?? center;
        drawArea();
      });
      mid.on('dragend', () => void ask());
      handle = marker('ideas-handle', '<b></b>', handleAt(center), true);
      handle.on('dragstart', () => (sizing = true));
      handle.on('drag', () => {
        const at = handle?.getLngLat().toArray();
        if (!at || !center) return;
        km = Math.round(Math.min(KM[1], Math.max(KM[0], haversine(center, at) / 1000)));
        bearing =
          (Math.atan2((at[0] - center[0]) * Math.cos((center[1] * Math.PI) / 180), at[1] - center[1]) * 180) / Math.PI;
        radiusInput.value = String(km);
        showKm();
        drawArea();
      });
      handle.on('dragend', () => {
        sizing = false;
        save();
        drawArea();
        void ask();
      });
    }
    mid.setLngLat(center);
    // While it is dragged the handle stays under the finger; it snaps onto the circle once let go.
    if (!sizing) handle?.setLngLat(handleAt(center));
    const label = handle?.getElement().querySelector('b');
    if (label) label.textContent = fmtKm(km * 1000);
  }

  /** A first circle fits the map: about a third of the way to its edge. */
  function startCircle(): void {
    center ??= map.getCenter().toArray();
    if (!km) {
      const bounds = map.getBounds();
      const half = haversine(center, [bounds.getEast(), center[1]]) / 1000;
      // A phone's map is narrow: under 5 km a first ask often finds nothing.
      km = Math.round(Math.min(20, Math.max(5, half / 2.5)));
    }
  }

  // ---- Regions ----

  function pickRegion(id: string): void {
    // A region spans several tiles: its outline is what they hold of it, enough to know what lies inside.
    // shortcut: only the tiles loaded, so a region running far out of view is cut at the edge of the map; ask the
    // server for EAWS's region outlines if that bites.
    const pieces = map.querySourceFeatures(REGIONS, { sourceLayer: LAYER, filter: ['==', ['get', 'id'], id] });
    const rings = pieces.flatMap((f): LngLat[][] => {
      const g = f.geometry;
      if (g.type === 'Polygon') return g.coordinates.slice(0, 1) as LngLat[][];
      if (g.type === 'MultiPolygon') return g.coordinates.map((p) => p[0] as LngLat[]);
      return [];
    });
    const points = rings.flat();
    if (!points.length) return;
    const lons = points.map((p) => p[0]);
    const lats = points.map((p) => p[1]);
    const middle: LngLat = [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
    const radius = Math.max(...points.map((p) => haversine(middle, p)));
    if (region) map.setFeatureState({ source: REGIONS, sourceLayer: LAYER, id: region.id }, { picked: false });
    map.setFeatureState({ source: REGIONS, sourceLayer: LAYER, id }, { picked: true });
    region = { id, center: middle, radius, rings, name: id };
    names ??= fetchRegionNames().catch(() => ({}));
    void names.then((n) => {
      if (region?.id !== id) return;
      region.name = n[id] ?? id;
      renderForm();
      if (lastAsk) render();
    });
    renderForm();
    // On a phone the sheet covers half the map: bring the whole region, and its picks, above it.
    frame();
    void ask();
  }

  map.once('style.load', addLayers);
  map.on('mousemove', `${REGIONS}-fill`, (e) => {
    const id = e.features?.[0]?.id ?? null;
    if (id === hovered) return;
    if (hovered !== null) map.setFeatureState({ source: REGIONS, sourceLayer: LAYER, id: hovered }, { hover: false });
    hovered = id;
    if (id !== null) map.setFeatureState({ source: REGIONS, sourceLayer: LAYER, id }, { hover: true });
    map.getCanvas().style.cursor = 'pointer';
  });
  map.on('mouseleave', `${REGIONS}-fill`, () => {
    if (hovered !== null) map.setFeatureState({ source: REGIONS, sourceLayer: LAYER, id: hovered }, { hover: false });
    hovered = null;
    map.getCanvas().style.cursor = '';
  });
  map.on('click', (e) => {
    if (!active || e.defaultPrevented) return;
    if (where === 'region') {
      const [hit] = map.queryRenderedFeatures(e.point, { layers: [`${REGIONS}-fill`] });
      if (hit?.id != null) pickRegion(String(hit.id));
    } else {
      where = 'circle';
      center = e.lngLat.toArray();
      drawArea();
      void ask();
    }
  });

  // ---- Asking ----

  function askNow(): Ask | null {
    const a = area();
    if (!a) return null;
    const dates = when === 'month' ? [] : whenDates(when, new Date());
    const month = dates[0] ? Number(dates[0].slice(5, 7)) : monthSelect.value ? Number(monthSelect.value) : null;
    return { activity, cap: capOf(activity), month, area: a, today: today(), dates, days: daysOf(activity) };
  }

  async function ask(): Promise<void> {
    asking?.abort();
    const q = askNow();
    lastAsk = q;
    ranked = [];
    shown = [];
    seen.clear();
    failed = '';
    litTrip = null;
    if (!q) return render();
    const mine = (asking = new AbortController());
    asked = true;
    render(true);
    try {
      ranked = q.activity.fly
        ? await takeoffsFor(q, mine.signal)
        : (q.days ?? 1) > 1
          ? await tripsFor(q, mine.signal)
          : await routesFor(q, mine.signal);
    } catch (err) {
      if (mine.signal.aborted) return;
      failed = err instanceof Error ? err.message : String(err);
    }
    if (asking !== mine) return;
    asking = undefined;
    while (shown.length < SHOWN) {
      const pick = nextPick(ranked, shown, seen);
      if (!pick) break;
      shown.push(pick);
      seen.add(pick.key);
    }
    render();
    void askCovers();
  }

  async function routesFor(q: Ask, signal: AbortSignal): Promise<Idea[]> {
    const s = q.activity.scale;
    const docs = await api<IdeaDoc[]>(
      '/api/ideas',
      {
        bbox: areaBox(q.area),
        act: q.activity.acts.join(','),
        month: q.month ? MONTHS[q.month - 1]?.[0] : undefined,
        dmax: up,
        ...(s ? { [s.param]: q.cap } : {}),
      },
      signal,
    );
    const ranked = rankIdeas(docs, q);
    if (!q.dates?.length) return ranked;
    const pool = ranked.slice(0, POOL);
    const [weather, levels] = await Promise.all([
      forecastsAt(pool.map((p) => ({ lat: p.at[1], lon: p.at[0], alt: p.doc.elevation_max }))),
      q.activity.ground === 'snow' ? levelsAt(pool.map((p) => p.at)).catch(() => []) : [],
    ]);
    return withOutlook(ranked, docs, q, weather, levels);
  }

  async function tripsFor(q: Ask, signal: AbortSignal): Promise<Trip[]> {
    const s = q.activity.scale;
    const parts = await api<TripParts>(
      '/api/trips',
      {
        bbox: areaBox(q.area),
        act: q.activity.acts.join(','),
        ...(s ? { [s.param]: q.cap } : {}),
      },
      signal,
    );
    // The huts are judged on the first day asked, or in the middle of the month asked.
    const first = q.dates?.[0];
    const day = first ? dayOf(new Date(`${first}T12:00:00`)) : q.month ? q.month * 100 + 15 : dayOf(new Date());
    return planTrips(parts, q.days ?? 2, day, (s) => inArea([s.lon, s.lat], q.area));
  }

  async function takeoffsFor(q: Ask, signal: AbortSignal): Promise<FlyIdea[]> {
    sites ??= flyingSites()
      .then((all) => all.flatMap((s) => takeoffOf(s) ?? []))
      .catch((err: unknown) => {
        sites = null;
        throw err;
      });
    const inside = (await sites)
      .filter((s) => inArea(s.at, q.area))
      .sort((a, b) => haversine(a.at, q.area.center) - haversine(b.at, q.area.center))
      // shortcut: the 15 take-offs nearest the middle get a forecast, one Open-Meteo call; ask in batches if
      // people draw circles over whole ranges.
      .slice(0, 15);
    if (!inside.length || signal.aborted) return [];
    const dates = q.dates?.length ? q.dates : [q.today];
    const answer = await openMeteoForecast<Forecast | Forecast[]>(
      {
        latitude: inside.map((s) => s.at[1].toFixed(4)).join(','),
        longitude: inside.map((s) => s.at[0].toFixed(4)).join(','),
        elevation: inside.map((s) => Math.round(s.alt)).join(','),
        hourly: `wind_speed_10m,wind_direction_10m,wind_gusts_10m,${SKY_VARS}`,
        forecast_days: 7,
      },
      15000,
    );
    const forecasts = Array.isArray(answer) ? answer : [answer];
    const days = new Map<number, DaySummary | null>();
    flyDays.clear();
    inside.forEach((site, i) => {
      const f = forecasts[i];
      if (!f) return;
      // The take-off's own clock: the hour there now, for what is left of today. Of a weekend, the day with the
      // most flyable hours.
      const now = new Date(Date.now() + f.utc_offset_seconds * 1000).toISOString();
      const judged = dates.map((date) => {
        const day = daySummary(
          windHours(f.hourly, date, date === now.slice(0, 10) ? Number(now.slice(11, 13)) : 0),
          site.ok,
          site.nok,
          (r) => hourVerdict(r, site.alt, site.ok, site.nok),
        );
        const hours = day?.flyable.reduce((n, [a, b]) => n + b - a + 1, 0) ?? 0;
        return { date, day, score: LEVEL_SCORE[day?.level ?? 'unknown'] + hours / 4 };
      });
      const best = judged.reduce((a, b) => (b.score > a.score ? b : a));
      days.set(site.id, best.day);
      flyDays.set(site.id, best.date);
    });
    return rankTakeoffs(inside, days, q.area);
  }

  /** The photos of the picks shown, for the Camptocamp routes that have none on their card yet. */
  async function askCovers(): Promise<void> {
    const todo = shown.flatMap((p) =>
      'doc' in p && p.doc.source === 'c2c' && !p.doc.photo && !covers.has(p.key) ? [p] : [],
    );
    if (!todo.length) return;
    const found = await api<Record<string, string | null>>('/api/covers', {
      kind: 'route',
      ids: todo.map((p) => p.doc.id).join(','),
    }).catch(() => ({}) as Record<string, string | null>);
    for (const p of todo) {
      const photo = found[String(p.doc.id)];
      if (photo === undefined) continue;
      covers.set(p.key, photo);
      const card = picksEl.querySelector(`[data-key="${CSS.escape(p.key)}"]`);
      if (photo && card && !card.querySelector('.ideas-photo'))
        card.insertAdjacentHTML(
          'afterbegin',
          `<img class="ideas-photo" src="${escapeHtml(photo)}" alt="" loading="lazy">`,
        );
    }
  }

  // ---- The picks ----

  // The day each take-off was judged for.
  const flyDays = new Map<number, string>();
  const dayWord = (date: string | undefined): string => (date ? dayName(date, today()) : 'aujourd’hui');

  /** A pick's card. The whole card is its title's button (`opens` says what it does); Plan and Another sit above. */
  function card(key: string, n: number, photo: string | null, title: string, opens: string, body: string): string {
    return `<article class="ideas-pick${drawn.has(key) ? '' : ' fresh'}" data-key="${escapeHtml(key)}" style="--i:${n - 1}">
      ${photo ? `<img class="ideas-photo" src="${escapeHtml(photo)}" alt="" loading="lazy">` : ''}
      <button type="button" class="ideas-open" ${opens}><i class="ideas-n">${n}</i><b>${escapeHtml(title)}</b>${ICON.chevronR}</button>
      ${body}
      <div class="ideas-actions">
        <button type="button" data-plan>${ICON.plan}Préparer la sortie</button>
        <button type="button" data-another>${ICON.shuffle}Une autre</button>
      </div>
    </article>`;
  }

  function routeCard(p: Idea, n: number, q: Ask): string {
    const { doc } = p;
    const cond = CONDITIONS[doc.last_condition ?? ''];
    const told = p.outlook?.outing && !p.outlook.outing.near;
    const meta = [
      doc.last_report && !told
        ? `Dernière sortie le ${fmtDate(doc.last_report)}${cond ? `, conditions ${cond.label.toLowerCase()}` : ''}`
        : '',
      q.area.name ? '' : `à ${fmtKm(p.far)} du centre`,
    ]
      .filter(Boolean)
      .join(' · ');
    const thin = thinNote(p);
    return card(
      p.key,
      n,
      doc.photo ?? covers.get(p.key) ?? null,
      doc.title,
      'data-open',
      `<span class="facts">${facts(doc)}</span>
      <p class="ideas-why">${escapeHtml(p.outlook ? outlookLine(p.outlook) || seasonNote(doc, q.month) : seasonNote(doc, q.month))}</p>
      ${meta ? `<p class="ideas-meta">${cond && !told ? `<i class="dot" style="background:${cond.color}"></i>` : ''}${escapeHtml(meta)}</p>` : ''}
      ${thin ? `<p class="ideas-thin">${escapeHtml(thin)}</p>` : ''}`,
    );
  }

  function flyCard(p: FlyIdea, n: number): string {
    const s = p.site;
    const facing = sectorLabel(s.ok);
    return card(
      p.key,
      n,
      null,
      s.name,
      'data-fly',
      `<span class="facts">${[
        s.city,
        s.alt ? fmtM(s.alt) : '',
        facing ? `orientation ${facing}` : 'orientation non renseignée',
      ]
        .filter(Boolean)
        .map((f) => `<span>${escapeHtml(f)}</span>`)
        .join('')}</span>
      <p class="ideas-why" data-level="${p.day?.level ?? 'unknown'}">${escapeHtml(whyTakeoff(p, dayWord(flyDays.get(s.id))))}</p>
      ${facing ? '' : '<p class="ideas-thin">La FFVL ne dit pas par quels vents ce décollage fonctionne\u00a0: seule la force du vent est jugée.</p>'}`,
    );
  }

  const tripName = (t: Trip): string => {
    const huts = t.nights.map((n) => n.stay.name).filter((name, i, all) => name !== all[i - 1]);
    return huts.length === 1 && t.nights.length > 1 ? `${huts[0] ?? ''}, ${t.nights.length} nuits` : huts.join(' → ');
  };

  function tripCard(t: Trip, n: number, q: Ask): string {
    const first = q.dates?.[0];
    const said = first ? dayName(first, q.today) : '';
    const when = said
      ? `${said.charAt(0).toUpperCase()}${said.slice(1)}`
      : q.month
        ? `En ${MONTHS[q.month - 1]?.[1] ?? ''}`
        : 'Aujourd’hui';
    const rows = t.days.map((d, i) => {
      const what =
        d.leg === 'up'
          ? `Montée vers ${d.to?.name ?? ''}`
          : d.leg === 'over'
            ? `Traversée vers ${d.to?.name ?? ''}`
            : d.leg === 'around'
              ? `Aller-retour depuis ${d.from?.name ?? ''}`
              : 'Descente dans la vallée';
      const night = t.nights[i];
      const said = [
        night?.stay.elevation ? fmtM(night.stay.elevation) : '',
        night ? `${when}\u00a0: ${NIGHT_WORDS[night.open]}` : '',
      ];
      return `<li class="trip-day" style="--day:${dayColor(i)}"><button type="button" data-trip-day="${i}">
          <small>Jour ${i + 1} · ${escapeHtml(what)}</small><b>${escapeHtml(d.route.title)}</b>
          <span class="facts">${facts(d.route)}</span></button></li>${
            night
              ? `<li class="trip-night"><button type="button" data-trip-night="${i}" data-open="${night.open}">
              <small>Nuit ${i + 1}</small><b>${escapeHtml(night.stay.name)}</b>
              <span>${escapeHtml(said.filter(Boolean).join(' · '))}</span></button></li>`
              : ''
          }`;
    });
    return `<article class="ideas-pick trip${drawn.has(t.key) ? '' : ' fresh'}" data-key="${escapeHtml(t.key)}" style="--i:${n - 1}">
      <button type="button" class="ideas-open" data-trip-show><i class="ideas-n">${n}</i><b>${escapeHtml(tripName(t))}</b>${ICON.chevronR}</button>
      <ol class="trip-days">${rows.join('')}</ol>
      <div class="ideas-actions">
        <button type="button" data-trip-show>${ICON.route}Voir sur la carte</button>
        <button type="button" data-another>${ICON.shuffle}Un autre</button>
      </div>
    </article>`;
  }

  function howPicked(q: Ask): string {
    if ((q.days ?? 1) > 1) {
      const month = q.month ? `en ${MONTHS[q.month - 1]?.[1] ?? ''}` : 'aujourd’hui';
      const text = `Parmi les itinéraires Camptocamp et Skitour ${q.area.name ? `de la région ${q.area.name}` : 'de ton cercle'} cotés jusqu’à ${q.cap} dont la ligne passe à moins de 250 m d’un refuge, d’un abri ou d’un bivouac\u00a0: le premier jour monte à l’un d’eux, les suivants mènent à un autre ou font un aller-retour depuis celui-ci, le dernier redescend dans la vallée. Les parcours de refuge en refuge viennent d’abord, puis ceux dont les itinéraires ont le plus de sorties racontées et les pages les mieux écrites. Un refuge fermé ${month} sans local ouvert est laissé de côté\u202f; s’il a de la place pour toi, seul le refuge peut le dire. Rien ici ne connaît la neige, la météo ni le risque d’avalanche de ces jours-là.`;
      return `<details class="ideas-how"><summary>Comment ils sont choisis</summary><p>${escapeHtml(text)}</p></details>`;
    }
    const text = q.activity.fly
      ? `Les décollages officiels de la FFVL (France seulement), avec le vent qu’Open-Meteo prévoit à chacun entre ${FLY_HOURS[0]} et ${FLY_HOURS[1]} h, jugé comme dans la vue Parapente\u00a0: sa direction face aux orientations du site, sa force et ses rafales, puis les nuages au décollage, la pluie et le risque d’orage. Jamais un feu vert\u00a0: c’est toi qui décides au décollage.`
      : `Parmi les itinéraires Camptocamp et Skitour ${q.area.name ? `de la région ${q.area.name}` : 'de ton cercle'} cotés jusqu’à ${q.cap}, dans cet ordre\u00a0: une cotation proche de celle demandée, les sorties racontées et combien ont eu lieu vers le mois choisi, la date de la dernière, une trace à suivre, une page bien écrite, et la distance au centre.${up ? ' Un itinéraire dont la page ne donne pas de dénivelé est laissé de côté.' : ''}${
          q.dates?.length
            ? ` Les ${POOL} premiers sont ensuite départagés par le jour demandé\u00a0: la météo prévue à leur sommet (ciel, pluie, neige, orages, rafales${q.activity.ground === 'rock' ? ', froid' : ''}${q.activity.ground === 'snow' ? '' : ', neige tombée juste avant'}),${q.activity.ground === 'snow' ? ' le niveau de danger d’avalanche du jour dans leur massif,' : ''} et la dernière sortie racontée dessus ou tout près depuis moins de ${FRESH} jours, avec ses conditions. Le mois compte moins. Une lecture, jamais un feu vert\u00a0: la neige et le rocher, c’est sur place qu’on les juge.`
            : ' Rien ici ne connaît la neige, le rocher ni la météo du jour.'
        }`;
    const credit = q.dates?.length
      ? ' Météo\u00a0: <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a>.'
      : '';
    return `<details class="ideas-how"><summary>Comment elles sont choisies</summary><p>${escapeHtml(text)}${credit}</p></details>`;
  }

  function render(loading = false): void {
    renderForm();
    const q = lastAsk;
    picksEl.removeAttribute('aria-busy');
    if (!q) {
      picksEl.innerHTML = '';
      drawn = new Set();
    } else if (loading) {
      // Asked again: the cards on screen stay, dimmed, until the new ones come.
      if (picksEl.querySelector('.ideas-pick')) return picksEl.setAttribute('aria-busy', 'true');
      picksEl.innerHTML = '<div class="skeleton ideas-ghost"></div>'.repeat(3);
    } else if (failed) {
      picksEl.innerHTML = `<p class="empty">Impossible de charger les idées\u00a0: ${escapeHtml(failed)}.</p>`;
    } else if (!shown.length && (q.days ?? 1) > 1) {
      picksEl.innerHTML = `<p class="empty">Aucun parcours de ${q.days ?? 2} jours avec nuits en refuge trouvé ici\u00a0: peu d’itinéraires de Camptocamp ou de Skitour passent par un refuge dans ce cercle. Essaie un cercle plus grand, moins de jours ou une cotation plus dure.</p>`;
    } else if (!shown.length) {
      picksEl.innerHTML = q.activity.fly
        ? '<p class="empty">Aucun décollage officiel ici dans la liste de la FFVL, qui ne couvre que la France. Essaie un cercle plus grand, ou une autre région.</p>'
        : '<p class="empty">Rien sur Camptocamp ni sur Skitour ne correspond ici. Essaie un cercle plus grand, une cotation plus dure ou une autre région.</p>';
    } else {
      const title = q.activity.fly
        ? `Décollages pour ${when === 'weekend' ? 'ce week-end' : dayWord(q.dates?.[0])}`
        : (q.days ?? 1) > 1
          ? `${shown.length === 1 ? 'Un parcours' : `${shown.length} parcours`} de ${q.days ?? 2} jours`
          : shown.length === 1
            ? 'Une idée'
            : `${shown.length} idées`;
      const around = q.area.name || `à moins de ${fmtKm(km * 1000)}${where === 'me' ? ' de toi' : ''}`;
      picksEl.innerHTML = `<h3 class="section-title">${escapeHtml(title)} <small>${escapeHtml(around)}</small></h3>
        ${shown.map((p, i) => ('doc' in p ? routeCard(p, i + 1, q) : 'site' in p ? flyCard(p, i + 1) : tripCard(p, i + 1, q))).join('')}
        ${howPicked(q)}`;
      drawn = new Set(shown.map((p) => p.key));
    }
    drawPins();
    drawTrip();
  }

  function drawTrip(): void {
    const trips = active ? shown.filter((p): p is Trip => 'days' in p) : [];
    const t = trips.find((p) => p.key === (hotKey ?? litTrip)) ?? trips.find((p) => p.key === litTrip) ?? trips[0];
    const features: Feature<LineString | Point>[] = t
      ? [
          // The last day first: a day down a whole route would hide the earlier days on its way.
          ...t.days
            .map((d, i): Feature<LineString> => ({
              type: 'Feature',
              properties: { color: dayColor(i) },
              geometry: { type: 'LineString', coordinates: stretch(d.route.line, d.span) },
            }))
            .reverse(),
          ...t.nights.map((n, i): Feature<Point> => ({
            type: 'Feature',
            properties: { color: dayColor(i) },
            geometry: { type: 'Point', coordinates: [n.stay.lon, n.stay.lat] },
          })),
        ]
      : [];
    map.getSource<GeoJSONSource>(TRIP)?.setData({ type: 'FeatureCollection', features });
  }

  /** The map on a trip's whole way, drawn. */
  function showTrip(t: Trip): void {
    litTrip = t.key;
    drawTrip();
    const points = t.days.flatMap((d) => stretch(d.route.line, d.span));
    if (!points.length) return;
    const lons = points.map((p) => p[0]);
    const lats = points.map((p) => p[1]);
    map.fitBounds(
      [
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ],
      { padding: sheetPadding(), maxZoom: 14, duration: 1200, essential: true },
    );
  }

  /** Lights a pick's pin while its card is under the pointer, and its card while its pin is. */
  function hot(key: string | null): void {
    if (hotKey !== key) {
      hotKey = key;
      drawTrip();
    }
    for (const pin of pins) pin.getElement().classList.toggle('hot', pin.getElement().dataset.key === key);
    for (const el of picksEl.querySelectorAll<HTMLElement>('.ideas-pick'))
      el.classList.toggle('hot', el.dataset.key === key);
  }

  function drawPins(): void {
    for (const p of pins) p.remove();
    pins = [];
    if (!active) return;
    shown.forEach((p, i) => {
      const pin = marker('ideas-pin', `<b>${i + 1}</b>`, p.at);
      const el = pin.getElement();
      el.dataset.key = p.key;
      el.title = 'doc' in p ? p.doc.title : 'site' in p ? p.site.name : tripName(p);
      el.addEventListener('mouseenter', () => hot(p.key));
      el.addEventListener('mouseleave', () => hot(null));
      el.addEventListener('click', () => {
        const card = picksEl.querySelector<HTMLElement>(`[data-key="${CSS.escape(p.key)}"]`);
        card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        card?.classList.add('lit');
        setTimeout(() => card?.classList.remove('lit'), 1200);
      });
      pins.push(pin);
    });
  }

  /** The south-west and north-east corners of the area's box. */
  function corners(a: Area): [LngLat, LngLat] {
    const [w, s, e, n] = areaBox(a).split(',').map(Number) as [number, number, number, number];
    return [
      [w, s],
      [e, n],
    ];
  }

  /** The map's padding around what it fits. The phone's sheet stands higher than half the screen while Ideas is
   *  open: above where it really is. */
  function sheetPadding(): ReturnType<typeof fitPadding> {
    const padding = fitPadding();
    if (onPhone()) {
      const cover = window.innerHeight - $('.sheet').getBoundingClientRect().top;
      padding.bottom = Math.min(Math.max(padding.bottom, cover + 20), window.innerHeight - padding.top - 120);
    }
    return padding;
  }

  /** The map on the area and what was found in it. */
  function frame(): void {
    const a = area();
    if (!a) return;
    map.fitBounds(corners(a), { padding: sheetPadding(), maxZoom: 13, duration: 1200, essential: true });
  }

  // ---- What the person does ----

  /** A choice in the form, then the ideas for it. */
  function choose(change: () => void): void {
    change();
    save();
    void ask();
  }

  root.addEventListener('click', (e) => {
    const act = ACTIVITIES.find((a) => a.id === closest(e, '[data-act]')?.dataset.act);
    if (act)
      return choose(() => {
        activity = act;
        chosen = true;
      });
    const day = closest(e, '[data-when]')?.dataset.when as When | 'month' | undefined;
    if (day) return choose(() => (when = day));
    const n = closest(e, '[data-days]')?.dataset.days;
    if (n) return choose(() => (days = Number(n)));
    const most = closest(e, '[data-up]')?.dataset.up;
    if (most !== undefined) return choose(() => (up = most));
    const w = closest(e, '[data-where]')?.dataset.where as Where | undefined;
    if (w) return chooseWhere(w);
    const card = closest(e, '[data-key]');
    const pick = shown.find((p) => p.key === card?.dataset.key);
    if (!pick) return;
    if (closest(e, '[data-another]')) {
      const others = shown.filter((p) => p !== pick);
      const next = nextPick(ranked, others, seen);
      if (!next) return toast('Aucune autre idée ne correspond à ta demande ici.');
      seen.add(next.key);
      shown = shown.map((p) => (p === pick ? next : p));
      render();
      void askCovers();
    } else if ('days' in pick) {
      const day = pick.days[Number(closest(e, '[data-trip-day]')?.dataset.tripDay)];
      const night = pick.nights[Number(closest(e, '[data-trip-night]')?.dataset.tripNight)];
      if (day) open({ source: day.route.source, kind: 'route', id: day.route.id });
      else if (night) openPlace(night.stay);
      else showTrip(pick);
    } else if (closest(e, '[data-plan]')) {
      planTo({ name: 'doc' in pick ? pick.doc.title : pick.site.name, lon: pick.at[0], lat: pick.at[1] });
    } else if (closest(e, '[data-open]') && 'doc' in pick) {
      open({ source: pick.doc.source, kind: 'route', id: pick.doc.id });
    } else if (closest(e, '[data-fly]')) {
      showFly(pick.at);
    }
  });
  picksEl.addEventListener('pointerover', (e) => hot(closest(e, '[data-key]')?.dataset.key ?? null));
  picksEl.addEventListener('pointerleave', () => hot(null));

  function chooseWhere(w: Where): void {
    if (w === 'me') {
      if (!navigator.geolocation)
        return toast('Ce navigateur ne sait pas dire où tu es\u00a0: déplace plutôt le cercle.');
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          where = 'me';
          center = [coords.longitude, coords.latitude];
          drawArea();
          frame();
          void ask();
        },
        () => toast('Ta position n’est pas disponible\u00a0: déplace le cercle là où tu veux aller.'),
      );
      return;
    }
    where = w;
    if (w === 'region' && map.getZoom() > 9.5) map.easeTo({ zoom: 8.5, duration: 900, essential: true });
    drawArea();
    void ask();
  }

  // A slider shows its value while it moves, and asks once it is let go.
  capInput.addEventListener('input', () => {
    caps[activity.id] = gradesOf(activity)[Number(capInput.value)] ?? activity.cap;
    showCap();
  });
  radiusInput.addEventListener('input', () => {
    km = Number(radiusInput.value);
    showKm();
    drawArea();
  });
  for (const input of [capInput, radiusInput, monthSelect]) input.addEventListener('change', () => choose(() => {}));

  renderForm();

  return {
    setActive(on: boolean): void {
      active = on;
      if (on && !asked) {
        if (!chosen) activity = defaultActivity();
        startCircle();
        const a = area();
        // A circle kept from another visit can be far bigger than a map zoomed in: show it, and so the picks.
        if (a && !corners(a).every((c) => map.getBounds().contains(c))) frame();
        void ask();
      }
      drawArea();
      drawPins();
      drawTrip();
    },
  };
}
