// How hard an itinerary is, on one scale of four steps for every activity, read from the grade its source gives
// it. The steps take the colours of ski pistes (green, blue, red, black): the colour of its line on the map and
// of its grade wherever it is written.
import { aspectLabel } from './geo.ts';
import { escapeHtml, fmtM } from './ui.ts';

export const DIFFICULTY = [
  { label: 'Non coté', color: '#8b93a1' },
  { label: 'Facile', color: '#22a35a' },
  { label: 'Moyen', color: '#2f6fec' },
  { label: 'Difficile', color: '#e0344c' },
  { label: 'Très difficile', color: '#15171c' },
] as const;
/** An index into DIFFICULTY. */
type Step = 0 | 1 | 2 | 3 | 4;

const ALPINE = ['F', 'PD', 'AD']; // then D, TD, ED: very hard
// SuisseMobile's three words for the technique a route asks (server/src/schweizmobil.rs).
const SWISS = ['technique facile', 'technique moyenne', 'technique difficile'];
const step = (n: number): Step => (n <= 1 ? 1 : n === 2 ? 2 : n === 3 ? 3 : 4);

// 1 easy to 4 very hard, 0 when nothing grades it. `grade` is the headline grade the server builds
// (server/src/c2c.rs `grade`): "2.3 · PD+", "T3", "6a+", "AD-", "K4", "V2", "4+" (ice).
export function difficulty(activity: string | undefined, grade: string | null | undefined): Step {
  const g = grade?.split(' · ')[0]?.trim() ?? '';
  if (SWISS.includes(g)) return step(SWISS.indexOf(g) + 1);
  const ski = /^(\d)\.\d$/.exec(g)?.[1]; // 1.1 to 5.6
  if (ski) return step(+ski);
  const lettered = /^[TRKVM](\d)/.exec(g)?.[1]; // hiking T, snowshoe R, via ferrata K, mountain bike V and M
  if (lettered) return step(+lettered);
  const alpine = /^(F|PD|AD|D|TD|ED)/.exec(g)?.[1];
  if (alpine) return step(ALPINE.indexOf(alpine) + 1 || 4);
  const digit = /^(\d)/.exec(g)?.[1];
  if (!digit) return 0;
  const n = +digit;
  // Ice: 2 is a snow gully, 5 is vertical. Rock (free grade): up to 4c, the 5s, the 6s, 7a and harder.
  return activity === 'ice_climbing' ? step(n - 1) : n <= 4 ? 1 : n === 5 ? 2 : n === 6 ? 3 : 4;
}

// How hard one pitch of a climb is, to sort the pitches of one line: its grade as a pitch table writes it, rock
// (6a+), mixed (M5), ice (WI4, or a bare 4+ on an ice or mixed climb), aid (A1), placed first on the four steps
// then finer within its own scale; a pair ("M2/M3") counts as its harder grade, 0 is a grade not read.
export function pitchRank(activity: string | undefined, grade: string): number {
  const ice = activity === 'ice_climbing' || activity === 'snow_ice_mixed';
  const one = (g: string): number => {
    const m = /^(WI|M|A)?(\d)([abc])?(\+)?/i.exec(g.trim());
    if (!m) return 0;
    const [, kind = '', num = '', letter, plus] = m;
    const n = +num;
    const k = kind.toUpperCase();
    const s =
      k === 'M'
        ? n <= 3
          ? 1
          : n <= 5
            ? 2
            : n === 6
              ? 3
              : 4
        : k === 'A'
          ? step(n + 1) // A0 a pull on a bolt, A3 and harder very hard
          : k === 'WI' || (ice && !letter)
            ? step(n - 1)
            : n <= 4
              ? 1
              : n === 5
                ? 2
                : n === 6
                  ? 3
                  : 4;
    return s * 100 + n * 10 + 'abc'.indexOf(letter?.toLowerCase() ?? 'a') * 3 + (plus ? 1 : 0);
  };
  return Math.max(0, ...grade.split('/').map(one));
}

// Each pitch of a topo (ui.ts renderText, style.css .pitches) coloured against the other pitches of the same line,
// not against every climber: the hardest in red, the easiest in green, the ones between in blue. An M3 is the crux
// of one line and the warm-up of another.
export function paintPitches(html: string, activity: string | undefined): string {
  const ROW = /<tr>(\s*<td>L\d+<\/td>\s*<td>)([^<]*)<\/td>/g;
  const rank = (grade: string): number => pitchRank(activity, grade.replace(/&nbsp;/g, ' '));
  const ranks = [...html.matchAll(ROW)].map((m) => rank(m[2] ?? '')).filter(Boolean);
  const top = Math.max(...ranks);
  const bottom = Math.min(...ranks);
  return html.replace(ROW, (row, head: string, grade: string) => {
    const r = rank(grade);
    const d = !r ? 0 : r === top ? 3 : r === bottom ? 1 : 2;
    return d ? `<tr data-d="${d}" style="--g:${DIFFICULTY[d].color}">${head}${grade}</td>` : row;
  });
}

/** What a card says of an itinerary in figures. */
export interface Figures {
  activities?: (string | undefined)[] | null;
  grade?: string | null;
  height_diff_up?: number | null;
  elevation_max?: number | null;
  orientations?: string[] | null;
}

/** An itinerary's figures as a card writes them: its grade, its ascent, its top, the way it faces. */
export const facts = (d: Figures): string =>
  [
    gradeChip(d.activities?.[0], d.grade),
    d.height_diff_up && `<span>↑ ${fmtM(d.height_diff_up)}</span>`,
    d.elevation_max && `<span>▲ ${fmtM(d.elevation_max)}</span>`,
    d.orientations?.length && `<span>${escapeHtml(d.orientations.map(aspectLabel).join(' '))}</span>`,
  ]
    .filter(Boolean)
    .join('');

// The grade, then its step in plain words with its colour's dot, and what the grade means on hover or tap
// (ui.ts tapTips).
export function gradeChip(activity: string | undefined, grade: string | null | undefined): string {
  if (!grade) return '';
  const d = difficulty(activity, grade);
  const { color, label } = DIFFICULTY[d];
  const tip = escapeHtml(gradeTip(activity, grade));
  return `<span class="grade-level"${tip ? ` title="${tip}" data-tip="${tip}"` : ''}><span class="grade">${escapeHtml(grade)}</span>${d ? `<i class="dot ring" style="background:${color}"></i>${label}` : ''}</span>`;
}

// What each grade asks, easiest first, per scale: the alpine words, the ski, hiking, ice and rock grades by their
// first figure. Ice from 2, rock up to 4 then 5, 6, 7, 8 and harder.
const WORDS = ['facile', 'peu difficile', 'assez difficile', 'difficile', 'très difficile', 'extrêmement difficile'];
const SKI = [
  'des pentes douces, jusqu’à 30°',
  'des pentes jusqu’à 35°, sans passage délicat',
  'de longues pentes à 35°, de courts passages à 40–45°\u00a0: le ski-alpinisme commence',
  'des couloirs à 40° ou des pentes à 45°, un ski très sûr',
  'des pentes de 45 à 50° et plus, exposées\u00a0: pour skieurs d’exception',
];
const HIKE = [
  'un chemin bien tracé, sans risque de chute',
  'un sentier de montagne, raide par endroits\u00a0: le pied sûr',
  'un sentier exigeant, des passages exposés, parfois une main sur le rocher',
  'un itinéraire alpin, pas toujours de sentier, les mains servent, exposé',
  'de l’escalade facile, souvent sans sentier',
  'de l’escalade jusqu’au II, très exposé',
];
const ICE = [
  'une goulotte de neige ou de glace peu raide',
  'des ressauts à 70–80°',
  'des longueurs soutenues à 80–85°',
  'des longueurs verticales soutenues',
  'de la glace verticale ou fine, très technique',
];
const ROCK = [
  'de bonnes prises, accessible en débutant',
  'il faut savoir grimper un peu',
  'pour grimpeurs réguliers',
  'pour grimpeurs entraînés',
  'parmi les plus durs qui soient',
];
const LETTERED: Record<string, string> = {
  R: 'Cotation raquettes, de R1 à R5',
  K: 'Cotation via ferrata, de K1 à K6',
  V: 'Cotation VTT en descente, de V1 à V5',
  M: 'Cotation VTT en montée, de M1 à M5',
};
const at = (list: readonly string[], i: number): string => list[Math.max(0, Math.min(i, list.length - 1))] ?? '';

/** What the headline grade a card shows means, in a sentence or two: its scale, then what this grade asks. '' for
 *  a grade not read. It reads the grade as difficulty() does. */
export function gradeTip(activity: string | undefined, grade: string | null | undefined): string {
  const g = grade?.split(' · ')[0]?.trim() ?? '';
  const says = (scale: string, what: string): string => `${scale}. ${g}\u00a0: ${what}.`;
  if (SWISS.includes(g))
    return 'Cotation de SuisseMobile, en trois mots\u00a0: facile, moyen, difficile. Celui-ci dit la technique que le terrain demande\u202f; la condition physique est cotée à part.';
  const ski = /^(\d)\.\d$/.exec(g)?.[1];
  if (ski) return says('Cotation ski de la descente, de 1.1 à 5.6', at(SKI, +ski - 1));
  const hike = /^T(\d)/.exec(g)?.[1];
  if (hike) return says('Échelle suisse de randonnée, de T1 à T6', at(HIKE, +hike - 1));
  const [, letter = '', figure = ''] = /^([RKVM])(\d)/.exec(g) ?? [];
  const scale = LETTERED[letter];
  if (scale) return says(scale, at(WORDS, +figure - 1));
  const alpine = /^(F|PD|AD|D|TD|ED)/.exec(g)?.[1];
  if (alpine) {
    // The letters are words ("D", difficile) on six degrees, while the map's step for D is its hardest: the tip
    // gives the letter's name and how high it sits, not a second verdict.
    const i = [...ALPINE, 'D', 'TD', 'ED'].indexOf(alpine);
    return says(
      'Cotation globale d’alpinisme, de F à ED\u00a0: la longueur, l’engagement et le passage le plus dur ensemble',
      `${alpine} veut dire «\u00a0${at(WORDS, i)}\u00a0», le ${i ? `${i + 1}e` : '1er'} des 6 degrés`,
    );
  }
  const n = Number(/^(\d)/.exec(g)?.[1]);
  if (!n) return '';
  return activity === 'ice_climbing'
    ? says('Cotation glace, de 1 à 7\u00a0: la raideur et la tenue de la glace', at(ICE, n - 2))
    : says('Cotation française d’escalade, du 3 au 9c\u00a0: le passage le plus dur', at(ROCK, n - 4));
}

// What each grade of a document measures, in words: Camptocamp's rating keys.
const RATINGS: Record<string, string> = {
  ski_rating: 'Ski (technique)',
  labande_global_rating: 'Globale ski',
  labande_ski_rating: 'Passage le plus raide',
  ski_exposition: 'Exposition ski',
  snowshoe_rating: 'Raquettes',
  hiking_rating: 'Randonnée',
  global_rating: 'Globale alpinisme',
  rock_free_rating: 'Libre',
  rock_required_rating: 'Obligatoire',
  aid_rating: 'Artif',
  ice_rating: 'Glace',
  mixed_rating: 'Mixte',
  engagement_rating: 'Engagement',
  risk_rating: 'Risques objectifs',
  equipment_rating: 'Équipement',
  exposition_rock_rating: 'Exposition rocher',
  via_ferrata_rating: 'Via ferrata',
  mtb_down_rating: 'Descente',
  mtb_up_rating: 'Montée',
  difficulty: 'Selon le parc',
  technique: 'Technique (SuisseMobile)',
  fitness: 'Condition physique (SuisseMobile)',
};
export const gradeNames = (ratings: Record<string, string> | null | undefined): [string, string][] =>
  Object.entries(RATINGS).flatMap(([k, name]): [string, string][] => {
    const grade = ratings?.[k];
    return grade ? [[name, grade]] : [];
  });

// The grades behind each step, per grading scale, easy to very hard: the same cuts as difficulty() above.
export const SCALES: { name: string; acts: string[]; steps: [string, string, string, string] }[] = [
  { name: 'Ski', acts: ['skitouring'], steps: ['1.1 – 1.3', '2.1 – 2.3', '3.1 – 3.3', '4.1 +'] },
  { name: 'Raquettes', acts: ['snowshoeing'], steps: ['R1', 'R2', 'R3', 'R4 +'] },
  { name: 'Rando', acts: ['hiking'], steps: ['T1', 'T2', 'T3', 'T4 +'] },
  { name: 'VTT', acts: ['mountain_biking'], steps: ['V1', 'V2', 'V3', 'V4 +'] },
  { name: 'Alpinisme', acts: ['mountain_climbing', 'snow_ice_mixed'], steps: ['F', 'PD', 'AD', 'D +'] },
  { name: 'Rocher', acts: ['rock_climbing'], steps: ['≤ 4c', '5a – 5c', '6a – 6c', '7a +'] },
  { name: 'Glace', acts: ['ice_climbing'], steps: ['1 – 2', '3', '4', '5 +'] },
  { name: 'Ferrata', acts: ['via_ferrata'], steps: ['K1', 'K2', 'K3', 'K4 +'] },
];

// What the colours of the lines mean: a chip per step, lit while the map draws its lines (`only`, the steps it
// keeps as indexes into DIFFICULTY; none is all of them), then, folded, a small table (style.css .legend.grades)
// with one row per grading scale of the activities shown and the grades that fall in each step, and `marks`, what
// else is drawn.
export function legend(acts: string[] = [], only: ReadonlySet<number> = new Set(), marks = ''): string {
  const [none, ...steps] = DIFFICULTY;
  const chips = [...steps, none]
    .map((d) => {
      const i = DIFFICULTY.indexOf(d);
      return `<button type="button" data-diff="${i}" aria-pressed="${!only.size || only.has(i)}" title="Afficher ou masquer ces lignes sur la carte"><i class="dot ring" style="background:${d.color}"></i>${d.label}</button>`;
    })
    .join('');
  const head = steps.map((d) => `<span><i style="background:${d.color}"></i>${d.label}</span>`).join('');
  const rows = SCALES.filter((s) => s.acts.some((a) => acts.includes(a)))
    .map((s) => `<b>${s.name}</b>${s.steps.map((g) => `<span>${g}</span>`).join('')}`)
    .join('');
  const table = rows ? `<div class="legend ringed grades"><b></b>${head}${rows}</div>` : '';
  return `<div class="chips picks" role="group" aria-label="Lignes à afficher sur la carte, par difficulté">${chips}</div>
    ${table || marks ? `<details class="legend-more"><summary>${table ? 'Cotations et symboles' : 'Les symboles'}</summary>${table}${marks}</details>` : ''}`;
}
