// What people type when they look for an outing rather than a name ("a small ski tour, no more than 1000 m+",
// "rando à ski facile moins de 1000 m autour d'Annecy"), and the itinerary filters that come out of it.
import { difficulty } from './difficulty.ts';
import { ASPECTS } from './geo.ts';
import type { Aspect } from './geo.ts';
import type { Season } from './types.ts';

/** An outing asked for in words. Each part is what was said; a part not said is absent. */
export interface Wish {
  /** The Explore chip of the activity (CHIPS in app.ts). */
  chip?: string;
  season?: Season;
  /** Ascent (D+) range, in metres. */
  dmin?: number;
  dmax?: number;
  /** The hardest step wanted on the scale of difficulty.ts: 1 easy, 2 moderate. */
  level?: 1 | 2;
  asp?: Aspect[];
  line?: true;
  /** Where to look: a name for the mountain index or OpenStreetMap, or around the person. */
  near?: string;
  nearMe?: true;
}

const B = '(?<![a-z0-9+])';
const E = '(?![a-z0-9+])';
const re = (body: string): RegExp => new RegExp(`${B}(?:${body})${E}`, 'g');

const ACTIVITIES: [RegExp, chip: string, Season | undefined][] = [
  [
    re(
      String.raw`ski[- ]?touring|ski[- ]?tours?|skitour|ski de (?:rando(?:nnee)?|montagne)|rando(?:nnee)? (?:a|en) skis?|splitboard|skimo|skis?`,
    ),
    'ski',
    'winter',
  ],
  [re('snow[- ]?shoe(?:s|ing)?|raquettes?'), 'snowshoe', 'winter'],
  // Not "glace" alone: the Mer de Glace is a place.
  [re('ice[- ]?climbing|ice ?falls?|cascades? de glace'), 'ice', 'winter'],
  [re('via[- ]?ferratas?|ferratas?'), 'ferrata', 'summer'],
  [re('mountain[- ]?bik(?:e|es|ing)|mtb|vtt|bike'), 'mtb', 'summer'],
  [re('mountaineering|alpinism|alpinisme|alpine'), 'alpine', undefined],
  [re('rock climbing|climbing|escalade|grimpe'), 'rock', 'summer'],
  [re('hik(?:e|es|ing)|walk(?:s|ing)?|trek(?:s|king)?|randonnees?(?: pedestres?)?|rando|marche'), 'hiking', 'summer'],
];

// 1 000, 1.000, 1500, 1,5k
const NUM = String.raw`(\d{1,2}[ .,]\d{3}|\d+(?:[.,]\d+)? ?k|\d{2,4})`;
const UNIT = String.raw`((?: ?(?:m|meters?|metres?)(?![a-z]))?(?: ?(?:\+|d\+))?(?: (?:de |of |d )?(?:d\+|deniv(?:ele)?(?: positif)?|ascent|climbing|elevation(?: gain)?|vertical|gain|montee|up))?)`;
const PRE = String.raw`(?:(?:d\+|deniv(?:ele)?(?: positif)?|ascent|elevation gain|vertical) ?:? ?)?`;
const MAX = `under|less than|below|no more than|not more than|at most|maximum|max|up to|<=|<|moins de|pas plus de|au plus|au maximum|au max|maxi|jusqu a|sous|inferieur a|lower than`;
const MIN = `over|more than|at least|above|minimum|min|>=|>|plus de|au moins|mini|superieur a|au minimum`;
const ABOUT = `around|about|approximately|approx|roughly|environ|autour de|vers|~`;

const LEVELS: [RegExp, 1 | 2][] = [
  [
    re(
      'not (?:too|very|so) (?:hard|difficult|technical|steep)|pas (?:trop|tres|si) (?:dur|difficile|technique|raide)|moderate|medium|intermediate|moyen(?:ne)?|average',
    ),
    2,
  ],
  [
    re(
      'very easy|tres facile|super easy|easy|easiest|facile|for beginners?|beginners?|pour debutants?|debutants?|novice|gentle|mellow|tranquille|sans difficulte|family|familiale?|en famille',
    ),
    1,
  ],
];

const ASPECT_WORDS: [string, Aspect][] = [
  ['north[- ]?east|nord[- ]est|ne', 'NE'],
  ['north[- ]?west|nord[- ]ouest|nw|no', 'NW'],
  ['south[- ]?east|sud[- ]est|se', 'SE'],
  ['south[- ]?west|sud[- ]ouest|sw|so', 'SW'],
  ['north|nord|n', 'N'],
  ['east|est|e', 'E'],
  ['south|sud|s', 'S'],
  ['west|ouest|w|o', 'W'],
];
const ASP = ASPECT_WORDS.map(([w]) => w).join('|');
const ASP_LIST = `(?:${ASP})(?:(?: or | ou | and | et |/| ) ?(?:${ASP}))*`;
// A bare "nord" or "e" may be part of a name: an aspect counts only beside a word that says it is one.
const FACING = [
  re(
    `(?:facing|faces|face|versants?|exposed|exposure|exposition|exposee?|orientee?|orientation|aspect|plein|cote|side) (?:to |the |vers |au |a l )?(?:${ASP_LIST})`,
  ),
  re(`(?:${ASP_LIST})[- ]?(?:facing|faces?|sides?|slopes?|aspect|exposed)`),
];

const LINE = re(
  'with (?:a |an |the )?(?:gpx|gps track|gps|tracks?|line)|avec (?:une |la |des |un )?(?:traces?|gpx|gps)|gpx',
);
const NEAR_ME = re(
  '(?:near|around|close to) me|nearby|close by|near my location|where i am|autour de moi|pres de (?:chez )?moi|pas loin de (?:chez )?moi|a proximite(?! d)',
);
const HERE = re(
  '(?:near|around) here|here|ici|dans le coin|du coin|in view|on (?:the )?(?:map|screen)|sur la carte|(?:in )?this area|dans cette zone',
);
const SEASON = re('(?:in |en |this |cet |cette )?(winter|hiver|summer|ete)');
const SHORT = re('small|short|little|quick|half[- ]day|petite?s?|courte?s?|rapide|demi[- ]journee|mini');
const BIG = re('big|long|longue?s?|grosse?s?|grande?s?|full[- ]day|epic');
const NEAR = re(
  'near|around|close to|in|autour d(?:e)?|pres d(?:e)?|vers|du cote d(?:e)?|a cote d(?:e)?|dans|aux alentours d(?:e)?|a proximite d(?:e)?',
);
// "La Clusaz", "Les Houches": a French article is part of the name.
const EDGES = /^(?:[\s'’]|the\s)+|(?:\s+(?:please|stp|svp|etc|ect|thanks|merci))?[\s.,;:!?'’"]*$/gi;

// Words that say nothing about the outing: what is left of a sentence once its constraints are read.
const FILLERS = new Set(
  `i m am looking look searching search for want wanna would like to do go going a an the some something any tour tours
  touring route routes itinerary itineraries line lines outing outings trip trips day days with of and or that is me find
  show give please idea ideas suggestion suggestions recommend good nice great one ones can you etc ect ok so just maybe
  place spot somewhere where up on
  je j cherche recherche veux voudrais aimerais souhaite faire un une des de du d la le les l sortie sorties course courses
  itineraire itineraires parcours boucle idee idees avec pour et ou qui que est en a au aux sur bien belle beau bonne bon
  jolie joli sympa chouette stp svp s il te plait y ca quelque chose balade quoi genre trouver montre propose`.split(
    /\s+/,
  ),
);

const SHORT_MAX = 800;
const BIG_MIN = 1200;

function metres(raw: string): number {
  const s = raw.replace(/\s/g, '');
  return s.endsWith('k') ? Math.round(Number(s.slice(0, -1).replace(',', '.')) * 1000) : Number(s.replace(/[.,]/g, ''));
}
const roundTo100 = (m: number): number => Math.round(m / 100) * 100;

/** What `text` asks for, when it reads as a wish rather than a name; null when it does not. */
export function readWish(text: string): Wish | null {
  const chars = [...text];
  // One character for one: a place name is cut from the text as typed, at the positions matched in this copy.
  let low = chars
    .map((c) => {
      const n = c.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
      return n.length === 1 && !/[;!?()"“”«»'’`]/.test(n) ? n : ' ';
    })
    .join('')
    .replace(/[,.](?=\s|$)/g, ' ');
  const kept = [...chars];
  // Reads every match of `pattern` that `keep` accepts, and blanks it out so no later pattern reads it again.
  const take = (pattern: RegExp, keep: (m: RegExpExecArray) => boolean = () => true): RegExpExecArray[] => {
    const found = [...low.matchAll(pattern)].filter(keep);
    for (const m of found) {
      low = low.slice(0, m.index) + ' '.repeat(m[0].length) + low.slice(m.index + m[0].length);
      kept.fill(' ', m.index, m.index + m[0].length);
    }
    return found;
  };

  const wish: Wish = {};
  let parts = 0;

  for (const [pattern, chip, season] of ACTIVITIES) {
    if (take(pattern).length && !wish.chip) {
      wish.chip = chip;
      if (season) wish.season = season;
    }
  }
  if (wish.chip) parts++;
  const season = take(SEASON)[0]?.[1];
  if (season) {
    wish.season ??= /^(winter|hiver)$/.test(season) ? 'winter' : 'summer';
    parts++;
  }

  // Each pattern holds one or two numbers, each followed by its unit (NUM, UNIT).
  const ascent = (pattern: string, set: (a: number, b: number) => void, needsUnit = false): void => {
    const sane = (n: string | undefined): boolean => n === undefined || (metres(n) >= 50 && metres(n) <= 6000);
    const read = take(
      re(pattern),
      ([, a, ua, b, ub]) => sane(a) && sane(b) && (!needsUnit || !!`${ua ?? ''}${ub ?? ''}`.trim()),
    );
    for (const [, a = '', , b] of read) {
      set(metres(a), metres(b ?? a));
      parts++;
    }
  };
  ascent(`(?:between|entre|from|de) ${PRE}${NUM}${UNIT} ?(?:and|et|to|a|-) ?${NUM}${UNIT}`, (a, b) => {
    wish.dmin = Math.min(a, b);
    wish.dmax = Math.max(a, b);
  });
  ascent(
    `${PRE}${NUM}${UNIT} ?(?:-|to|a) ?${NUM}${UNIT}`,
    (a, b) => {
      wish.dmin = Math.min(a, b);
      wish.dmax = Math.max(a, b);
    },
    true,
  );
  ascent(`${PRE}(?:${ABOUT}) ?${PRE}${NUM}${UNIT}`, (a) => {
    wish.dmin = roundTo100(a * 0.8);
    wish.dmax = roundTo100(a * 1.2);
  });
  ascent(`${PRE}(?:${MAX}) ?(?:of )?${PRE}${NUM}${UNIT}`, (a) => (wish.dmax = a));
  ascent(`${PRE}(?:${MIN}) ?(?:of )?${PRE}${NUM}${UNIT}`, (a) => (wish.dmin = a));
  ascent(`${PRE}${NUM}${UNIT} ?(?:max(?:imum)?|maxi|or less|ou moins|at most|tops|grand max)`, (a) => (wish.dmax = a));
  ascent(`${PRE}${NUM}${UNIT} ?(?:min(?:imum)?|mini|or more|ou plus|at least)`, (a) => (wish.dmin = a));
  ascent(`${PRE}${NUM}${UNIT}`, (a) => (wish.dmax = a), true);

  for (const [pattern, level] of LEVELS) {
    if (take(pattern).length && !wish.level) {
      wish.level = level;
      parts++;
    }
  }

  const facing = FACING.flatMap((pattern) => take(pattern));
  if (facing.length) {
    const asp = new Set<Aspect>();
    for (const m of facing)
      for (const [, word] of m[0].matchAll(new RegExp(`${B}(${ASP})${E}`, 'g')))
        for (const [w, a] of ASPECT_WORDS) if (new RegExp(`^(?:${w})$`).test(word ?? '')) asp.add(a);
    wish.asp = ASPECTS.filter((a) => asp.has(a));
  }
  if (take(LINE).length) wish.line = true;
  if (take(NEAR_ME).length) {
    wish.nearMe = true;
    parts++;
  }
  take(HERE);

  // Everything after the first "near", "autour de"... is the place, as typed.
  const near = [...low.matchAll(NEAR)][0];
  const cut = near ? near.index + near[0].length : chars.length;
  const place = kept.slice(cut).join('').replace(/\s+/g, ' ').replace(EDGES, '');
  if (near && place) {
    wish.near = place;
    parts++;
  }
  // Only before it: "petite" or "grande" may well be part of the name.
  low = low.slice(0, near && place ? near.index : low.length);
  if (take(SHORT).length && wish.dmax === undefined && wish.dmin === undefined) {
    wish.dmax = SHORT_MAX;
    parts++;
  }
  if (take(BIG).length && wish.dmin === undefined && wish.dmax === undefined) {
    wish.dmin = BIG_MIN;
    parts++;
  }

  // An aspect or a GPX alone is a name more often than a wish ("Face nord", "Couloir E").
  if (!parts) return null;
  // A word left unread says this may be a name after all, unless much more of the text was read.
  const unread = low.split(/\s+/).filter((w) => w && !FILLERS.has(w));
  return unread.length < parts ? wish : null;
}

/** The Explore itinerary filters, as an itinerary is checked against them. null or empty is no limit. */
export interface Limits {
  dmin: number | null;
  dmax: number | null;
  emin: number | null;
  emax: number | null;
  asp: readonly string[];
  src: readonly string[];
  line: boolean | null;
  /** The hardest grade kept on one scale: its grades easiest first, and the activities it grades. */
  grade: { max: string; values: readonly string[]; acts: readonly string[] } | null;
}

/** What an itinerary is checked on: the fields of a card. */
export interface Checked {
  source: string;
  activities: readonly string[];
  height_diff_up: number | null;
  elevation_max: number | null;
  orientations: readonly string[];
  grade: string | null;
  has_line: boolean;
}

const within = (v: number | null, min: number | null, max: number | null): boolean =>
  (min == null || (v != null && v >= min)) && (max == null || (v != null && v <= max));

/** Whether the server would keep `d` under the filters `f` (extra_sql in server/src/store.rs): an itinerary that
 *  does not say its value is out as soon as a limit is set. The grade limit only judges the activities it grades. */
export function fits(d: Checked, f: Limits): boolean {
  const g = f.grade;
  const rank = (grade: string | null | undefined): number => g?.values.indexOf(grade ?? '') ?? -1;
  const graded = !!g && d.activities.some((a) => g.acts.includes(a));
  return (
    within(d.height_diff_up, f.dmin, f.dmax) &&
    within(d.elevation_max, f.emin, f.emax) &&
    (!f.asp.length || d.orientations.some((a) => f.asp.includes(a))) &&
    (!f.src.length || f.src.includes(d.source)) &&
    (f.line == null || d.has_line === f.line) &&
    // The headline grade starts with the activity's own ("4.2 · AD"); none on that scale is out, as on the server.
    (!graded || within(rank(d.grade?.split(' · ')[0]), 0, rank(g.max)))
  );
}

/** The hardest grade of `values` (easiest first) that is no harder than `level` for `activity`. */
export const hardestWithin = (values: readonly string[], activity: string, level: number): string | null =>
  values.findLast((v) => difficulty(activity, v) <= level) ?? null;

/** The ways up a mountain in the order to read them: those within the filters, then the easiest, then the
 *  shortest. An ungraded one comes after the graded. */
export function waysUp<T extends Checked>(docs: readonly T[], fit: (d: T) => boolean): T[] {
  const key = (d: T): [number, number, number] => [
    fit(d) ? 0 : 1,
    difficulty(d.activities[0], d.grade) || 5,
    d.height_diff_up ?? 1e6,
  ];
  return docs
    .map((d): [[number, number, number], T] => [key(d), d])
    .sort(([a], [b]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
    .map(([, d]) => d);
}
