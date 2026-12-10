// Safety: for an itinerary (or a line drawn in Plan), what to watch and what to bring, worked out from its
// activity, its grades, the terrain under its line, the season and the forecast at its top; and the basics
// for people who are starting (the guide). A reading aid: it knows neither today's snowpack nor the group.
import type { Map as MapLibreMap } from 'maplibre-gl';
import { closest, escapeHtml, fmtKm, fmtM, toast } from './ui.ts';
import { sunTimes, formatDuration } from './geo.ts';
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
}
export interface Weather {
  days: Day[];
  recentSnow: number;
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
  daily: {
    time: string[];
    weather_code: number[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    wind_gusts_10m_max: number[];
    snowfall_sum: (number | null)[];
    rain_sum: (number | null)[];
  };
  hourly?: { freezing_level_height?: (number | null)[] };
}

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

const LEVELS = ['Beginner terrain', 'Some experience needed', 'For experienced parties'];
const SKI = [
  '',
  'slopes under 30°, wide and open',
  'slopes up to 35°, nothing technical',
  'ski mountaineering starts here: long 35° slopes, short passages at 40–45°',
  'steep skiing: 40° held for long, passages at 45–50°',
  'extreme skiing: 45–50° and more, held for long',
];
const SKI_EXPO = [
  '',
  '',
  'rock bands or obstacles below the slope, a fall can injure badly',
  'cliffs below, a fall is likely fatal',
  'a fall is fatal',
];
const HIKE = [
  '',
  'marked, well-built path',
  'continuous path, steep in places, a fall is possible',
  'path not always visible, exposed passages, hands for balance',
  'alpine hiking: no path in places, hands needed, exposed ground, snowfields',
  'demanding alpine hiking: pathless, easy climbing, exposed',
  'difficult alpine hiking: climbing, very exposed, unmarked',
];
const GEAR_IN_PLACE = [
  '',
  'bolted',
  'partly bolted, carry some protection',
  'little fixed gear, you place your own protection',
  'no fixed gear, you protect everything yourself',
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
    if (band) at(Math.min(band, 3) - 1, `Ski grade ${r.ski_rating}: ${SKI[Math.min(band, 5)]}.`);
    if (r.snowshoe_rating)
      at(upTo2(digit(r.snowshoe_rating)), `Snowshoe grade ${r.snowshoe_rating} on a scale of R1 to R5.`);
    const expo = digit(r.ski_exposition);
    if (expo >= 2) at(expo === 2 ? 1 : 2, `Exposure ${r.ski_exposition}: ${SKI_EXPO[Math.min(expo, 4)]}.`);
    // Never more than 1 from the terrain alone: a drawn line can sit tens of metres off the real track.
    if ((terrain?.over30 ?? 0) >= 30)
      at(1, 'It crosses avalanche terrain: it needs someone who can read the bulletin and the slope.');
  } else if (fam === 'hike') {
    const t = digit(r.hiking_rating);
    if (t) at(upTo2(t), `Hiking grade ${r.hiking_rating}: ${HIKE[Math.min(t, 6)]}.`);
    if (underSnow)
      at(1, 'Under snow at this time of year: a winter route, for someone who can read the bulletin and the slope.');
  } else if (fam === 'alpine') {
    const g = r.global_rating;
    at(
      g?.startsWith('F') ? 1 : g ? 2 : 1,
      g
        ? `Alpine grade ${g}: ${g.startsWith('F') ? 'easy for mountaineering, which still means a rope, a glacier or scrambling' : g.startsWith('PD') ? 'not very difficult, for a party that already climbs and moves roped' : 'real climbing or steep snow, sustained'}.`
        : 'Mountaineering: rope, crampons or glacier skills are part of it.',
    );
  } else if (fam === 'rock') {
    at(
      1,
      `Rock climbing${r.rock_free_rating ? `, free grade ${r.rock_free_rating}` : ''}: belaying and abseiling are part of it.`,
    );
    const p = digit(r.equipment_rating);
    if (p) at(p >= 3 ? 2 : 1, `Fixed gear ${r.equipment_rating}: ${GEAR_IN_PLACE[Math.min(p, 4)]}.`);
    if (digit(r.exposition_rock_rating) >= 3)
      at(2, `Protection ${r.exposition_rock_rating}: a fall can be long or hit something.`);
  } else if (fam === 'ice') {
    at(
      digit(r.ice_rating) >= 4 ? 2 : 1,
      `Ice climbing${r.ice_rating ? `, grade ${r.ice_rating}` : ''}: the ice is different every day, and so is what hangs above it.`,
    );
  } else if (fam === 'ferrata') {
    const k = digit(r.via_ferrata_rating);
    if (k) at(upTo2(k), `Via ferrata grade ${r.via_ferrata_rating} on a scale of K1 to K6.`);
  } else if (fam === 'mtb') {
    const m = digit(r.mtb_down_rating);
    if (m) at(upTo2(m), `Descent grade ${r.mtb_down_rating} on a scale of V1 to V5.`);
  }
  const commit = roman(r.engagement_rating);
  if (commit >= 3)
    at(
      commit >= 4 ? 2 : 1,
      `Commitment ${r.engagement_rating}: ${commit >= 4 ? 'remote, hard to retreat from' : 'a long route, retreat is not simple'}.`,
    );
  const risk = digit(r.risk_rating);
  if (risk >= 2) at(risk >= 3 ? 2 : 1, `Objective danger ${r.risk_rating}: seracs or rockfall nobody controls.`);
  const up = doc.height_diff_up ?? terrain?.gain ?? 0;
  if (up > 1200) at(up > 1800 ? 2 : 1, `${fmtM(up)} of ascent: a ${up > 1800 ? 'very ' : ''}long day.`);
  const top = doc.elevation_max ?? terrain?.max ?? 0;
  if (top >= 3000) at(1, `Top at ${fmtM(top)}: thinner air, colder, further from help.`);
  const graded = Object.keys(r).length > 0;
  if (!ranks.length)
    return {
      rank: null,
      label: 'Not graded',
      why: [
        'Nothing grades this one: judge it from the description, the slopes and the outings you have already done.',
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
    ? 'thunderstorms'
    : c >= 85
      ? 'snow showers'
      : c >= 80
        ? 'showers'
        : c >= 71
          ? 'snow'
          : c >= 51
            ? 'rain'
            : c >= 45
              ? 'fog'
              : c >= 3
                ? 'overcast'
                : c >= 1
                  ? 'some cloud'
                  : 'clear';

// Open-Meteo's answer as { days: today and the two after, recentSnow: the model's cm from the day before
// yesterday to the end of today, today's forecast included }.
export function weatherOf(m: Meteo): Weather {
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
          ? 'today'
          : k === 1
            ? 'tomorrow'
            : `on ${new Date(`${iso}T12:00:00`).toLocaleDateString('en', { weekday: 'long' })}`,
      sky: sky(code),
      storm: code >= 95,
      tmin: d.temperature_2m_min[i]!,
      tmax: d.temperature_2m_max[i]!,
      gust: d.wind_gusts_10m_max[i]!,
      snow: d.snowfall_sum[i] ?? 0,
      rain: d.rain_sum[i] ?? 0,
      zero: z.length ? Math.max(...z) : null,
    };
  });
  return { days, recentSnow: d.snowfall_sum.slice(0, PAST + 1).reduce<number>((a, b) => a + (b ?? 0), 0) };
}

const forecasts = new Map<string, { at: number; asked: Promise<Weather> }>();
/** The forecast at a point and altitude (metres, null for the ground's own): today and the two days after. */
// One request per place (to the kilometre) and altitude band, kept an hour: dragging a planner point does not
// ask again, and a tab left open overnight does not show yesterday's forecast as today's.
export function forecast(lat: number, lon: number, alt: number | null): Promise<Weather> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)},${Math.round((alt ?? 0) / 100)}`;
  const kept = forecasts.get(key);
  if (kept && Date.now() - kept.at < 3600e3) return kept.asked;
  const asked = openMeteoForecast<Meteo>(
    {
      latitude: lat.toFixed(2),
      longitude: lon.toFixed(2),
      elevation: alt ? Math.round(alt / 100) * 100 : undefined,
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,wind_gusts_10m_max,snowfall_sum,rain_sum',
      hourly: 'freezing_level_height',
      past_days: PAST,
      forecast_days: 3,
    },
    10000,
  )
    .then(weatherOf)
    .catch((err: unknown) => {
      if (forecasts.get(key)?.asked === asked) forecasts.delete(key); // the next itinerary opened here tries again
      throw err;
    });
  forecasts.set(key, { at: Date.now(), asked });
  return asked;
}

// ---- What to bring ----

const item = (name: string, why = '', must = false): KitItem => ({ name, why, must });
const AVALANCHE_KIT = [
  item('Avalanche transceiver (DVA)', 'worn on your body, switched on at the car, checked on every person', true),
  item('Shovel', 'metal blade: a buried person is under a metre of hard snow', true),
  item('Probe', '240 cm or more, to find the person before you dig', true),
];
const GLACIER_KIT = item(
  'Glacier kit: rope, harness, crevasse-rescue gear, crampons and ice axe',
  'and people who have practised the rescue',
  true,
);
const BASE = [
  item(
    'Phone, charged, with the map and the line saved offline',
    'most valleys have no signal; 112 tries every network',
  ),
  item('First-aid kit and a survival blanket'),
  item('Headlamp', 'a twisted ankle turns a short day into a night'),
  item(
    'Warm layer, wind and rain jacket, hat and gloves',
    'it gets 6 to 7 °C colder per 1,000 m climbed, before the wind',
  ),
  item('Water and food', 'more than you think you need'),
  item('Sunglasses and sunscreen'),
];
const KITS: Record<Family, { title: string; kit: KitItem[] }> = {
  snow: {
    title: 'Ski touring and snowshoeing',
    kit: [
      ...AVALANCHE_KIT,
      item('Helmet', 'on skis: falls, trees, and rocks under thin snow', true),
      item('Goggles and spare gloves', 'wind and wet gloves end days early'),
      item('Airbag pack if you have one', 'it helps you stay on top; it replaces none of the three above'),
    ],
  },
  hike: {
    title: 'Hiking and trail running',
    kit: [
      item('Shoes with a real sole', 'most accidents are slips', true),
      item('Poles', 'balance and knees on the way down'),
    ],
  },
  alpine: {
    title: 'Mountaineering',
    kit: [
      item('Helmet', 'rockfall and ice fall', true),
      item('Harness, rope and belay device', '', true),
      item('Crampons and ice axe', '', true),
      item('Protection, slings and ice screws as the route’s Gear section lists'),
    ],
  },
  rock: {
    title: 'Rock climbing',
    kit: [
      item('Helmet', '', true),
      item('Harness, belay device and a rope long enough for the abseils', '', true),
      item('Quickdraws, slings and a spare carabiner to retreat on', '', true),
    ],
  },
  ice: {
    title: 'Ice climbing',
    kit: [
      item('Two ice tools and crampons', '', true),
      item('Helmet', 'ice falls from the leader and from above', true),
      item('Harness, rope and ice screws', '', true),
      ...AVALANCHE_KIT.map((k) => ({ ...k, why: 'gullies collect avalanches', must: false })),
    ],
  },
  ferrata: {
    title: 'Via ferrata',
    kit: [
      item('Via ferrata lanyard with an energy absorber', 'a plain sling or a rope tail breaks in a fall', true),
      item('Harness', '', true),
      item('Helmet', '', true),
      item('Gloves'),
    ],
  },
  mtb: {
    title: 'Mountain biking',
    kit: [item('Helmet', '', true), item('Gloves and knee pads'), item('Tube, pump, multitool and a chain link')],
  },
  other: { title: 'Any day out', kit: [] },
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
      'Under snow at this time of year',
      `Above about 1,500 m paths are buried from November to April: this is a winter route today, with avalanche terrain, ice and short days. Take the winter kit below or choose something lower.`,
      'danger',
    );
  if (onSnow) {
    // Not for a summer path under snow: its steep metres would count the snow-free ground low down.
    if (terrain && !underSnow && over30 >= 30) {
      const where = [
        terrain.aspects.length && `facing ${terrain.aspects.join(', ')}`,
        Number.isFinite(terrain.lo) && `between ${fmtM(terrain.lo)} and ${fmtM(terrain.hi)}`,
      ]
        .filter(Boolean)
        .join(', ');
      add(
        'Avalanche terrain',
        `${fmtKm(terrain.over30)} of the line as drawn crosses slopes of 30° or more${where ? ` (${where})` : ''}, steepest ${Math.round(terrain.steepest)}°. Most slab avalanches start between 30° and 45°: compare those aspects and altitudes with today’s bulletin.`,
        'danger',
      );
    } else if (terrain && !underSnow)
      add(
        'Slopes above the line',
        `On the terrain model, read every ${fmtM(terrain.step)} or so along it, the line itself stays under 30°, but a slope above you can release onto it. Show the slopes on the map and look at what hangs over the track.`,
      );
    else
      add(
        'Avalanche terrain',
        'Slopes of 30° and more are avalanche terrain, and so is the ground below them. Show the slopes on the map to see where this itinerary meets them.',
      );
    const facing = doc.orientations?.length
      ? ` It faces ${doc.orientations.join(', ')}${top ? ` and tops out at ${fmtM(top)}` : ''}.`
      : '';
    if (bulletin) cautions.push(dangerCaution(bulletin, underSnow ? null : terrain));
    else
      add(
        'Read the avalanche bulletin',
        `The evening before and again in the morning: the danger level, and the aspects and altitudes it names.${facing} At level 3, beginners keep to slopes under 30°, the slopes above them included.`,
      );
    if (month >= 3 && month <= 6)
      add(
        'Spring snow',
        'It freezes hard at night and turns wet by midday: start at dawn and be off sunny slopes before they soften. A slip on frozen morning snow does not stop.',
      );
  }
  const expo = digit(r.ski_exposition);
  if (expo >= 2)
    add(
      `Exposed (${r.ski_exposition})`,
      `${SKI_EXPO[Math.min(expo, 4)]!.replace(/^./, (c) => c.toUpperCase())}. No falling here: turn back if the snow is hard or the visibility poor.`,
      expo >= 3 ? 'danger' : 'watch',
    );
  if (fam === 'snow' && (steepSki || over40 >= 50))
    add(
      'Steep passages',
      `${over40 >= 50 ? `${fmtKm(over40)} of the line as drawn is on slopes over 40°${steepSki ? '' : `${r.ski_rating ? ', more than the grade suggests' : ''}: check it on the map with the slope shading`}. ` : ''}On hard snow a fall on a steep slope does not stop${steepSki ? ': take an ice axe and crampons, and know how to use them' : ''}.`,
    );
  if (glacier)
    add(
      'Glacier',
      'This route crosses a glacier: crevasses hide under snow bridges, weakest in the afternoon and after warm nights. Go roped, with people who have practised crevasse rescue.',
      'danger',
    );
  else if (glacierGear == null && top >= 3000 && ['snow', 'alpine', 'hike'].includes(fam))
    add(
      'Possibly a glacier',
      `It reaches ${fmtM(top)}: check the description and the map for a glacier. On one you need a rope, a harness and crevasse-rescue skills.`,
    );
  if (fam === 'hike') {
    const t = digit(r.hiking_rating);
    if (t >= 4)
      add(
        'Hands-on, exposed ground',
        'Passages where you use your hands and where a slip has consequences. Not for a wet day, and not for someone afraid of heights.',
        'danger',
      );
    if (over40 >= 100)
      add(
        'Steep hillside',
        `${fmtKm(over40)} of the line crosses slopes over 40°: a slip there does not stop. Care when it is wet, icy or under old snow.`,
      );
    if ((month === 5 || month === 6) && top >= 2000)
      add(
        'Old snow',
        'Snowfields stay on shaded slopes and in gullies until early summer: hard in the morning, sometimes hollow over streams. Without an ice axe and crampons, go around or turn back.',
      );
    if (month >= 6 && month <= 9)
      add(
        'Afternoon thunderstorms',
        'In summer they build after midday: be off summits and ridges by early afternoon, and start early.',
      );
  }
  // Has anyone been there lately? Routes only: an outing is itself the report.
  if (doc.kind === 'route' && doc.recent_outings && (onSnow || fam === 'alpine')) {
    const last = doc.recent_outings[0];
    const when = last?.date ? new Date(`${last.date}T12:00:00`) : null;
    const age = when ? Math.round((date.getTime() - when.getTime()) / 86400000) : Infinity;
    if (age > 21)
      add(
        'No recent report',
        `${when ? `The last outing reported on this route dates from ${when.toLocaleDateString('en', { month: 'long', year: 'numeric' })}` : 'No outing is reported on this route'}: nobody has confirmed how it is now. The Explore tab lists the latest outings around it.`,
      );
    else if (last?.condition === 'poor' || last?.condition === 'awful')
      add(
        'Poor conditions reported',
        `The latest outing here, ${age <= 0 ? 'today' : age === 1 ? 'yesterday' : `${age} days ago`}, found ${last.condition} conditions: read it under “Latest outings on this route”.`,
      );
  }
  if (fam === 'alpine') {
    if (bulletin) cautions.push(dangerCaution(bulletin, null));
    add(
      'Start in the night, be down early',
      'Snow bridges and frozen rock hold while it is cold. As the day warms, stones fall and the snow gives way.',
    );
    add('Rockfall', 'Helmet on from the approach. Do not stop in gullies, and do not climb under another party.');
  }
  if (fam === 'rock') {
    add(
      'Know the way down',
      'Most accidents happen on the descent: read it before you start, knot the rope ends on every abseil.',
    );
    if (digit(r.equipment_rating) >= 3)
      add(
        'You place the protection',
        `Fixed gear ${r.equipment_rating}: bring cams and nuts and know how to build a belay.`,
      );
  }
  if (fam === 'ice')
    add(
      'Ice and what hangs above it',
      'Check the ice the same week (recent outings), not after a thaw or a sharp cold snap. Gullies are avalanche paths: read the bulletin.',
      'danger',
    );
  if (fam === 'ferrata')
    add(
      'Never in a thunderstorm',
      'The cable is a lightning conductor. Always two carabiners on the cable, one person per section between anchors.',
      'danger',
    );
  if (fam === 'mtb')
    add(
      'Shared trails',
      'Walkers have priority. Brake before the blind corners, and walk what you cannot see the end of.',
    );
  if (top >= 3000)
    add(
      'Altitude',
      'Above 3,000 m you go slower and it is much colder. Headache, nausea or unusual tiredness: stop climbing; if it does not pass, go down.',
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
          'Longer than today’s daylight',
          `About ${formatDuration(terrain.hours)} of moving time before breaks, and the sun is up from ${hm(rise)} to ${hm(set)}. Start before dawn with a headlamp, or choose something shorter.`,
          'danger',
        );
      else if (need > daylight * 0.6)
        add(
          'Start early',
          `About ${formatDuration(terrain.hours)} of moving time before breaks, and the sun sets at ${hm(set)}. Leave by ${hm(leave)} to be down in daylight.`,
        );
    }
  }

  if (weather?.days.length) {
    const days = weather.days;
    const worst = (f: (d: Day) => number): Day => days.reduce((a, b) => (f(b) > f(a) ? b : a));
    const storm = days.find((d) => d.storm);
    if (storm)
      add(
        'Thunderstorms',
        `Forecast ${storm.name}: be off summits, ridges and cables by midday, or choose another day.`,
        'danger',
      );
    if (onSnow || fam === 'alpine') {
      const coming = worst((d) => d.snow);
      if (weather.recentSnow >= 20)
        add(
          'Fresh snow',
          `${Math.round(weather.recentSnow)} cm of snow at the top over the last two days and today, as the model has it (today’s is forecast). The avalanche danger rises with new snow and wind: give it two or three days to settle.`,
          'danger',
        );
      else if (coming.snow >= 20)
        add(
          'Snow coming',
          `${Math.round(coming.snow)} cm forecast ${coming.name}: the avalanche danger will rise with it.`,
        );
    }
    const windy = worst((d) => d.gust);
    if (windy.gust >= 50)
      add(
        'Strong wind',
        `Gusts to ${Math.round(windy.gust)} km/h ${windy.name} at the top${onSnow ? ': wind chill, and the wind loads lee slopes with slabs' : ': wind chill, and hard to stand on a ridge'}.`,
        windy.gust >= 80 ? 'danger' : 'watch',
      );
    const warm = days.slice(0, 2).find((d) => top > 0 && (d.zero ?? 0) >= top);
    if (fam === 'snow' && warm)
      add(
        'Thaw to the top',
        `0 °C climbs to ${fmtM(warm.zero ?? 0)} ${warm.name}, above this itinerary: wet, heavy snow and wet avalanches in the afternoon. Be down early.`,
      );
    const cold = worst((d) => -d.tmin);
    if (cold.tmin <= -15)
      add(
        'Very cold',
        `${celsius(cold.tmin)} at the top ${cold.name}, before wind chill: frostbite on fingers, toes and face. Spare gloves, and batteries kept warm.`,
      );
    const hot = worst((d) => d.tmax);
    if (hot.tmax >= 25 && !onSnow)
      add(
        'Heat',
        `${Math.round(hot.tmax)} °C at the top ${hot.name}, more in the valley: start at dawn, at least 3 litres of water each.`,
      );
    const wet = worst((d) => d.rain);
    if (wet.rain >= 10 && ['hike', 'rock', 'ferrata', 'mtb'].includes(fam))
      add('Rain', `${Math.round(wet.rain)} mm ${wet.name}: wet rock and roots are slippery, streams rise.`);
  }
  cautions.sort((a, b) => (a.tone === 'danger' ? 0 : 1) - (b.tone === 'danger' ? 0 : 1));

  if (glacier) kit.push(GLACIER_KIT);
  if (underSnow)
    kit.push(
      ...AVALANCHE_KIT,
      item('Microspikes or crampons, and gaiters', 'paths turn to ice where people have walked'),
    );
  // On snowshoes a helmet is for steep or rocky ground, not for every outing.
  const snowshoes = !!doc.activities?.[0]?.startsWith('snowshoe');
  kit.push(
    ...KITS[fam].kit.map((k) =>
      snowshoes && k.name === 'Helmet' ? item('Helmet', 'where the ground is steep or rocky') : k,
    ),
  );
  if (fam === 'snow')
    kit.push(
      snowshoes ? item('Snowshoes with claws and heel lifts, poles') : item('Skins, and ski crampons for hard snow'),
    );
  if (fam === 'snow' && steepSki) kit.push(item('Ice axe and crampons', 'for the steep or icy passages', true));
  if (fam === 'hike' && digit(r.hiking_rating) >= 4) kit.push(item('Helmet', 'rockfall on steep, loose ground', true));
  if (fam === 'rock' && digit(r.equipment_rating) >= 3)
    kit.push(item('Cams and nuts', 'the route is not fully bolted', true));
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
    ? `The steep parts of this line (${[facing.length && `facing ${facing.join(', ')}`, `${fmtM(steep.lo)} to ${fmtM(steep.hi)}`].filter(Boolean).join(', ')})`
    : '';
  const match =
    !steep || !problems.length
      ? ''
      : hits.length
        ? ` ${parts} are where the bulletin puts the danger${hits.length < problems.length ? `: ${hits.map((p) => problemName(p).toLowerCase()).join(', ')}` : ''}.`
        : ` ${parts} are outside the aspects and altitudes it names: lower odds, not zero.`;
  const advice =
    level >= 4
      ? 'At this level avalanches release on their own and reach flat ground: not a day for this.'
      : level === 3
        ? steep
          ? 'At level 3 one person is enough to release a slab, and this line crosses slopes of 30° and more: not a beginner day here.'
          : 'At level 3 keep under 30°, the slopes above you included.'
        : level === 2
          ? 'Keep off the steepest slopes on the aspects it names.'
          : 'Mostly stable; still mind the very steepest slopes.';
  return {
    title: `Avalanche danger today: ${level} ${DANGER[level - 1]?.name ?? ''}`,
    text: `Bulletin for ${danger.region}${problems.length ? `: ${problems.map(say).join('; ')}` : ''}.${match} ${advice} This is the day’s highest level there: the full bulletin is behind the button below.`,
    tone: level >= 3 ? 'danger' : 'watch',
  };
}

// ---- Rendering ----

const EUROPE_BULLETINS = 'https://www.avalanches.org/';
const BULLETINS: [string, string][] = [
  ['All of Europe, on a map', EUROPE_BULLETINS],
  ['France (Météo-France)', 'https://meteofrance.com/meteo-montagne'],
  ['Switzerland (SLF, White Risk)', 'https://whiterisk.ch/en/conditions'],
  ['Italy (AINEVA)', 'https://bollettini.aineva.it/bulletin/latest'],
  ['Austria', 'https://lawinen.at/'],
];
const kitHtml = (kit: KitItem[]): string =>
  `<ul class="safety-kit">${kit.map((k) => `<li${k.must ? ' class="must"' : ''}><b>${escapeHtml(k.name)}</b>${k.why ? `<small>${escapeHtml(k.why)}</small>` : ''}</li>`).join('')}</ul>`;
const celsius = (v: number): string => `${Math.round(v)} °C`.replace('-', '−');

function weatherHtml(weather: Weather | null, top: number): string {
  if (!weather) return '';
  return `<h4>Weather${top ? ` at ${fmtM(top)}` : ' at the top'}</h4>
    <dl class="safety-wx">${weather.days.map((d) => `<div><dt>${escapeHtml(d.name.replace(/^on /, '').replace(/^./, (c) => c.toUpperCase()))}</dt><dd><b>${d.sky}</b> ${celsius(d.tmin)} / ${celsius(d.tmax)} · gusts ${Math.round(d.gust)} km/h${d.snow >= 1 ? ` · ${Math.round(d.snow)} cm snow` : ''}${d.zero != null ? ` · 0 °C at ${fmtM(d.zero)}` : ''}</dd></div>`).join('')}</dl>`;
}

function briefHtml(
  b: Brief,
  {
    top = 0,
    weather = null,
    title = 'Safety on this itinerary',
    tell = '',
  }: { top?: number; weather?: Weather | null; title?: string; tell?: string } = {},
): string {
  const must = b.kit.filter((k) => k.must).length;
  return `<h3>${escapeHtml(title)}</h3>
    <div class="safety-level" data-rank="${b.level.rank ?? ''}"><b>${b.level.label}</b><ul>${b.level.why.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>${b.level.graded ? '<small>A grade describes the route in good conditions, not today.</small>' : ''}</div>
    ${b.cautions.length ? `<h4>Watch out for</h4><ul class="safety-cautions">${b.cautions.map((c) => `<li data-tone="${c.tone}"><b>${escapeHtml(c.title)}</b><span>${escapeHtml(c.text)}</span></li>`).join('')}</ul>` : ''}
    ${weatherHtml(weather, top)}
    <h4>What to bring${must ? ` <small>${must} you do not leave without</small>` : ''}</h4>
    ${kitHtml(b.kit)}
    <div class="button-row">
      ${b.bulletin ? '<button type="button" class="pill" data-safety="avalanche">Today’s avalanche danger</button>' : ''}
      <button type="button" class="pill" data-safety="slope">Show slopes on the map</button>
      ${tell ? `<button type="button" class="pill" data-safety="tell" data-text="${escapeHtml(tell)}">Tell someone your plan</button>` : ''}
      <button type="button" class="pill primary" data-safety="guide" data-family="${b.family}">Safety basics</button>
    </div>
    <p class="footnote">Emergency: <b>112</b>. Worked out from the grade, the terrain model under the line${weather ? ' and the <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> forecast' : ''}. It knows neither today’s snow nor your group: you decide, and turning back is always allowed.</p>`;
}

// ---- Today's avalanche danger where the itinerary is (the bulletins avalanche.ts shows on the map) ----

const REGION_LAYER = 'safety-regions';
let map: MapLibreMap | null = null; // given to createSafety
let day: Promise<Ratings> | null = null;
let dayAt = 0;
let regionNames: Promise<Record<string, string>> | null = null;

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
      const id = m
        .queryRenderedFeatures(m.project([lon, lat]), { layers: [REGION_LAYER] })
        .map((f) => f.id)
        .find((v): v is string => typeof v === 'string' && v in rated);
      if (id || ++tries >= 6) done(id ?? null);
    };
    // A map that stays still never goes idle again: give up rather than keep a listener per brief.
    const timer = setTimeout(() => done(null), 20000);
    m.on('idle', look);
    look();
  });
}

/** Today's level and bulletin of the warning region under a point; null outside every region, or before
 *  createSafety has given the map. */
export async function dangerAt(lon: number, lat: number): Promise<Danger | null> {
  const m = map;
  if (!m) return null;
  if (!day || Date.now() - dayAt > 30 * 60000) {
    // bulletins are rewritten through the day; the server keeps them 30 minutes
    dayAt = Date.now();
    const asked = (day = api<Ratings>('/api/avalanche/ratings'));
    asked.catch(() => {
      if (day === asked) day = null;
    });
  }
  const { date, ratings } = await day;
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
    ? `I am going to do “${doc.title}”${terrain?.hours ? `, about ${formatDuration(terrain.hours)} of moving time before breaks` : ''}. I leave at … and should be back by …. If you have not heard from me by …, call 112.`
    : '';
  let weather: Weather | null = null;
  let danger: Danger | null = null;
  const render = (): Brief => {
    const b = brief(doc, { terrain, weather, danger });
    el.hidden = false;
    el.innerHTML = briefHtml(b, { top, weather, title, tell });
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
  { name: 'Low', color: '#ccff66', advice: 'Stable in general. Still mind the steepest, most extreme slopes.' },
  {
    name: 'Moderate',
    color: '#ffff00',
    advice: 'Stable in most places. Keep off very steep slopes (over 40°) on the aspects the bulletin names.',
  },
  {
    name: 'Considerable',
    color: '#ff9900',
    advice:
      'The level of most accidents. One skier is enough to start a slab. Stay under 35°; beginners under 30°, the slopes above them included.',
  },
  {
    name: 'High',
    color: '#ff0000',
    advice:
      'Natural avalanches likely, reaching flat ground. Stay under 30° and far from anything steep: for beginners, a piste day.',
  },
  { name: 'Very high', color: '#1a1a1a', advice: 'Stay out of the mountains.' },
];
const RESCUE = [
  ['Anywhere in Europe', '112'],
  ['France', '112'],
  ['Switzerland', '144, Rega 1414'],
  ['Italy', '112 or 118'],
  ['Austria', '140'],
];

function guideHtml(): string {
  const list = (items: string[]): string => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
  return `<header><h2 id="safety-guide-title">Safety basics</h2><button type="button" class="icon-btn" data-close aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button></header>
  <div class="safety-guide-body text">
    <p class="lead">New to the mountains? This is the short version of what experienced people do before and during every day out. Every itinerary in Rimaye also carries its own safety section: who it is for, what to watch out for, the weather at the top and what to bring.</p>

    <h3>Before you leave home</h3>
    ${list([
      '<b>Choose for the weakest person</b> in the group, and for the conditions of the day, not for the summit you want.',
      '<b>Weather</b> at the altitude you go to: wind, temperature, the 0 °C level, thunderstorms.',
      '<b>Avalanche bulletin</b> whenever there is snow on the ground, the evening before and in the morning.',
      '<b>Tell someone</b> where you go, by which route, and when you will be back.',
      '<b>A plan B and a turn-around time</b> decided at home, when you are still thinking clearly.',
      '<b>Never alone</b> on snow or on a glacier, and stay within sight of each other.',
    ])}

    <h3>Snow: the avalanche danger scale</h3>
    <table class="safety-scale"><tbody>${DANGER.map((d, i) => `<tr><th><i style="background:${d.color}"></i>${i + 1} ${d.name}</th><td>${d.advice}</td></tr>`).join('')}</tbody></table>
    <p>In Winter, the <b>Slope</b> tool on the map also shows today’s level region by region. The bulletin also names the <b>aspects</b> (which way the slope faces) and the <b>altitudes</b> where the danger sits: an itinerary’s safety section tells you which aspects and altitudes its steep parts have.</p>
    <p class="safety-links">${BULLETINS.map(([name, url]) => `<a href="${url}" target="_blank" rel="noopener">${name}</a>`).join('')}</p>

    <h3>Read the slope</h3>
    ${list([
      '<b>30° is the line.</b> Slab avalanches start on slopes of 30° and more. The Slope tool colours them on the map once you zoom in: yellow from 30°, orange from 35°, red from 40°. The elevation profile uses the same colours under an itinerary.',
      '<b>Look above you.</b> A flat track under a steep slope is avalanche terrain too.',
      '<b>Terrain traps.</b> Gullies, stream beds and the foot of a slope bury deep; cliffs below turn a small slide into a fall.',
      '<b>Alarm signs: turn back.</b> Fresh avalanches around, a “whumpf” under your feet, cracks shooting from your skis, new snow with wind, a fast warm-up.',
      '<b>On a steep slope</b> go one at a time, 10 m apart or more on the way up, and regroup where nothing can reach you.',
    ])}

    <h3>What to bring</h3>
    <p>On snow, the three in orange are not optional and each person carries all three. A transceiver without a shovel and a probe finds a person you cannot dig out. Practise the search before the season: after 15 minutes under the snow the chances fall fast, so the rescue is your own group, not the helicopter.</p>
    ${Object.entries(KITS)
      .map(
        ([id, k]) =>
          `<details data-family="${id}"><summary>${k.title}</summary>${kitHtml([...k.kit, ...(id === 'other' ? BASE : [])])}${id === 'other' ? '' : '<p class="footnote">Plus everything under “Any day out”.</p>'}</details>`,
      )
      .join('')}

    <h3>Summer has its own</h3>
    ${list([
      '<b>Thunderstorms</b> build in the afternoon: start early, be off summits, ridges and via ferrata cables by early afternoon.',
      '<b>Old snow</b> lies on shaded slopes into July: hard in the morning, and a slip on it does not stop.',
      '<b>Slips kill more hikers than anything else</b>: real soles, poles, and care on wet grass and wet rock.',
      '<b>Heat and water</b>: springs marked on a map are often dry in late summer.',
      '<b>Herd guard dogs</b>: walk around the flock, slowly, without poles raised; get off the bike.',
    ])}

    <h3>When the day turns</h3>
    ${list([
      '<b>Turn back at the time you set</b>, summit or not. Most accidents happen late, tired, on the way down.',
      '<b>Fog or a whiteout:</b> stop and find yourself on the map (GPS works without a signal). Go back the way you came; never drop into a valley you do not know, they end in cliffs.',
      '<b>Thunderstorm on you:</b> get off summits and ridges, away from cables, lone trees and water. Put poles and ice axe aside, crouch on your pack with your feet together, and spread the group out.',
      '<b>Someone is cold:</b> shivering, clumsy, gone quiet means hypothermia is starting. Out of the wind, dry layers, something warm and sweet, and never left alone.',
      '<b>Caught by the night:</b> headlamp on, stay on the way you know, tell the person waiting for you.',
    ])}

    <h3>If something goes wrong</h3>
    <p><button type="button" class="pill" data-safety="position">Show my position</button><output id="safety-position" class="safety-position"></output></p>
    <table class="safety-scale"><tbody>${RESCUE.map(([where, n]) => `<tr><th>${where}</th><td><b>${n}</b></td></tr>`).join('')}</tbody></table>
    ${list([
      '<b>Say</b> where you are (coordinates or the name on the map, and the altitude), what happened, how many people, the weather on the spot, and your number. Then keep the phone free and warm.',
      '<b>No signal:</b> 112 uses any network, so try it anyway, then move to a ridge or send two people for help.',
      '<b>For the helicopter:</b> both arms up in a Y means “yes, we need help”; one arm up and one down means “no”. Hold on to anything light, and crouch when it comes in.',
      '<b>Avalanche:</b> watch where the person disappears, switch every transceiver to search, call 112 while you start searching, probe, then dig from below the probe.',
      '<b>Keep the casualty warm</b> and off the snow, and do not leave them alone.',
    ])}

    <h3>Learn it for real</h3>
    <p>Reading is a start, not training. Alpine clubs (FFCAM, SAC, CAI, ÖAV, DAV) and mountain guides run avalanche courses and first outings: one weekend with them is worth more than any app, this one included.</p>
    <p class="footnote">Rimaye’s safety sections are computed from grades written by the Camptocamp and Skitour communities, a terrain model and a weather forecast. They can be wrong and they cannot see the snow: the decision on the mountain is yours.</p>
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
    // "slope" turns on the slope shading alone, "avalanche" the dock button, if not on already.
    if (b.dataset.safety === 'slope') return showSlope();
    // The plan, for the person who stays home: the share sheet, or the clipboard where there is none.
    if (b.dataset.safety === 'tell') {
      const text = `${b.dataset.text}\n${shareable()}`;
      if (navigator.share) navigator.share({ text }).catch(() => {});
      else
        navigator.clipboard.writeText(text).then(
          () => toast('Plan copied: paste it to someone and fill in your times'),
          () => toast('Could not copy the plan'),
        );
      return;
    }
    // Coordinates to read out to the rescue.
    if (b.dataset.safety === 'position') {
      const out = dialog.querySelector<HTMLElement>('#safety-position');
      if (!out) return;
      out.textContent = 'Looking for your position…';
      navigator.geolocation.getCurrentPosition(
        ({ coords: c }) => {
          out.textContent = `${Math.abs(c.latitude).toFixed(5)}° ${c.latitude >= 0 ? 'N' : 'S'}, ${Math.abs(c.longitude).toFixed(5)}° ${c.longitude >= 0 ? 'E' : 'W'}${c.altitude == null ? '' : ` · altitude ${fmtM(c.altitude)}`} · accurate to ${fmtM(c.accuracy)}`;
        },
        (err) => {
          out.textContent = `No position (${err.message}). Give the nearest name on the map and your altitude.`;
        },
        { enableHighAccuracy: true, timeout: 20000 },
      );
      return;
    }
    if (b.dataset.safety !== 'guide') {
      const tool = document.querySelector<HTMLElement>(`.tool-dock [data-tool="${b.dataset.safety}"]`);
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
