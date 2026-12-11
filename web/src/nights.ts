// Places to sleep, sorted the way the map colours them (huts.ts): a hut with its warden in, one open without
// a warden, a gîte, a bivouac spot or camp. And what a day from one can be.
import { difficulty } from './difficulty.ts';
import { waysUp } from './wish.ts';
import type { Checked } from './wish.ts';

/** The night a place offers, as the map colours it. */
export type Night = 'guarded' | 'open' | 'gite' | 'camp';

/** Each night in the legend's order: its colour, its words, and the one word its legend chip has room for. */
export const NIGHTS: Record<Night, { color: string; word: string; short: string }> = {
  guarded: { color: '#f08c2e', word: 'Refuge gardé', short: 'Gardé' },
  open: { color: '#18b4a4', word: 'Non gardé, ou ouvert toute l’année', short: 'Non gardé' },
  gite: { color: '#8b7cf6', word: 'Gîte', short: 'Gîte' },
  camp: { color: '#e46fa8', word: 'Bivouac ou camp', short: 'Bivouac' },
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

/** A day of the year as month × 100 + day (615 is 15 June), the way the server writes a season. */
export const dayOf = (d: Date): number => (d.getMonth() + 1) * 100 + d.getDate();

/** When a place to sleep is kept: periods from day to day, both in them, cut at the new year (season.rs). */
export type Periods = readonly (readonly [from: number, to: number])[];

/** What the server says of a place to sleep: who keeps it, when, and whether a room stays open without a warden. */
export interface Keeping {
  kind: string;
  warden?: string | null;
  season?: Periods | null;
  winter_room?: boolean | null;
}

/** What a night there is on a day. `kept`: the warden is in. `room`: the warden is away, a room stays open.
 *  `open`: a room stays open all year, whether the warden is in is not known. `free`: nobody keeps it, it is
 *  open. `key`: locked, the key is asked for in the valley. `closed`: nowhere to sleep that day. `unknown`: its
 *  pages do not say. */
export type Open = 'kept' | 'room' | 'open' | 'free' | 'key' | 'closed' | 'unknown';

/** What a night at `p` is on `day`, from when its pages say it is kept. */
export function openOn(p: Keeping, day: number): Open {
  const night = nightOf(p.kind, p.warden);
  if (night === 'camp' || p.kind === 'shelter' || p.warden === 'no_warden') return 'free';
  const kept = p.season?.length ? p.season.some(([a, b]) => a <= day && day <= b) : null;
  if (kept) return 'kept';
  if (p.warden === 'key_needed') return 'key';
  // Camptocamp's "always accessible" hut: a warden in season, a room open the rest of the year.
  const room = p.winter_room ?? (p.warden === 'always_accessible' || null);
  if (kept === null) return room ? 'open' : 'unknown';
  if (room) return 'room';
  return room === false || p.kind === 'gite' ? 'closed' : 'unknown';
}

/** The periods in words: "du 15 juin au 15 septembre", "toute l’année"; one across the new year told as one. */
export function seasonWords(season: Periods): string {
  const date = (d: number): string =>
    new Date(2024, Math.floor(d / 100) - 1, d % 100)
      .toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })
      .replace(/^1 /, '1er ');
  const list = season.map(([a, b]): [number, number] => [a, b]);
  const first = list[0];
  const last = list[list.length - 1];
  if (first && last && first !== last && first[0] === 101 && last[1] === 1231) {
    list.shift();
    last[1] = first[1];
  }
  if (list.length === 1 && list[0]?.[0] === 101 && list[0][1] === 1231) return 'toute l’année';
  return new Intl.ListFormat('fr-FR').format(list.map(([a, b]) => `du ${date(a)} au ${date(b)}`));
}

// The words a hut's page or a contributor uses when a booking is a must, and when it is only wise.
const BOOK_NEEDED =
  /r[ée]servations? (est |sont )?(obligatoire|indispensable|imp[ée]rative)|sur r[ée]servation|(booking|reservation) (is )?(required|mandatory|compulsory|essential)|prenotazione obbligatoria|su prenotazione|reservierung (ist )?(erforderlich|notwendig|obligatorisch)|nur mit reservierung/i;
const BOOK_ADVISED =
  /r[ée]serv(ation|er) (est |vivement |fortement )?(conseill[ée]e?|recommand[ée]e?)|conseill[ée] de r[ée]server|(booking|reservation) (is )?(advised|recommended)|prenotazione (vivamente )?consigliata|reservierung (wird )?empfohlen/i;

/** Whether the texts of a place to sleep say a booking is needed, or advised; null when they do not say. */
export function bookingSaid(texts: readonly (string | null | undefined)[]): 'needed' | 'advised' | null {
  const all = texts.filter(Boolean).join('\n');
  return BOOK_NEEDED.test(all) ? 'needed' : BOOK_ADVISED.test(all) ? 'advised' : null;
}

// Surprise me picks among this many of the nearest open places: around the middle of the map, not across the Alps.
const AROUND = 12;

/** Where the Huts card goes next among `near` (nearest first): the nearest place to sleep not skipped and not
 *  closed on `day`, or with `random`, any one of the nearest few such. `noWarden`: every one open is known to
 *  have no warden in that day, so the one given is a winter room or a hut nobody keeps. `closed`: how many were
 *  left out as closed. */
export function pickHut<T extends Keeping>(
  near: readonly T[],
  day: number,
  { skip, random }: { skip: (p: T) => boolean; random?: () => number },
): { hut: T | null; noWarden: boolean; closed: number } {
  const nights = near.filter((p) => nightOf(p.kind, p.warden) && !skip(p));
  const open = nights.filter((p) => openOn(p, day) !== 'closed');
  const pool = random ? open.slice(0, AROUND) : open;
  const hut = random ? pool[Math.floor(random() * pool.length)] : pool[0];
  return {
    hut: hut ?? null,
    noWarden: open.length > 0 && open.every((p) => ['room', 'free', 'key'].includes(openOn(p, day))),
    closed: nights.length - open.length,
  };
}

/** A hut in words, by who keeps it. */
export const HUT: Record<string, string | undefined> = {
  wardened: 'Refuge gardé',
  always_accessible: 'Refuge, ouvert toute l’année',
  no_warden: 'Refuge non gardé',
  key_needed: 'Refuge, clé nécessaire',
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
