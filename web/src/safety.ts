// Safety: for an itinerary (or a line drawn in Plan), what to watch and what to bring, worked out from its
// activity, its grades, the terrain under its line, the season and the forecast at its top; and the basics
// for people who are starting (the guide). A reading aid: it knows neither today's snowpack nor the group.
import type { Map as MapLibreMap } from 'maplibre-gl';
import { CONDITIONS, closest, escapeHtml, fmtKm, fmtM, redraw, toast } from './ui.ts';
import { height, speed, temperature, units } from './units.ts';
import { aspectLabel, sunTimes, formatDuration } from './geo.ts';
import { api } from './sites/versant.ts';
import { openMeteoForecast } from './sites/open-meteo.ts';
import { fetchRegionNames } from './sites/eaws.ts';
import { LAYER, bulletinFor, problemName, problemWhere, regionSource } from './avalanche.ts';
import type { Bulletin, Problem, Ratings } from './avalanche.ts';
import { shareable } from './sites/phone.ts';

export type Family = 'snow' | 'hike' | 'mtb' | 'alpine' | 'rock' | 'ice' | 'ferrata' | 'other';
/** An itinerary as /api/doc gives it, or only an activity and a place for a line drawn in Plan. */
export interface SafetyDoc {
  activities?: string[];
  ratings?: Record<string, string>;
  elevation_max?: number | null;
  height_diff_up?: number | null;
  orientations?: string[];
  lat?: number;
  lon?: number;
  live?: { glacier_gear?: string | null } | null;
  title?: string;
  kind?: string;
  /** The latest outings reported on a route, newest first. */
  recent_outings?: { date?: string | null; condition?: string | null }[] | null;
}
/** Today's avalanche danger where the itinerary is: its warning region, the day's highest level (1 to 5; 0 no snow, -1 not rated) and the bulletin. */
export interface Danger {
  /** The region as the bulletins name it ("FR-01"). */
  id: string;
  region: string;
  level: number;
  bulletin: Bulletin | null;
}
/** A point along a line, as profile.ts samples it. */
export interface Sample {
  d: number;
  e: number;
  slope: number;
  aspect?: string;
  lng: number;
  lat: number;
  part: number;
}
export interface LineStats {
  steepest: number;
  hours: number;
  max: number;
  gain: number;
}
/** The terrain under a line: metres on 30° and 40° and more, where, and its highest point (lon, lat). */
export interface Terrain extends LineStats {
  over30: number;
  over40: number;
  /** The aspects holding a fifth or more of the steep metres, the most first: the ones the brief names. */
  aspects: string[];
  /** Every aspect with 30 m or more of steep line (a fifth of it on a short one): what a bulletin is matched against. */
  touched: string[];
  lo: number;
  hi: number;
  /** Metres between the points read off the terrain model along the line. */
  step: number;
  lon?: number;
  lat?: number;
}
/** Who an itinerary is for. rank: 0 beginner terrain, 1 some experience, 2 experienced parties, null when
 *  nothing grades it. graded: a grade or rating speaks for it (a line drawn in Plan has none). */
export interface Level {
  rank: number | null;
  label: string;
  why: string[];
  graded: boolean;
}
export interface Caution {
  title: string;
  text: string;
  tone: 'danger' | 'watch';
}
export interface KitItem {
  name: string;
  why: string;
  must: boolean;
}
export interface Day {
  name: string;
  sky: string;
  storm: boolean;
  tmin: number;
  tmax: number;
  gust: number;
  snow: number;
  rain: number;
  zero: number | null;
  /** The day's strongest mean wind (km/h) and its hours of sunshine, when asked. */
  wind?: number;
  sun?: number;
}
/** One hour of the forecast at the point's altitude. */
export interface Hour {
  /** When the hour starts (ms). */
  at: number;
  sky: string;
  temp: number;
  /** Mean wind and gusts (km/h), and the direction the wind comes from (degrees). */
  wind: number;
  gust: number;
  dir: number;
  /** Snow (cm) and rain (mm) in the hour. */
  snow: number;
  rain: number;
  zero: number | null;
  /** Minutes of sunshine in the hour. */
  sun: number;
}
export interface Weather {
  days: Day[];
  recentSnow: number;
  /** Hour by hour from the hour under way, when the hourly detail was asked. */
  hours?: Hour[];
}
export interface Brief {
  family: Family;
  level: Level;
  cautions: Caution[];
  kit: KitItem[];
  /** True when the avalanche bulletin speaks to it: on snow or ice, and in alpine terrain. */
  bulletin: boolean;
}
/** The part of Open-Meteo's answer read here. */
export interface Meteo {
  /** The point's offset from UTC (s): the hours are named in its local time. */
  utc_offset_seconds?: number;
  daily: {
    time: string[];
    weather_code: number[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    wind_gusts_10m_max: number[];
    snowfall_sum: (number | null)[];
    rain_sum: (number | null)[];
    wind_speed_10m_max?: number[];
    sunshine_duration?: (number | null)[];
  };
  hourly?: { freezing_level_height?: (number | null)[] } & Partial<Record<HourlyDetail, (number | null)[]>> & {
      time?: string[];
    };
}
// What the hour by hour forecast reads, besides the freezing level.
const HOURLY = [
  'temperature_2m',
  'weather_code',
  'wind_speed_10m',
  'wind_gusts_10m',
  'wind_direction_10m',
  'snowfall',
  'rain',
  'sunshine_duration',
] as const;
type HourlyDetail = (typeof HOURLY)[number];

// Camptocamp activities and the planner's disciplines, as the kind of ground they share.
const FAMILY: Record<string, Family> = {
  skitouring: 'snow',
  snowshoeing: 'snow',
  skitour: 'snow',
  snowshoe: 'snow',
  hiking: 'hike',
  hike: 'hike',
  run: 'hike',
  mountain_biking: 'mtb',
  mtb: 'mtb',
  snow_ice_mixed: 'alpine',
  mountain_climbing: 'alpine',
  rock_climbing: 'rock',
  ice_climbing: 'ice',
  via_ferrata: 'ferrata',
};
export const family = (doc: SafetyDoc): Family => FAMILY[doc.activities?.[0] ?? ''] ?? 'other';

// ---- Level: who the itinerary is for, from its grades ----

const LEVELS = ['Terrain de débutant', 'Un peu d’expérience nécessaire', 'Pour pratiquants expérimentés'];
const SKI = [
  '',
  'pentes à moins de 30°, larges et dégagées',
  'pentes jusqu’à 35°, rien de technique',
  'le ski-alpinisme commence ici (longues pentes à 35°, courts passages à 40–45°)',
  'ski de pente raide (40° soutenus, passages à 45–50°)',
  'ski extrême (45–50° et plus, soutenus)',
];
const SKI_EXPO = [
  '',
  '',
  'barres rocheuses ou obstacles sous la pente, une chute peut blesser gravement',
  'falaises en dessous, une chute est probablement mortelle',
  'une chute est mortelle',
];
const HIKE = [
  '',
  'sentier balisé et bien tracé',
  'sentier continu, raide par endroits, une chute est possible',
  'sentier pas toujours visible, passages exposés, les mains pour l’équilibre',
  'randonnée alpine (pas de sentier par endroits, il faut les mains, terrain exposé, névés)',
  'randonnée alpine exigeante (hors sentier, escalade facile, exposé)',
  'randonnée alpine difficile (escalade, très exposé, non balisé)',
];
const GEAR_IN_PLACE = [
  '',
  'entièrement équipé',
  'partiellement équipé, prends de quoi compléter',
  'peu équipé, tu poses tes protections',
  'rien en place, tu protèges tout toi-même',
];
const digit = (s: string | undefined): number => parseInt(String(s ?? '').replace(/\D/g, ''), 10) || 0; // T3, R2, K4, M3, E2, X3, P2+
const roman = (s: string | undefined): number => ['I', 'II', 'III', 'IV', 'V', 'VI'].indexOf(s ?? '') + 1;
const upTo2 = (n: number): number => (n <= 2 ? 0 : n === 3 ? 1 : 2);

// `underSnow`: a summer path buried at this time of year (see brief).
export function level(doc: SafetyDoc, terrain: Terrain | null = null, underSnow = false): Level {
  const r = doc.ratings ?? {};
  const fam = family(doc);
  const why: string[] = [];
  const ranks: number[] = [];
  const at = (n: number, text: string): void => {
    ranks.push(n);
    why.push(text);
  };
  if (fam === 'snow') {
    const band = Math.floor(parseFloat(r.ski_rating ?? ''));
    if (band) at(Math.min(band, 3) - 1, `Cotation ski ${r.ski_rating}\u00a0: ${SKI[Math.min(band, 5)]}.`);
    if (r.snowshoe_rating)
      at(upTo2(digit(r.snowshoe_rating)), `Cotation raquettes ${r.snowshoe_rating}, sur une échelle de R1 à R5.`);
    const expo = digit(r.ski_exposition);
    if (expo >= 2) at(expo === 2 ? 1 : 2, `Exposition ${r.ski_exposition}\u00a0: ${SKI_EXPO[Math.min(expo, 4)]}.`);
    // Never more than 1 from the terrain alone: a drawn line can sit tens of metres off the real track.
    if ((terrain?.over30 ?? 0) >= 30)
      at(1, 'Traverse du terrain avalancheux\u00a0: il faut savoir lire le bulletin et la pente.');
  } else if (fam === 'hike') {
    const t = digit(r.hiking_rating);
    if (t) at(upTo2(t), `Cotation rando ${r.hiking_rating}\u00a0: ${HIKE[Math.min(t, 6)]}.`);
    if (underSnow)
      at(
        1,
        'Sous la neige à cette période\u00a0: un itinéraire d’hiver, pour quelqu’un qui sait lire le bulletin et la pente.',
      );
  } else if (fam === 'alpine') {
    const g = r.global_rating;
    at(
      g?.startsWith('F') ? 1 : g ? 2 : 1,
      g
        ? `Cotation globale ${g}\u00a0: ${g.startsWith('F') ? 'facile pour de l’alpinisme, ce qui veut quand même dire une corde, un glacier ou des pas d’escalade' : g.startsWith('PD') ? 'peu difficile, pour une cordée qui grimpe déjà et sait progresser encordée' : 'de la vraie escalade ou de la neige raide, soutenu'}.`
        : 'Alpinisme\u00a0: la corde, les crampons ou la progression sur glacier en font partie.',
    );
  } else if (fam === 'rock') {
    at(
      1,
      `Escalade${r.rock_free_rating ? `, cotation libre ${r.rock_free_rating}` : ''}\u00a0: l’assurage et le rappel en font partie.`,
    );
    const p = digit(r.equipment_rating);
    if (p) at(p >= 3 ? 2 : 1, `Équipement ${r.equipment_rating}\u00a0: ${GEAR_IN_PLACE[Math.min(p, 4)]}.`);
    if (digit(r.exposition_rock_rating) >= 3)
      at(2, `Exposition ${r.exposition_rock_rating}\u00a0: une chute peut être longue ou heurter quelque chose.`);
  } else if (fam === 'ice') {
    at(
      digit(r.ice_rating) >= 4 ? 2 : 1,
      `Cascade de glace${r.ice_rating ? `, cotation ${r.ice_rating}` : ''}\u00a0: la glace change chaque jour, et ce qui la surplombe aussi.`,
    );
  } else if (fam === 'ferrata') {
    const k = digit(r.via_ferrata_rating);
    if (k) at(upTo2(k), `Cotation via ferrata ${r.via_ferrata_rating}, sur une échelle de K1 à K6.`);
  } else if (fam === 'mtb') {
    const m = digit(r.mtb_down_rating);
    if (m) at(upTo2(m), `Cotation descente ${r.mtb_down_rating}, sur une échelle de V1 à V5.`);
  }
  const commit = roman(r.engagement_rating);
  if (commit >= 3)
    at(
      commit >= 4 ? 2 : 1,
      `Engagement ${r.engagement_rating}\u00a0: ${commit >= 4 ? 'isolé, repli difficile' : 'itinéraire long, le repli n’est pas simple'}.`,
    );
  const risk = digit(r.risk_rating);
  if (risk >= 2)
    at(
      risk >= 3 ? 2 : 1,
      `Risques objectifs ${r.risk_rating}\u00a0: séracs ou chutes de pierres que personne ne maîtrise.`,
    );
  const up = doc.height_diff_up ?? terrain?.gain ?? 0;
  if (up > 1200) at(up > 1800 ? 2 : 1, `${fmtM(up)} de dénivelé\u00a0: une ${up > 1800 ? 'très ' : ''}longue journée.`);
  const top = doc.elevation_max ?? terrain?.max ?? 0;
  if (top >= 3000) at(1, `Point haut à ${fmtM(top)}\u00a0: moins d’oxygène, plus froid, plus loin des secours.`);
  const graded = Object.keys(r).length > 0;
  if (!ranks.length)
    return {
      rank: null,
      label: 'Non coté',
      why: [
        'Rien ne cote celui-ci\u00a0: juge-le d’après la description, les pentes et les sorties que tu as déjà faites.',
      ],
      graded,
    };
  const rank = Math.max(...ranks);
  return { rank, label: LEVELS[rank] ?? '', why, graded };
}

// ---- Terrain under the line ----

// What the brief needs from the profile's samples and stats: metres of line on avalanche terrain (30° and
// more), where (aspects, altitude band), and the highest point. Null when the terrain model gave too little
// to say anything of the line.
export function terrainOf(samples: Sample[], stats: LineStats): Terrain | null {
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || !last || samples.length < 2) return null;
  let over30 = 0;
  let over40 = 0;
  let lo = Infinity;
  let hi = -Infinity;
  const byAspect: Record<string, number> = {};
  let prev: Sample | undefined;
  for (const b of samples) {
    const a = prev;
    prev = b;
    if (!a) continue;
    const slope = Math.max(a.slope, b.slope);
    if (a.part !== b.part || !(slope >= 30)) continue;
    const d = b.d - a.d;
    over30 += d;
    if (slope >= 40) over40 += d;
    if (b.aspect) byAspect[b.aspect] = (byAspect[b.aspect] ?? 0) + d;
    lo = Math.min(lo, a.e, b.e);
    hi = Math.max(hi, a.e, b.e);
  }
  const ranked = Object.entries(byAspect).sort((x, y) => y[1] - x[1]);
  const aspects = ranked.filter(([, d]) => d >= over30 * 0.2).map(([a]) => a);
  // A slope too small to name can still be the one the bulletin warns of.
  const touched = ranked.filter(([, d]) => d >= Math.min(30, over30 * 0.2)).map(([a]) => a);
  const top = samples.reduce((m, s) => (s.e > m.e ? s : m));
  return {
    over30,
    over40,
    aspects,
    touched,
    lo,
    hi,
    step: (last.d - first.d) / (samples.length - 1),
    steepest: stats.steepest,
    hours: stats.hours,
    max: stats.max,
    gain: stats.gain,
    lon: top.lng,
    lat: top.lat,
  };
}

// ---- Weather at the top (Open-Meteo, as Fly uses) ----

const PAST = 2; // days before today in the answer: the snow that has not settled yet
const sky = (c: number): string =>
  c >= 95
    ? 'orages'
    : c >= 85
      ? 'averses de neige'
      : c >= 80
        ? 'averses'
        : c >= 71
          ? 'neige'
          : c >= 51
            ? 'pluie'
            : c >= 45
              ? 'brouillard'
              : c >= 3
                ? 'couvert'
                : c >= 1
                  ? 'quelques nuages'
                  : 'dégagé';

// Open-Meteo's answer as { days: today and the days after, recentSnow: the model's cm from the day before
// yesterday to the end of today, today's forecast included, hours: from the hour under way at `now` (ms) }.
export function weatherOf(m: Meteo, now = Date.now()): Weather {
  const d = m.daily;
  const zero = m.hourly?.freezing_level_height ?? [];
  const days = d.time.slice(PAST).map((iso, k): Day => {
    const i = PAST + k;
    const z = zero.slice(i * 24, i * 24 + 24).filter((v): v is number => Number.isFinite(v));
    // Open-Meteo's daily lists all run the length of `time`.
    const code = d.weather_code[i]!;
    return {
      name:
        k === 0
          ? 'aujourd’hui'
          : k === 1
            ? 'demain'
            : new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long' }),
      sky: sky(code),
      storm: code >= 95,
      tmin: d.temperature_2m_min[i]!,
      tmax: d.temperature_2m_max[i]!,
      gust: d.wind_gusts_10m_max[i]!,
      snow: d.snowfall_sum[i] ?? 0,
      rain: d.rain_sum[i] ?? 0,
      zero: z.length ? Math.max(...z) : null,
      wind: d.wind_speed_10m_max?.[i],
      sun: d.sunshine_duration?.[i] == null ? undefined : d.sunshine_duration[i]! / 3600,
    };
  });
  const h = m.hourly ?? {};
  const offset = (m.utc_offset_seconds ?? 0) * 1000;
  const hours = (h.time ?? []).flatMap((iso, i): Hour[] => {
    const at = Date.parse(`${iso}Z`) - offset;
    const of = (k: HourlyDetail): number | null | undefined => h[k]?.[i];
    const temp = of('temperature_2m');
    if (at + 3600e3 <= now || temp == null) return [];
    return [
      {
        at,
        sky: sky(of('weather_code') ?? 0),
        temp,
        wind: of('wind_speed_10m') ?? 0,
        gust: of('wind_gusts_10m') ?? 0,
        dir: of('wind_direction_10m') ?? 0,
        snow: of('snowfall') ?? 0,
        rain: of('rain') ?? 0,
        zero: h.freezing_level_height?.[i] ?? null,
        sun: (of('sunshine_duration') ?? 0) / 60,
      },
    ];
  });
  return { days, recentSnow: d.snowfall_sum.slice(0, PAST + 1).reduce<number>((a, b) => a + (b ?? 0), 0), hours };
}

const forecasts = new Map<string, { at: number; asked: Promise<Weather> }>();
/** The forecast at a point and altitude (metres, null for the ground's own): today and the `days` - 1 after, and
 *  hour by hour. */
// One request per place (to the kilometre) and altitude band, kept an hour: dragging a planner point does not
// ask again, and a tab left open overnight does not show yesterday's forecast as today's.
export function forecast(lat: number, lon: number, alt: number | null, days = 3): Promise<Weather> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)},${Math.round((alt ?? 0) / 100)}/${days}`;
  const kept = forecasts.get(key);
  if (kept && Date.now() - kept.at < 3600e3) return kept.asked;
  const asked = openMeteoForecast<Meteo>(
    {
      latitude: lat.toFixed(2),
      longitude: lon.toFixed(2),
      elevation: alt ? Math.round(alt / 100) * 100 : undefined,
      daily:
        'weather_code,temperature_2m_max,temperature_2m_min,wind_gusts_10m_max,snowfall_sum,rain_sum,wind_speed_10m_max,sunshine_duration',
      hourly: ['freezing_level_height', ...HOURLY].join(','),
      past_days: PAST,
      forecast_days: days,
    },
    10000,
  )
    .then((m) => weatherOf(m))
    .catch((err: unknown) => {
      if (forecasts.get(key)?.asked === asked) forecasts.delete(key); // the next itinerary opened here tries again
      throw err;
    });
  forecasts.set(key, { at: Date.now(), asked });
  return asked;
}

/** A point to forecast: its top in metres, null for the model's own ground there. */
export interface Top {
  lat: number;
  lon: number;
  alt: number | null;
}

/** The forecast at many points, today and the six days after (a whole weekend ahead), in one Open-Meteo call for
 *  those not asked in the last hour; null where it did not answer. */
export function forecastsAt(points: readonly Top[]): Promise<(Weather | null)[]> {
  const keyOf = (p: Top): string => `${p.lat.toFixed(2)},${p.lon.toFixed(2)},${Math.round((p.alt ?? 0) / 100)}/week`;
  const todo = points.filter((p, i) => {
    const kept = forecasts.get(keyOf(p));
    return (!kept || Date.now() - kept.at >= 3600e3) && points.findIndex((q) => keyOf(q) === keyOf(p)) === i;
  });
  if (todo.length) {
    const asked = openMeteoForecast<Meteo | Meteo[]>(
      {
        latitude: todo.map((p) => p.lat.toFixed(2)).join(','),
        longitude: todo.map((p) => p.lon.toFixed(2)).join(','),
        // "nan": the model's ground where the top is not known.
        elevation: todo.map((p) => (p.alt ? Math.round(p.alt / 100) * 100 : 'nan')).join(','),
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,wind_gusts_10m_max,snowfall_sum,rain_sum',
        hourly: 'freezing_level_height',
        past_days: PAST,
        forecast_days: 7,
      },
      15000,
    ).then((a) => (Array.isArray(a) ? a : [a]));
    todo.forEach((p, i) => {
      const key = keyOf(p);
      const one = asked.then((all) => {
        const m = all[i];
        if (!m) throw new Error('no forecast');
        return weatherOf(m);
      });
      one.catch(() => {
        if (forecasts.get(key)?.asked === one) forecasts.delete(key);
      });
      forecasts.set(key, { at: Date.now(), asked: one });
    });
  }
  return Promise.all(points.map((p) => forecasts.get(keyOf(p))?.asked.catch(() => null) ?? null));
}

// ---- What to bring ----

const item = (name: string, why = '', must = false): KitItem => ({ name, why, must });
const AVALANCHE_KIT = [
  item(
    'DVA (détecteur de victimes d’avalanche)',
    'porté sur toi, allumé à la voiture, contrôlé sur chaque personne',
    true,
  ),
  item('Pelle', 'godet en métal\u00a0: une personne ensevelie est sous un mètre de neige dure', true),
  item('Sonde', '240 cm ou plus, pour localiser la personne avant de creuser', true),
];
const GLACIER_KIT = item(
  'Matériel de glacier\u00a0: corde, baudrier, matériel de secours en crevasse, crampons et piolet',
  'et des gens qui se sont entraînés au secours',
  true,
);
const BASE = [
  item(
    'Téléphone chargé, avec la carte et la ligne gardées hors ligne',
    'la plupart des vallées n’ont pas de réseau\u202f; le 112 essaie tous les réseaux',
  ),
  item('Trousse de secours et couverture de survie'),
  item('Frontale', 'une cheville tordue transforme une petite journée en nuit dehors'),
  item(
    'Couche chaude, veste coupe-vent et imperméable, bonnet et gants',
    'on perd 6 à 7 °C tous les 1\u202f000 m de montée, sans compter le vent',
  ),
  item('Eau et nourriture', 'plus que ce que tu crois nécessaire'),
  item('Lunettes de soleil et crème solaire'),
];
const KITS: Record<Family, { title: string; kit: KitItem[] }> = {
  snow: {
    title: 'Ski de rando et raquettes',
    kit: [
      ...AVALANCHE_KIT,
      item('Casque', 'à ski\u00a0: les chutes, les arbres, et les rochers sous une neige mince', true),
      item('Masque et gants de rechange', 'le vent et les gants mouillés écourtent les journées'),
      item('Sac airbag si tu en as un', 'il aide à rester en surface\u202f; il ne remplace aucun des trois ci-dessus'),
    ],
  },
  hike: {
    title: 'Randonnée et trail',
    kit: [
      item('Chaussures avec une vraie semelle', 'la plupart des accidents sont des glissades', true),
      item('Bâtons', 'l’équilibre, et les genoux à la descente'),
    ],
  },
  alpine: {
    title: 'Alpinisme',
    kit: [
      item('Casque', 'chutes de pierres et de glace', true),
      item('Baudrier, corde et système d’assurage', '', true),
      item('Crampons et piolet', '', true),
      item('Protections, sangles et broches à glace selon la rubrique «\u00a0Le matériel pour cet itinéraire\u00a0»'),
    ],
  },
  rock: {
    title: 'Escalade',
    kit: [
      item('Casque', '', true),
      item('Baudrier, système d’assurage et une corde assez longue pour les rappels', '', true),
      item('Dégaines, sangles et un mousqueton de réchappe', '', true),
    ],
  },
  ice: {
    title: 'Cascade de glace',
    kit: [
      item('Deux piolets techniques et crampons', '', true),
      item('Casque', 'la glace tombe du premier de cordée et d’au-dessus', true),
      item('Baudrier, corde et broches à glace', '', true),
      ...AVALANCHE_KIT.map((k) => ({ ...k, why: 'les couloirs canalisent les avalanches', must: false })),
    ],
  },
  ferrata: {
    title: 'Via ferrata',
    kit: [
      item(
        'Longe de via ferrata avec absorbeur d’énergie',
        'une simple sangle ou un bout de corde casse en cas de chute',
        true,
      ),
      item('Baudrier', '', true),
      item('Casque', '', true),
      item('Gants'),
    ],
  },
  mtb: {
    title: 'VTT',
    kit: [
      item('Casque', '', true),
      item('Gants et genouillères'),
      item('Chambre à air, pompe, multi-outil et un maillon rapide'),
    ],
  },
  other: { title: 'Toute sortie', kit: [] },
};

// ---- The brief ----

const hm = (min: number): string =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.round(min % 60)).padStart(2, '0')}`;

// `doc`: an itinerary as /api/doc gives it, or only { activities: [planner discipline], lat, lon } for a drawn line.
export function brief(
  doc: SafetyDoc,
  {
    terrain = null,
    weather = null,
    danger = null,
    date = new Date(),
  }: { terrain?: Terrain | null; weather?: Weather | null; danger?: Danger | null; date?: Date } = {},
): Brief {
  const fam = family(doc);
  const bulletin = danger && danger.level >= 1 ? danger : null; // today's, when its region has one
  const r = doc.ratings ?? {};
  const top = doc.elevation_max ?? terrain?.max ?? 0; // 0: not known
  const over30 = terrain?.over30 ?? 0;
  const over40 = terrain?.over40 ?? 0;
  const month = date.getMonth() + 1;
  const snowMonths = month >= 11 || month <= 4;
  const underSnow = fam === 'hike' && snowMonths && top >= 1500; // a summer path that is a winter route today
  const onSnow = fam === 'snow' || fam === 'ice' || underSnow;
  const glacierGear = doc.live?.glacier_gear;
  const glacier = !!glacierGear && glacierGear !== 'no';
  const steepSki = Math.floor(parseFloat(r.ski_rating ?? '')) >= 3;
  const cautions: Caution[] = [];
  const add = (title: string, text: string, tone: Caution['tone'] = 'watch'): void => {
    cautions.push({ title, text, tone });
  };
  const kit: KitItem[] = [];

  if (underSnow)
    add(
      'Sous la neige à cette période',
      `Au-dessus de ${height(1500, units(), 100)} environ, les sentiers sont enneigés de novembre à avril\u00a0: aujourd’hui, c’est un itinéraire d’hiver, avec du terrain avalancheux, de la glace et des journées courtes. Prends le matériel d’hiver ci-dessous ou choisis plus bas.`,
      'danger',
    );
  if (onSnow) {
    // Not for a summer path under snow: its steep metres would count the snow-free ground low down.
    if (terrain && !underSnow && over30 >= 30) {
      const where = [
        terrain.aspects.length && `orientées ${terrain.aspects.map(aspectLabel).join(', ')}`,
        Number.isFinite(terrain.lo) && `entre ${fmtM(terrain.lo)} et ${fmtM(terrain.hi)}`,
      ]
        .filter(Boolean)
        .join(', ');
      add(
        'Terrain avalancheux',
        `Sur ${fmtKm(terrain.over30)}, la ligne telle qu’elle est tracée traverse des pentes de 30° ou plus${where ? ` (${where})` : ''}, ${Math.round(terrain.steepest)}° au plus raide. La plupart des avalanches de plaque partent entre 30° et 45°\u00a0: compare ces orientations et ces altitudes avec le bulletin du jour.`,
        'danger',
      );
    } else if (terrain && !underSnow)
      add(
        'Des pentes au-dessus de la ligne',
        `Sur le modèle de terrain, lu tous les ${fmtM(terrain.step)} environ le long de la ligne, celle-ci reste sous 30°, mais une pente au-dessus de toi peut partir et l’atteindre. Affiche les pentes sur la carte et regarde ce qui domine la trace.`,
      );
    else
      add(
        'Terrain avalancheux',
        'Les pentes de 30° et plus sont du terrain avalancheux, et ce qui se trouve dessous aussi. Affiche les pentes sur la carte pour voir où cet itinéraire les croise.',
      );
    const facing = doc.orientations?.length
      ? ` Il est orienté ${doc.orientations.map(aspectLabel).join(', ')}${top ? ` et culmine à ${fmtM(top)}` : ''}.`
      : '';
    if (bulletin) cautions.push(dangerCaution(bulletin, underSnow ? null : terrain));
    else
      add(
        'Lis le bulletin d’avalanche',
        `La veille au soir et de nouveau le matin\u00a0: le niveau de risque, et les orientations et altitudes qu’il cite.${facing} Par risque 3, les débutants restent sur des pentes de moins de 30°, celles au-dessus d’eux comprises.`,
      );
    if (month >= 3 && month <= 6)
      add(
        'Neige de printemps',
        'Elle regèle dur la nuit et devient humide vers midi\u00a0: pars à l’aube et quitte les pentes au soleil avant qu’elles ramollissent. Une glissade sur la neige gelée du matin ne s’arrête pas.',
      );
  }
  const expo = digit(r.ski_exposition);
  if (expo >= 2)
    add(
      `Exposé (${r.ski_exposition})`,
      `${SKI_EXPO[Math.min(expo, 4)]!.replace(/^./, (c) => c.toUpperCase())}. Ici, on ne tombe pas\u00a0: fais demi-tour si la neige est dure ou la visibilité mauvaise.`,
      expo >= 3 ? 'danger' : 'watch',
    );
  if (fam === 'snow' && (steepSki || over40 >= 50))
    add(
      'Passages raides',
      `${over40 >= 50 ? `Sur ${fmtKm(over40)}, la ligne telle qu’elle est tracée passe sur des pentes de plus de 40°${steepSki ? '' : `${r.ski_rating ? ', plus que ne le laisse penser la cotation' : ''}\u00a0: vérifie sur la carte avec les pentes affichées`}. ` : ''}Sur neige dure, une chute en pente raide ne s’arrête pas${steepSki ? '\u00a0: prends un piolet et des crampons, et sache t’en servir' : ''}.`,
    );
  if (glacier)
    add(
      'Glacier',
      'Cet itinéraire traverse un glacier\u00a0: les crevasses se cachent sous des ponts de neige, plus fragiles l’après-midi et après une nuit douce. Vas-y encordé, avec des gens entraînés au secours en crevasse.',
      'danger',
    );
  else if (glacierGear == null && top >= 3000 && ['snow', 'alpine', 'hike'].includes(fam))
    add(
      'Peut-être un glacier',
      `Il monte à ${fmtM(top)}\u00a0: vérifie sur la description et la carte s’il y a un glacier. Sur un glacier, il faut une corde, un baudrier et savoir faire un secours en crevasse.`,
    );
  if (fam === 'hike') {
    const t = digit(r.hiking_rating);
    if (t >= 4)
      add(
        'Terrain exposé où l’on met les mains',
        'Des passages où l’on met les mains et où une glissade ne pardonne pas. Pas par temps humide, ni pour quelqu’un qui a le vertige.',
        'danger',
      );
    if (over40 >= 100)
      add(
        'Versant raide',
        `Sur ${fmtKm(over40)}, la ligne traverse des pentes de plus de 40°\u00a0: une glissade ne s’y arrête pas. Prudence quand c’est mouillé, verglacé ou sous des névés.`,
      );
    if ((month === 5 || month === 6) && top >= 2000)
      add(
        'Névés',
        'Des névés restent sur les versants à l’ombre et dans les couloirs jusqu’au début de l’été\u00a0: durs le matin, parfois creux au-dessus des torrents. Sans piolet ni crampons, contourne-les ou fais demi-tour.',
      );
    if (month >= 6 && month <= 9)
      add(
        'Orages de l’après-midi',
        'L’été, ils se forment après midi\u00a0: quitte sommets et arêtes en début d’après-midi, et pars tôt.',
      );
  }
  // Has anyone been there lately? Routes only: an outing is itself the report.
  if (doc.kind === 'route' && doc.recent_outings && (onSnow || fam === 'alpine')) {
    const last = doc.recent_outings[0];
    const when = last?.date ? new Date(`${last.date}T12:00:00`) : null;
    const age = when ? Math.round((date.getTime() - when.getTime()) / 86400000) : Infinity;
    if (age > 21)
      add(
        'Pas de sortie récente',
        `${when ? `La dernière sortie racontée sur cet itinéraire remonte à ${when.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })}` : 'Aucune sortie n’est racontée sur cet itinéraire'}\u00a0: personne n’a confirmé son état actuel. L’onglet Explorer liste les dernières sorties autour.`,
      );
    else if (last?.condition === 'poor' || last?.condition === 'awful')
      add(
        'Mauvaises conditions signalées',
        `La dernière sortie ici, ${age <= 0 ? 'aujourd’hui' : age === 1 ? 'hier' : `il y a ${age} jours`}, a trouvé des conditions ${CONDITIONS[last.condition]?.label.toLowerCase()}\u00a0: lis-la sous «\u00a0Dernières sorties sur cet itinéraire\u00a0».`,
      );
  }
  if (fam === 'alpine') {
    if (bulletin) cautions.push(dangerCaution(bulletin, null));
    add(
      'Pars de nuit, redescends tôt',
      'Les ponts de neige et le rocher gelé tiennent tant qu’il fait froid. Quand la journée se réchauffe, les pierres tombent et la neige cède.',
    );
    add(
      'Chutes de pierres',
      'Casque sur la tête dès l’approche. Ne t’arrête pas dans les couloirs, et ne grimpe pas sous une autre cordée.',
    );
  }
  if (fam === 'rock') {
    add(
      'Connais la descente',
      'La plupart des accidents arrivent à la descente\u00a0: lis-la avant de partir, fais un nœud en bout de corde à chaque rappel.',
    );
    if (digit(r.equipment_rating) >= 3)
      add(
        'Tu poses les protections',
        `Équipement ${r.equipment_rating}\u00a0: prends friends et coinceurs, et sache construire un relais.`,
      );
  }
  if (fam === 'ice')
    add(
      'La glace et ce qui la surplombe',
      'Vérifie la glace dans la semaine (sorties récentes), pas après un redoux ni un coup de froid brutal. Les couloirs sont des couloirs d’avalanche\u00a0: lis le bulletin.',
      'danger',
    );
  if (fam === 'ferrata')
    add(
      'Jamais par temps d’orage',
      'Le câble est un paratonnerre. Toujours deux mousquetons sur le câble, une seule personne par tronçon entre deux ancrages.',
      'danger',
    );
  if (fam === 'mtb')
    add(
      'Sentiers partagés',
      'Les piétons ont la priorité. Freine avant les virages sans visibilité, et passe à pied ce dont tu ne vois pas la fin.',
    );
  if (top >= 3000)
    add(
      'Altitude',
      `Au-dessus de ${height(3000, units(), 100)}, on avance moins vite et il fait bien plus froid. Mal de tête, nausée ou fatigue inhabituelle\u00a0: arrête de monter\u202f; si ça ne passe pas, redescends.`,
    );

  // Daylight against the time the line takes, the hours said on the browser's clock. Not for climbing: the time
  // is a walking or skinning estimate.
  if (
    terrain?.hours &&
    !['alpine', 'rock', 'ice', 'ferrata'].includes(fam) &&
    typeof doc.lat === 'number' &&
    typeof doc.lon === 'number'
  ) {
    const { rise, set } = sunTimes(date, doc.lat, doc.lon);
    const need = terrain.hours * 1.3 * 60; // breaks, changeovers, the unexpected
    if (rise != null && set != null) {
      // Seen from another time zone the sun can set "before" it rises on the clock: the day wraps past midnight.
      const daylight = (set - rise + 1440) % 1440;
      const leave = (((Math.floor((set - need) / 15) * 15) % 1440) + 1440) % 1440;
      if (need > daylight)
        add(
          'Plus long que le jour',
          `Environ ${formatDuration(terrain.hours)} de progression hors pauses, et le soleil est levé de ${hm(rise)} à ${hm(set)}. Pars avant l’aube à la frontale, ou choisis plus court.`,
          'danger',
        );
      else if (need > daylight * 0.6)
        add(
          'Pars tôt',
          `Environ ${formatDuration(terrain.hours)} de progression hors pauses, et le soleil se couche à ${hm(set)}. Pars avant ${hm(leave)} pour être en bas de jour.`,
        );
    }
  }

  if (weather?.days.length) {
    const days = weather.days;
    const worst = (f: (d: Day) => number): Day => days.reduce((a, b) => (f(b) > f(a) ? b : a));
    const storm = days.find((d) => d.storm);
    if (storm)
      add(
        'Orages',
        `Prévus ${storm.name}\u00a0: quitte sommets, arêtes et câbles avant midi, ou choisis un autre jour.`,
        'danger',
      );
    if (onSnow || fam === 'alpine') {
      const coming = worst((d) => d.snow);
      if (weather.recentSnow >= 20)
        add(
          'Neige fraîche',
          `${Math.round(weather.recentSnow)} cm de neige au sommet sur les deux derniers jours et aujourd’hui, d’après le modèle (celle d’aujourd’hui est une prévision). Le risque d’avalanche monte avec la neige fraîche et le vent\u00a0: laisse-lui deux ou trois jours pour se stabiliser.`,
          'danger',
        );
      else if (coming.snow >= 20)
        add(
          'Neige à venir',
          `${Math.round(coming.snow)} cm prévus ${coming.name}\u00a0: le risque d’avalanche montera avec.`,
        );
    }
    const windy = worst((d) => d.gust);
    if (windy.gust >= 50)
      add(
        'Vent fort',
        `Rafales à ${speed(windy.gust)} ${windy.name} au sommet${onSnow ? '\u00a0: froid ressenti, et le vent charge les pentes sous le vent en plaques' : '\u00a0: froid ressenti, et difficile de tenir debout sur une arête'}.`,
        windy.gust >= 80 ? 'danger' : 'watch',
      );
    const warm = days.slice(0, 2).find((d) => top > 0 && (d.zero ?? 0) >= top);
    if (fam === 'snow' && warm)
      add(
        'Dégel jusqu’en haut',
        `L’isotherme 0 °C monte à ${fmtM(warm.zero ?? 0)} ${warm.name}, au-dessus de cet itinéraire\u00a0: neige humide et lourde, avalanches de neige humide l’après-midi. Sois en bas tôt.`,
      );
    const cold = worst((d) => -d.tmin);
    if (cold.tmin <= -15)
      add(
        'Très froid',
        `${temperature(cold.tmin)} au sommet ${cold.name}, sans compter le vent\u00a0: gelures aux doigts, aux orteils et au visage. Gants de rechange, et batteries au chaud.`,
      );
    const hot = worst((d) => d.tmax);
    if (hot.tmax >= 25 && !onSnow)
      add(
        'Chaleur',
        `${temperature(hot.tmax)} au sommet ${hot.name}, plus dans la vallée\u00a0: pars à l’aube, au moins 3 litres d’eau par personne.`,
      );
    const wet = worst((d) => d.rain);
    if (wet.rain >= 10 && ['hike', 'rock', 'ferrata', 'mtb'].includes(fam))
      add(
        'Pluie',
        `${Math.round(wet.rain)} mm ${wet.name}\u00a0: le rocher et les racines mouillés glissent, les torrents montent.`,
      );
  }
  cautions.sort((a, b) => (a.tone === 'danger' ? 0 : 1) - (b.tone === 'danger' ? 0 : 1));

  if (glacier) kit.push(GLACIER_KIT);
  if (underSnow)
    kit.push(
      ...AVALANCHE_KIT,
      item('Crampons légers ou crampons, et guêtres', 'les sentiers deviennent de la glace là où l’on a marché'),
    );
  // On snowshoes a helmet is for steep or rocky ground, not for every outing.
  const snowshoes = !!doc.activities?.[0]?.startsWith('snowshoe');
  kit.push(
    ...KITS[fam].kit.map((k) =>
      snowshoes && k.name === 'Casque' ? item('Casque', 'là où le terrain est raide ou rocheux') : k,
    ),
  );
  if (fam === 'snow')
    kit.push(
      snowshoes
        ? item('Raquettes avec griffes et cales de montée, bâtons')
        : item('Peaux, et couteaux pour la neige dure'),
    );
  if (fam === 'snow' && steepSki) kit.push(item('Piolet et crampons', 'pour les passages raides ou glacés', true));
  if (fam === 'hike' && digit(r.hiking_rating) >= 4)
    kit.push(item('Casque', 'chutes de pierres en terrain raide et instable', true));
  if (fam === 'rock' && digit(r.equipment_rating) >= 3)
    kit.push(item('Friends et coinceurs', 'la voie n’est pas entièrement équipée', true));
  kit.push(...BASE);
  kit.sort((a, b) => Number(b.must) - Number(a.must));
  return { family: fam, level: level(doc, terrain, underSnow), cautions, kit, bulletin: onSnow || fam === 'alpine' };
}

// Today's bulletin for the itinerary's region, set against the steep parts of its line when they are known:
// do the aspects and altitudes the bulletin names meet the 30° slopes the line crosses?
export function dangerCaution(danger: Danger, terrain: Terrain | null): Caution {
  const { level } = danger;
  const problems = (danger.bulletin?.avalancheProblems ?? []).filter(
    (p) => !/no_distinct|favourable/.test(p.problemType),
  );
  const say = (p: Problem): string => [problemName(p), ...problemWhere(p)].join(' ');
  const steep = terrain && terrain.over30 >= 30 ? terrain : null;
  const bound = (v: string | undefined, none: number): number => (v && /^\d+$/.test(v) ? Number(v) : none); // "treeline": no limit
  const hits = steep
    ? problems.filter((p) => {
        const faces = !p.aspects?.length || !steep.touched.length || p.aspects.some((a) => steep.touched.includes(a));
        return (
          faces &&
          steep.hi >= bound(p.elevation?.lowerBound, -Infinity) &&
          steep.lo <= bound(p.elevation?.upperBound, Infinity)
        );
      })
    : [];
  // The aspects the brief names, and any smaller one where the bulletin puts the danger.
  const named = (a: string): boolean => hits.some((p) => !p.aspects?.length || p.aspects.includes(a));
  const facing = steep ? steep.touched.filter((a) => steep.aspects.includes(a) || named(a)) : [];
  const parts = steep
    ? `Les parties raides de cette ligne (${[facing.length && `orientées ${facing.map(aspectLabel).join(', ')}`, `de ${fmtM(steep.lo)} à ${fmtM(steep.hi)}`].filter(Boolean).join(', ')})`
    : '';
  const match =
    !steep || !problems.length
      ? ''
      : hits.length
        ? ` ${parts} sont là où le bulletin situe le danger${hits.length < problems.length ? `\u00a0: ${hits.map((p) => problemName(p).toLowerCase()).join(', ')}` : ''}.`
        : ` ${parts} sont hors des orientations et altitudes qu’il cite\u00a0: un risque moindre, pas nul.`;
  const advice =
    level >= 4
      ? 'À ce niveau, les avalanches partent toutes seules et atteignent le plat\u00a0: ce n’est pas un jour pour ça.'
      : level === 3
        ? steep
          ? 'Par risque 3, une seule personne suffit à déclencher une plaque, et cette ligne traverse des pentes de 30° et plus\u00a0: pas une journée pour débuter ici.'
          : 'Par risque 3, reste sous 30°, pentes au-dessus de toi comprises.'
        : level === 2
          ? 'Évite les pentes les plus raides dans les orientations qu’il cite.'
          : 'Plutôt stable\u202f; méfie-toi quand même des pentes les plus raides.';
  return {
    title: `Risque d’avalanche aujourd’hui\u00a0: ${level} ${DANGER[level - 1]?.name ?? ''}`,
    text: `Bulletin pour ${danger.region}${problems.length ? `\u00a0: ${problems.map(say).join('\u202f; ')}` : ''}.${match} ${advice} C’est le niveau le plus élevé du jour dans ce massif\u00a0: le bulletin complet est derrière le bouton ci-dessous.`,
    tone: level >= 3 ? 'danger' : 'watch',
  };
}

/** How careful to be, on a scale of 1 to 4, and what put it there. */
export interface Attention {
  step: 1 | 2 | 3 | 4;
  label: string;
  said: string;
  /** What set the step: the route first, then what today adds. */
  why: string[];
}

export const ATTENTION = [
  { label: 'Faible', color: '#4ade80', said: 'Rien de particulier signalé : la prudence de toute sortie.' },
  {
    label: 'Modérée',
    color: '#facc15',
    said: 'Demande un peu d’expérience : lis les points à surveiller avant de partir.',
  },
  {
    label: 'Élevée',
    color: '#fb923c',
    said: 'Terrain exigeant ou conditions du jour défavorables : pour des gens expérimentés et bien équipés.',
  },
  {
    label: 'Très élevée',
    color: '#ef4444',
    said: 'Un itinéraire exigeant et des dangers aujourd’hui : un autre jour ou un autre itinéraire serait plus sage.',
  },
] as const;

// The route sets the step (its grades, length, altitude: `level`), from 1 to 3; today's dangers (the cautions
// only today's forecast or bulletin brings: storms, gusts, fresh snow, avalanche risk 3) raise it one step and
// to 3 at least; an avalanche risk of 4 or 5 makes it 4. A danger the route always has (a glacier, avalanche
// terrain) is already in its step. `base` is the brief without today's forecast and bulletin.
export function attention(full: Brief, base: Brief, danger: Danger | null): Attention {
  const route = full.level.rank === null ? 1 : full.level.rank + 1;
  const always = new Set(base.cautions.map((c) => c.title));
  const todays = full.cautions.filter((c) => c.tone === 'danger' && !always.has(c.title));
  const avalanche = full.bulletin && danger ? danger.level : 0;
  let step = route;
  if (todays.length) step = Math.max(step + 1, 3);
  if (avalanche >= 4) step = 4;
  const at = Math.min(step, 4) as Attention['step'];
  const kind = ATTENTION[at - 1] ?? ATTENTION[0];
  return {
    step: at,
    label: kind.label,
    said: kind.said,
    why: [
      full.level.rank === null ? 'Itinéraire non coté' : `Itinéraire : ${full.level.label.toLowerCase()}`,
      ...todays.map((c) => c.title),
    ],
  };
}

// ---- Rendering ----

const EUROPE_BULLETINS = 'https://www.avalanches.org/';
const BULLETINS: [string, string][] = [
  ['Toute l’Europe, sur une carte', EUROPE_BULLETINS],
  ['France (Météo-France)', 'https://meteofrance.com/meteo-montagne'],
  ['Suisse (SLF, White Risk)', 'https://whiterisk.ch/fr/conditions'],
  ['Italie (AINEVA)', 'https://bollettini.aineva.it/bulletin/latest'],
  ['Autriche', 'https://lawinen.at/'],
];
const kitHtml = (kit: KitItem[]): string =>
  `<ul class="safety-kit">${kit.map((k) => `<li${k.must ? ' class="must"' : ''}><b>${escapeHtml(k.name)}</b>${k.why ? `<small>${escapeHtml(k.why)}</small>` : ''}</li>`).join('')}</ul>`;

const dayHtml = (d: Day): string =>
  `<b>${d.sky}</b> ${temperature(d.tmin)} / ${temperature(d.tmax)} · rafales ${speed(d.gust)}${d.snow >= 1 ? ` · ${Math.round(d.snow)} cm de neige` : ''}${d.zero != null ? ` · 0 °C à ${fmtM(d.zero)}` : ''}`;

// Today in one line; the next days behind a tap.
function weatherHtml(weather: Weather | null, top: number): string {
  const [today, ...next] = weather?.days ?? [];
  if (!today) return '';
  const head = `Météo${top ? ` à ${fmtM(top)}` : ' au sommet'} <small>${escapeHtml(today.name)}</small>`;
  const days = next
    .map((d) => `<div><dt>${escapeHtml(d.name.replace(/^./, (c) => c.toUpperCase()))}</dt><dd>${dayHtml(d)}</dd></div>`)
    .join('');
  return days
    ? `<details class="safety-fold" data-keep="wx"><summary><h4>${head}</h4><p class="safety-today">${dayHtml(today)}</p></summary><dl class="safety-wx">${days}</dl></details>`
    : `<h4>${head}</h4><p class="safety-today">${dayHtml(today)}</p>`;
}

// A caution is its title, its text a tap away; one that says danger shows its text from the start.
const cautionHtml = (c: Caution): string =>
  `<li data-tone="${c.tone}"><details data-keep="${escapeHtml(c.title)}"${c.tone === 'danger' ? ' open' : ''}><summary>${escapeHtml(c.title)}</summary><span>${escapeHtml(c.text)}</span></details></li>`;
const SHOWN_CAUTIONS = 3;

// How careful to be, first and in colour: the step in a disc, its word, four segments lit up to it, what it means,
// what set it, and what it was computed from.
function attentionHtml(a: Attention, today: boolean): string {
  const color = ATTENTION[a.step - 1]?.color ?? '';
  const bar = ATTENTION.map((k, i) => `<i${i < a.step ? ' class="on"' : ''} style="background:${k.color}"></i>`).join(
    '',
  );
  return `<div class="attention" style="--a:${color}">
    <div class="attention-head"><span class="attention-step">${a.step}</span><span class="attention-word"><small>Niveau d’attention</small><b>${a.label}</b></span><span class="attention-bar" role="img" aria-label="Niveau ${a.step} sur 4">${bar}</span></div>
    <p class="attention-said">${a.said}</p>
    <ul class="attention-why">${a.why.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>
    <small class="attention-from">${today ? 'D’après l’itinéraire, la météo et le bulletin du jour.' : 'D’après l’itinéraire seul, en attendant la météo du jour.'}</small>
  </div>`;
}

function briefHtml(
  b: Brief,
  {
    top = 0,
    weather = null,
    title = 'Sécurité sur cet itinéraire',
    tell = '',
    attn = null,
    today = false,
  }: {
    top?: number;
    weather?: Weather | null;
    title?: string;
    tell?: string;
    attn?: Attention | null;
    today?: boolean;
  } = {},
): string {
  const must = b.kit.filter((k) => k.must).length;
  const first = b.cautions.slice(0, SHOWN_CAUTIONS);
  const more = b.cautions.slice(SHOWN_CAUTIONS);
  const route = `<div class="safety-level" data-rank="${b.level.rank ?? ''}"><b>${b.level.label}</b><ul>${b.level.why.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>${b.level.graded ? '<small>Une cotation décrit l’itinéraire en bonnes conditions, pas aujourd’hui.</small>' : ''}</div>`;
  return `<h3>${escapeHtml(title)}</h3>
    ${attn ? `${attentionHtml(attn, today)}<details class="safety-fold" data-keep="level"><summary><h4>Ce que demande l’itinéraire</h4></summary>${route}</details>` : route}
    ${b.cautions.length ? `<h4>À surveiller</h4><ul class="safety-cautions">${first.map(cautionHtml).join('')}</ul>` : ''}
    ${more.length ? `<details class="safety-fold" data-keep="more"><summary><h4>${more.length === 1 ? 'Un autre point' : `${more.length} autres points`} à surveiller</h4></summary><ul class="safety-cautions">${more.map(cautionHtml).join('')}</ul></details>` : ''}
    ${weatherHtml(weather, top)}
    <details class="safety-fold" data-keep="kit"><summary><h4>Quoi prendre${must ? ` <small>${must} à avoir absolument</small>` : ''}</h4></summary>${kitHtml(b.kit)}</details>
    <div class="button-row">
      ${b.bulletin ? '<button type="button" class="pill" data-safety="avalanche">Risque d’avalanche du jour</button>' : ''}
      <button type="button" class="pill" data-safety="slope">Afficher les pentes sur la carte</button>
      ${tell ? `<button type="button" class="pill" data-safety="tell" data-text="${escapeHtml(tell)}">Prévenir quelqu’un</button>` : ''}
      <button type="button" class="pill primary" data-safety="guide" data-family="${b.family}">Les bases de la sécurité</button>
    </div>
    <p class="footnote">Urgence\u00a0: <b>112</b>. Calculé à partir de la cotation, du modèle de terrain sous la ligne${weather ? ' et des prévisions <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a>' : ''}. Ça ne connaît ni la neige du jour ni ton groupe\u00a0: c’est toi qui décides, et faire demi-tour est toujours permis.</p>`;
}

// ---- Today's avalanche danger where the itinerary is (the bulletins avalanche.ts shows on the map) ----

const REGION_LAYER = 'safety-regions';
let map: MapLibreMap | null = null; // given to createSafety
let day: Promise<Ratings> | null = null;
let dayAt = 0;
let regionNames: Promise<Record<string, string>> | null = null;

const regionUnder = (m: MapLibreMap, at: [number, number], rated: Record<string, number>): string | null =>
  m
    .queryRenderedFeatures(m.project(at), { layers: [REGION_LAYER] })
    .map((f) => f.id)
    .find((v): v is string => typeof v === 'string' && v in rated) ?? null;

/** Today's danger level (1 to 5; 0 no snow, -1 not rated) of the warning region under each point, null where
 *  none is known. */
// shortcut: read off the map as dangerAt does, so only points in the map's view get a level; ask the server for
// EAWS's region outlines if lists of places far from the view need it.
export async function levelsAt(points: readonly [number, number][]): Promise<(number | null)[]> {
  const m = map;
  if (!m) return points.map(() => null);
  const { ratings } = await ratingsToday(m);
  if (!m.isSourceLoaded(REGION_LAYER))
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 8000);
      m.once('idle', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  return points.map((p) => {
    const id = regionUnder(m, p, ratings);
    return id ? (ratings[id] ?? null) : null;
  });
}

// The warning region under a point, asked of an invisible layer of EAWS's regions once its tiles are in and
// the point is on screen. Regions no longer in force have no level today: that is how they are left out.
function regionAt(m: MapLibreMap, lon: number, lat: number, rated: Record<string, number>): Promise<string | null> {
  return new Promise((resolve) => {
    let tries = 0;
    const done = (id: string | null): void => {
      clearTimeout(timer);
      m.off('idle', look);
      resolve(id);
    };
    const look = (): void => {
      const id = regionUnder(m, [lon, lat], rated);
      if (id || ++tries >= 6) done(id);
    };
    // A map that stays still never goes idle again: give up rather than keep a listener per brief.
    const timer = setTimeout(() => done(null), 20000);
    m.on('idle', look);
    look();
  });
}

/** Today's ratings, asked again after half an hour, and the invisible layer of regions they are read on. */
function ratingsToday(m: MapLibreMap): Promise<Ratings> {
  if (!day || Date.now() - dayAt > 30 * 60000) {
    // bulletins are rewritten through the day; the server keeps them 30 minutes
    dayAt = Date.now();
    const asked = (day = api<Ratings>('/api/avalanche/ratings'));
    asked.catch(() => {
      if (day === asked) day = null;
    });
  }
  if (!m.getSource(REGION_LAYER)) {
    m.addSource(REGION_LAYER, regionSource());
    m.addLayer({
      id: REGION_LAYER,
      type: 'fill',
      source: REGION_LAYER,
      'source-layer': LAYER,
      paint: { 'fill-opacity': 0 },
    });
  }
  return day;
}

/** Today's level and bulletin of the warning region under a point; null outside every region, or before
 *  createSafety has given the map. */
export async function dangerAt(lon: number, lat: number): Promise<Danger | null> {
  const m = map;
  if (!m) return null;
  const { date, ratings } = await ratingsToday(m);
  const id = await regionAt(m, lon, lat, ratings);
  if (!id) return null;
  regionNames ??= fetchRegionNames().catch(() => ({}));
  const [bulletin, names] = await Promise.all([bulletinFor(date, id), regionNames]);
  return { id, region: names[id] ?? id, level: ratings[id] ?? -1, bulletin };
}

// Fills `el` with the brief, at once, then again when the forecast for the top and today's bulletin come in.
const shown = new WeakMap<HTMLElement, number>();
export function showBrief(
  el: HTMLElement | null,
  doc: SafetyDoc,
  terrain: Terrain | null = null,
  title?: string,
): void {
  if (!el) return;
  const seq = (shown.get(el) ?? 0) + 1; // a newer call for this element wins
  shown.set(el, seq);
  const top = doc.elevation_max ?? terrain?.max ?? 0;
  // What to send to the person who stays home; the times are theirs to fill in.
  const tell = doc.title
    ? `Je pars faire «\u00a0${doc.title}\u00a0»${terrain?.hours ? `, environ ${formatDuration(terrain.hours)} de progression hors pauses` : ''}. Je pars à … et je devrais être de retour vers …. Sans nouvelles de moi à …, appelle le 112.`
    : '';
  let weather: Weather | null = null;
  let danger: Danger | null = null;
  const render = (): Brief => {
    const b = brief(doc, { terrain, weather, danger });
    const attn = attention(b, brief(doc, { terrain }), danger);
    el.hidden = false;
    redraw(el, briefHtml(b, { top, weather, title, tell, attn, today: Boolean(weather || danger) }));
    return b;
  };
  const fresh = (): boolean => shown.get(el) === seq && el.isConnected;
  const first = render();
  const lat = terrain?.lat ?? doc.lat;
  const lon = terrain?.lon ?? doc.lon;
  if (typeof lat !== 'number' || typeof lon !== 'number') return;
  forecast(lat, lon, top).then(
    (w) => {
      weather = w;
      if (fresh()) render();
    },
    () => {},
  );
  if (first.bulletin) {
    dangerAt(lon, lat).then(
      (d) => {
        danger = d;
        if (d && fresh()) render();
      },
      () => {},
    );
  }
}

// The European avalanche danger scale, levels 1 to 5, with what each asks of a beginner.
const DANGER: readonly { name: string; color: string; advice: string }[] = [
  {
    name: 'Faible',
    color: '#ccff66',
    advice: 'Stable en général. Méfie-toi quand même des pentes les plus raides et les plus extrêmes.',
  },
  {
    name: 'Limité',
    color: '#ffff00',
    advice:
      'Stable presque partout. Évite les pentes très raides (plus de 40°) dans les orientations que cite le bulletin.',
  },
  {
    name: 'Marqué',
    color: '#ff9900',
    advice:
      'Le niveau de la plupart des accidents. Un seul skieur suffit à déclencher une plaque. Reste sous 35°\u202f; les débutants sous 30°, pentes au-dessus d’eux comprises.',
  },
  {
    name: 'Fort',
    color: '#ff0000',
    advice:
      'Avalanches spontanées probables, jusqu’au plat. Reste sous 30° et loin de tout ce qui est raide\u00a0: pour les débutants, une journée sur les pistes.',
  },
  { name: 'Très fort', color: '#1a1a1a', advice: 'Ne va pas en montagne.' },
];
const RESCUE = [
  ['Partout en Europe', '112'],
  ['France', '112'],
  ['Suisse', '144, Rega 1414'],
  ['Italie', '112 ou 118'],
  ['Autriche', '140'],
];

function guideHtml(): string {
  const list = (items: string[]): string => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
  return `<header><h2 id="safety-guide-title">Les bases de la sécurité</h2><button type="button" class="icon-btn" data-close aria-label="Fermer"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button></header>
  <div class="safety-guide-body text">
    <p class="lead">Tu débutes en montagne\u202f? Voici, en court, ce que font les gens d’expérience avant et pendant chaque sortie. Chaque itinéraire de Rimaye a aussi sa propre rubrique sécurité\u00a0: à qui il s’adresse, ce qu’il faut surveiller, la météo au sommet et quoi prendre.</p>

    <h3>Avant de partir</h3>
    ${list([
      '<b>Choisis pour la personne la moins à l’aise</b> du groupe, et pour les conditions du jour, pas pour le sommet dont tu as envie.',
      '<b>La météo</b> à l’altitude où tu vas\u00a0: vent, température, isotherme 0 °C, orages.',
      '<b>Le bulletin d’avalanche</b> dès qu’il y a de la neige au sol, la veille au soir et le matin.',
      '<b>Préviens quelqu’un</b>\u00a0: où tu vas, par quel itinéraire, et quand tu seras de retour.',
      '<b>Un plan B et une heure de demi-tour</b> décidés à la maison, quand tu as encore les idées claires.',
      '<b>Jamais seul</b> sur la neige ou sur un glacier, et restez à vue les uns des autres.',
    ])}

    <h3>Neige\u00a0: l’échelle de risque d’avalanche</h3>
    <table class="safety-scale"><tbody>${DANGER.map((d, i) => `<tr><th><i style="background:${d.color}"></i>${i + 1} ${d.name}</th><td>${d.advice}</td></tr>`).join('')}</tbody></table>
    <p>En Hiver, l’outil <b>Pente</b> de la carte montre aussi le niveau du jour, massif par massif. Le bulletin cite aussi les <b>orientations</b> (le côté vers lequel la pente regarde) et les <b>altitudes</b> où se trouve le danger\u00a0: la rubrique sécurité d’un itinéraire te dit quelles orientations et quelles altitudes ont ses parties raides.</p>
    <p class="safety-links">${BULLETINS.map(([name, url]) => `<a href="${url}" target="_blank" rel="noopener">${name}</a>`).join('')}</p>

    <h3>Lire la pente</h3>
    ${list([
      '<b>30°, c’est la limite.</b> Les avalanches de plaque partent sur des pentes de 30° et plus. L’outil Pente les colore sur la carte dès que tu zoomes\u00a0: jaune à partir de 30°, orange à partir de 35°, rouge à partir de 40°. Le profil d’un itinéraire reprend les mêmes couleurs.',
      '<b>Regarde au-dessus de toi.</b> Une trace à plat sous une pente raide, c’est aussi du terrain avalancheux.',
      '<b>Les pièges de terrain.</b> Couloirs, lits de torrent et pieds de pente ensevelissent profond\u202f; des barres en dessous transforment une petite coulée en chute.',
      '<b>Signaux d’alarme\u00a0: demi-tour.</b> Avalanches récentes autour, un «\u00a0whoumf\u00a0» sous les pieds, des fissures qui partent de tes skis, de la neige fraîche avec du vent, un réchauffement rapide.',
      '<b>Dans une pente raide</b>, passez un par un, à 10 m ou plus les uns des autres à la montée, et regroupez-vous là où rien ne peut vous atteindre.',
    ])}

    <h3>Quoi prendre</h3>
    <p>Sur la neige, les trois en orange ne sont pas facultatifs, et chacun porte les trois. Un DVA sans pelle ni sonde trouve une personne que tu ne peux pas dégager. Entraîne-toi à la recherche avant la saison\u00a0: après 15 minutes sous la neige, les chances chutent vite, donc les secours, c’est ton groupe, pas l’hélicoptère.</p>
    ${Object.entries(KITS)
      .map(
        ([id, k]) =>
          `<details data-family="${id}"><summary>${k.title}</summary>${kitHtml([...k.kit, ...(id === 'other' ? BASE : [])])}${id === 'other' ? '' : '<p class="footnote">Plus tout ce qui figure sous «\u00a0Toute sortie\u00a0».</p>'}</details>`,
      )
      .join('')}

    <h3>L’été a ses propres pièges</h3>
    ${list([
      '<b>Les orages</b> se forment l’après-midi\u00a0: pars tôt, quitte sommets, arêtes et câbles de via ferrata en début d’après-midi.',
      '<b>Les névés</b> tiennent sur les versants à l’ombre jusqu’en juillet\u00a0: durs le matin, et une glissade ne s’y arrête pas.',
      '<b>Les glissades tuent plus de randonneurs que tout le reste</b>\u00a0: de vraies semelles, des bâtons, et de la prudence sur l’herbe et le rocher mouillés.',
      '<b>La chaleur et l’eau</b>\u00a0: les sources indiquées sur la carte sont souvent à sec en fin d’été.',
      '<b>Les chiens de protection des troupeaux</b>\u00a0: contourne le troupeau, lentement, sans lever les bâtons\u202f; descends du vélo.',
    ])}

    <h3>Quand la journée tourne</h3>
    ${list([
      '<b>Fais demi-tour à l’heure que tu t’es fixée</b>, sommet ou pas. La plupart des accidents arrivent tard, fatigué, à la descente.',
      '<b>Brouillard ou jour blanc\u00a0:</b> arrête-toi et repère-toi sur la carte (le GPS marche sans réseau). Reviens par où tu es venu\u202f; ne descends jamais dans un vallon que tu ne connais pas, ils finissent en barres.',
      '<b>L’orage est sur toi\u00a0:</b> quitte sommets et arêtes, éloigne-toi des câbles, des arbres isolés et de l’eau. Pose bâtons et piolet à l’écart, accroupis-toi sur ton sac, pieds joints, et espacez-vous.',
      '<b>Quelqu’un a froid\u00a0:</b> des frissons, des gestes maladroits, plus un mot, c’est l’hypothermie qui commence. À l’abri du vent, des couches sèches, quelque chose de chaud et de sucré, et jamais seul.',
      '<b>Pris par la nuit\u00a0:</b> allume la frontale, reste sur le chemin que tu connais, préviens la personne qui t’attend.',
    ])}

    <h3>Si ça tourne mal</h3>
    <p><button type="button" class="pill" data-safety="position">Afficher ma position</button><output id="safety-position" class="safety-position"></output></p>
    <table class="safety-scale"><tbody>${RESCUE.map(([where, n]) => `<tr><th>${where}</th><td><b>${n}</b></td></tr>`).join('')}</tbody></table>
    ${list([
      '<b>Dis</b> où tu es (les coordonnées ou le nom sur la carte, et l’altitude), ce qui s’est passé, combien de personnes, la météo sur place, et ton numéro. Ensuite, garde le téléphone libre et au chaud.',
      '<b>Pas de réseau\u00a0:</b> le 112 passe par n’importe quel opérateur, alors essaie quand même, puis monte sur une crête ou envoie deux personnes chercher du secours.',
      '<b>Pour l’hélicoptère\u00a0:</b> les deux bras levés en Y veulent dire «\u00a0oui, nous avons besoin d’aide\u00a0»\u202f; un bras levé et l’autre baissé, «\u00a0non\u00a0». Tiens tout ce qui est léger, et accroupis-toi quand il approche.',
      '<b>Avalanche\u00a0:</b> regarde où la personne disparaît, passez tous les DVA en recherche, appelle le 112 en commençant la recherche, sonde, puis creuse en partant de l’aval de la sonde.',
      '<b>Garde le blessé au chaud</b>, isolé de la neige, et ne le laisse pas seul.',
    ])}

    <h3>Apprends pour de vrai</h3>
    <p>Lire, c’est un début, pas une formation. Les clubs alpins (FFCAM, CAS, CAI, ÖAV, DAV) et les guides de haute montagne proposent des stages avalanche et des premières sorties\u00a0: un week-end avec eux vaut plus que n’importe quelle app, celle-ci comprise.</p>
    <p class="footnote">Les rubriques sécurité de Rimaye sont calculées à partir des cotations écrites par les communautés Camptocamp et Skitour, d’un modèle de terrain et de prévisions météo. Elles peuvent se tromper et ne voient pas la neige\u00a0: sur le terrain, la décision t’appartient.</p>
  </div>`;
}

// The guide (a dialog over everything, so an open itinerary stays open under it) and the buttons that open it.
export function createSafety(m: MapLibreMap, { showSlope }: { showSlope: () => void }): void {
  map = m;
  const dialog = document.createElement('dialog');
  dialog.className = 'safety-guide glass';
  dialog.setAttribute('aria-labelledby', 'safety-guide-title');
  document.body.append(dialog);
  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // Esc closes the guide, not the itinerary under it
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog || closest(e, '[data-close]')) dialog.close(); // the backdrop is the dialog itself
  });

  document.addEventListener('click', (e) => {
    const b = closest(e, '[data-safety]');
    if (!b) return;
    // "slope" turns on the slope shading alone, "avalanche" the Relief card's Slope button, if not on already.
    if (b.dataset.safety === 'slope') return showSlope();
    // The plan, for the person who stays home: the share sheet, or the clipboard where there is none.
    if (b.dataset.safety === 'tell') {
      const text = `${b.dataset.text}\n${shareable()}`;
      if (navigator.share) navigator.share({ text }).catch(() => {});
      else
        navigator.clipboard.writeText(text).then(
          () => toast('Message copié\u00a0: colle-le à quelqu’un et complète tes horaires'),
          () => toast('Impossible de copier le message'),
        );
      return;
    }
    // Coordinates to read out to the rescue.
    if (b.dataset.safety === 'position') {
      const out = dialog.querySelector<HTMLElement>('#safety-position');
      if (!out) return;
      out.textContent = 'Recherche de ta position…';
      navigator.geolocation.getCurrentPosition(
        ({ coords: c }) => {
          out.textContent = `${Math.abs(c.latitude).toFixed(5)}° ${c.latitude >= 0 ? 'N' : 'S'}, ${Math.abs(c.longitude).toFixed(5)}° ${c.longitude >= 0 ? 'E' : 'O'}${c.altitude == null ? '' : ` · altitude ${fmtM(c.altitude)}`} · précision ${fmtM(c.accuracy)}`;
        },
        (err) => {
          out.textContent = `Pas de position (${err.message}). Donne le nom le plus proche sur la carte et ton altitude.`;
        },
        { enableHighAccuracy: true, timeout: 20000 },
      );
      return;
    }
    if (b.dataset.safety !== 'guide') {
      const tool = document.querySelector<HTMLElement>(`[data-tool="${b.dataset.safety}"]`);
      if (!tool) window.open(EUROPE_BULLETINS, '_blank', 'noopener');
      else if (tool.getAttribute('aria-pressed') !== 'true') tool.click();
      return;
    }
    if (!dialog.innerHTML) dialog.innerHTML = guideHtml();
    const fam = b.dataset.family ?? (document.body.dataset.season === 'winter' ? 'snow' : 'hike');
    dialog.querySelectorAll('details').forEach((d) => (d.open = d.dataset.family === fam));
    dialog.showModal();
    dialog.scrollTop = 0;
  });
}
