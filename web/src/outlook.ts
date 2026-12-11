// What a place looks like for the day someone wants to go: the forecast at its top, today's avalanche danger of
// its region and the latest outings, as one score to sort by and one line that says what it was computed from.
// Ideas and Saved both read it. A reading aid: it never says go.
import { haversine } from './geo.ts';
import type { LngLat } from './geo.ts';
import type { Day, Weather } from './safety.ts';
import { CONDITIONS } from './ui.ts';
import { speed, temperature } from './units.ts';

/** The day asked: today, tomorrow, the coming weekend. */
export type When = 'today' | 'tomorrow' | 'weekend';

const DAY_MS = 86_400_000;
const iso = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plus = (d: Date, days: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 12);

/** The days `when` stands for, YYYY-MM-DD, from `now`: a weekend is Saturday and Sunday, this one while it lasts. */
export function whenDates(when: When, now: Date): string[] {
  if (when === 'today') return [iso(now)];
  if (when === 'tomorrow') return [iso(plus(now, 1))];
  const dow = now.getDay();
  if (dow === 0) return [iso(now)];
  const sat = plus(now, 6 - dow);
  return [iso(sat), iso(plus(sat, 1))];
}

/** The choice that fits `now` best: on a weekend day today (tomorrow once the afternoon is on), and the coming
 *  weekend on a working day, when people plan. */
export function defaultWhen(now: Date): When {
  const dow = now.getDay();
  if (dow !== 0 && dow !== 6) return 'weekend';
  return now.getHours() >= 15 ? 'tomorrow' : 'today';
}

/** Whole days from `from` to `to`, both YYYY-MM-DD. */
export const daysFrom = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY_MS);

/** A day as one says it on `today`: "aujourd’hui", "demain", "samedi". */
export function dayName(date: string, today: string): string {
  const k = daysFrom(today, date);
  if (k === 0) return 'aujourd’hui';
  if (k === 1) return 'demain';
  return new Date(`${date}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long' });
}

/** The latest outing people told of, on a place or near it. */
export interface Outing {
  /** Days before today. */
  ago: number;
  condition: string | null;
  /** On another route nearby rather than on this one. */
  near: boolean;
}

/** What is known of a place for one day. */
export interface Signals {
  /** The forecast at its top that day; null when there is none. */
  day: Day | null;
  /** Snow fallen in the days before, in cm. */
  fresh: number;
  /** Today's avalanche danger of its region (1 to 5), null when unknown or beside the point. */
  danger: number | null;
  /** The latest outing, null when none; only one within FRESH days counts in the score. */
  outing: Outing | null;
}

/** How many days an outing still says something of the conditions. */
export const FRESH = 14;

/** Where an outing is: a point, the day of it, its conditions. */
export interface Reported {
  lon: number;
  lat: number;
  last_report: string | null;
  last_condition: string | null;
}

/** The freshest outing on `place` or, failing that, within `near` metres of it among `others`, done within FRESH
 *  days of `today`; null when none. */
export function freshOuting(place: Reported, others: readonly Reported[], today: string, near = 2000): Outing | null {
  const ago = (r: Reported): number => (r.last_report ? daysFrom(r.last_report, today) : Infinity);
  if (ago(place) <= FRESH) return { ago: ago(place), condition: place.last_condition, near: false };
  const at: LngLat = [place.lon, place.lat];
  const best = others
    .filter((o) => o !== place && ago(o) <= FRESH && haversine(at, [o.lon, o.lat]) <= near)
    .sort((a, b) => ago(a) - ago(b))[0];
  return best ? { ago: ago(best), condition: best.last_condition, near: true } : null;
}

/** The kind of ground, as far as the weather goes: snow is judged with the avalanche danger, rock wants it warm. */
export type Ground = 'snow' | 'rock' | 'other';

const SKY: Record<string, number> = { dégagé: 1.5, 'quelques nuages': 1, couvert: 0, brouillard: -0.5 };
const OUTING: Record<string, number> = { excellent: 2, good: 1.5, average: 0.5, poor: -1, awful: -2 };
const DANGER = [0.5, 0, -1.5, -3, -5];

/** How good the day looks, about -10 to +5: the sky, rain, snow, thunderstorms and wind of the forecast, the cold on
 *  rock, the snow just fallen on what is not skied, the avalanche danger on snow, and what the latest outing
 *  found, half as much when it was nearby rather than on it. 0 when nothing is known. */
export function outlookScore(s: Signals, ground: Ground): number {
  let score = 0;
  const d = s.day;
  if (d) {
    score += SKY[d.sky] ?? 0;
    if (d.storm) score -= 3;
    const wet = Math.max(d.rain, d.snow);
    score -= wet >= 5 ? 2.5 : wet >= 1 ? 1 : 0;
    score -= d.gust >= 70 ? 2.5 : d.gust >= 50 ? 1.5 : d.gust >= 35 ? 0.5 : 0;
    if (ground === 'rock') score += d.tmax >= 8 ? 1 : d.tmax < 3 ? -1.5 : 0;
    if (ground !== 'snow' && s.fresh >= 10) score -= 1.5;
  }
  if (ground === 'snow' && s.danger != null && s.danger >= 1) score += DANGER[s.danger - 1] ?? 0;
  if (s.outing && s.outing.ago <= FRESH) {
    const said = OUTING[s.outing.condition ?? ''] ?? 0.5;
    score += said * (s.outing.near ? 0.5 : 1) * (s.outing.ago <= 7 ? 1 : 0.6);
  }
  return score;
}

/** The signals for each of `dates`, from a forecast that starts on `today`: the snow fallen before is the
 *  forecast's own count up to today plus what falls on the days in between. */
export function daySignals(
  w: Weather | null,
  dates: readonly string[],
  today: string,
): Omit<Signals, 'danger' | 'outing'>[] {
  return dates.map((date) => {
    const k = daysFrom(today, date);
    const before = w?.days.slice(1, Math.max(1, k)) ?? [];
    return {
      day: w?.days[k] ?? null,
      fresh: (w?.recentSnow ?? 0) + before.reduce((a, d) => a + d.snow, 0),
    };
  });
}

/** The best of several days (a weekend), with its index in `days`. */
export function bestDay(days: readonly Signals[], ground: Ground): { at: number; score: number } {
  return days.reduce(
    (best, s, at) => {
      const score = outlookScore(s, ground);
      return score > best.score ? { at, score } : best;
    },
    { at: 0, score: -Infinity },
  );
}

const ago = (days: number): string =>
  days <= 0
    ? 'aujourd’hui'
    : days === 1
      ? 'hier'
      : days < 60
        ? `il y a ${days} jours`
        : days < 730
          ? `il y a ${Math.round(days / 30.4)} mois`
          : `il y a ${Math.round(days / 365)} ans`;

/** The signals in one line: "Samedi : dégagé, 4 °C, rafales 20 km/h · danger 2 aujourd’hui · sortie il y a 3 jours,
 *  conditions bonnes". */
export function outlookLine(s: Signals): string {
  const d = s.day;
  const weather = d
    ? `${d.name.charAt(0).toUpperCase()}${d.name.slice(1)} : ${d.storm ? 'orages' : d.sky}, ${temperature(d.tmax)}, rafales ${speed(d.gust)}`
    : '';
  const danger = s.danger != null && s.danger >= 1 ? `danger ${s.danger} aujourd’hui` : '';
  const said = s.outing ? CONDITIONS[s.outing.condition ?? '']?.label.toLowerCase() : undefined;
  const outing = s.outing
    ? `sortie${s.outing.near ? ' tout près' : ''} ${ago(s.outing.ago)}${said ? `, conditions ${said}` : ''}`
    : '';
  return [weather, danger, outing].filter(Boolean).join(' · ');
}
