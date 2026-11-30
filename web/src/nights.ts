// Places to sleep, sorted the way the map colours them (huts.ts): a hut with its warden in, one open without
// a warden, a gîte, a bivouac spot or camp. And what a day from one can be.
import { difficulty } from './difficulty.ts';
import { waysUp } from './wish.ts';
import type { Checked } from './wish.ts';

/** The night a place offers, as the map colours it. */
export type Night = 'guarded' | 'open' | 'gite' | 'camp';

/** Each night in the legend's order: its colour and its words. */
export const NIGHTS: Record<Night, { color: string; word: string }> = {
  guarded: { color: '#f08c2e', word: 'Guarded hut' },
  open: { color: '#18b4a4', word: 'Unguarded, or open all year' },
  gite: { color: '#8b7cf6', word: 'Gîte' },
  camp: { color: '#e46fa8', word: 'Bivouac or camp' },
};

/** The night a place offers, from its kind and, for a hut, who keeps it (Camptocamp's `hut_category`). A hut
 *  that does not say is taken as guarded, as most are. Null for a place that is not one to sleep in. */
export function nightOf(kind: string, warden: string | null | undefined): Night | null {
  switch (kind) {
    case 'hut':
      return !warden || warden === 'wardened' ? 'guarded' : 'open';
    case 'shelter':
      return 'open';
    case 'gite':
      return 'gite';
    case 'bivouac':
    case 'camp_site':
    case 'base_camp':
      return 'camp';
    default:
      return null;
  }
}

/** A hut in words, by who keeps it. */
export const HUT: Record<string, string | undefined> = {
  wardened: 'Guarded hut',
  always_accessible: 'Hut, open all year',
  no_warden: 'Unguarded hut',
  key_needed: 'Hut, key needed',
};

// Words that say what kind of place it is, not which one: a photo of another refuge says "refuge" too.
const KIND_WORDS = new Set([
  'refuge',
  'rifugio',
  'cabane',
  'capanna',
  'chamanna',
  'hutte',
  'huette',
  'chalet',
  'gite',
  'bivouac',
  'bivacco',
  'abri',
  'auberge',
  'hotel',
  'camping',
  'berghaus',
  'maison',
]);
const nameWords = (s: string): string[] =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 4 && !KIND_WORDS.has(w));

/** Whether a photo's title names the place: a word of its name, other than one for its kind, is in it. */
export function namesPlace(title: string, name: string): boolean {
  const own = new Set(nameWords(name));
  return nameWords(title).some((w) => own.has(w));
}

// A top this close to the hut is the hut: Camptocamp places it within a few tens of metres of the way's end.
const AT_HUT = 60;
// A way that climbs this much more than from the hut to its top goes up and down for days, or from the valley.
const TOUR = 2000;

/** The ways whose top is the hut: the ways up to it. None when the hut's height is not known. */
export function endsHere<T extends Checked>(elevation: number | null, docs: readonly T[]): T[] {
  if (elevation === null) return [];
  return docs.filter((d) => d.elevation_max !== null && Math.abs(d.elevation_max - elevation) <= AT_HUT);
}

/** An idea for a day from the hut: `highest` the highest top, `least` the least climb, `easiest` the easiest grade.
 *  `above`: metres from the hut to the way's top, ups and downs between left out. */
export interface DayIdea<T> {
  why: 'highest' | 'least' | 'easiest';
  doc: T;
  above: number;
}

/** Up to three ways that climb above the hut, each picked once, from those within the filters when some are. */
export function dayIdeas<T extends Checked>(
  elevation: number | null,
  docs: readonly T[],
  fit: (d: T) => boolean,
): DayIdea<T>[] {
  if (elevation === null) return [];
  const above = (d: T): number => (d.elevation_max ?? elevation) - elevation;
  const climbs = docs.filter(
    (d) => above(d) > AT_HUT && (d.height_diff_up === null || d.height_diff_up - above(d) <= TOUR),
  );
  const pool = climbs.some(fit) ? climbs.filter(fit) : climbs;
  const [big] = [...pool].sort((a, b) => above(b) - above(a));
  if (!big) return [];
  const ideas: DayIdea<T>[] = [{ why: 'highest', doc: big, above: above(big) }];
  const [short] = [...pool].sort((a, b) => above(a) - above(b));
  if (short && above(short) < above(big)) ideas.push({ why: 'least', doc: short, above: above(short) });
  // The easiest of them all, or none: a second easiest would not be "the easiest".
  const [easy] = waysUp(pool, fit).filter((d) => difficulty(d.activities[0], d.grade) > 0);
  if (easy && !ideas.some((i) => i.doc === easy)) ideas.push({ why: 'easiest', doc: easy, above: above(easy) });
  return ideas;
}
