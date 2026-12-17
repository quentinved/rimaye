// Which season the map shows: the calendar's, unless someone chose the other one since that season began.
import type { Season } from './types.ts';

/** The calendar's season on day `d`: winter from 1 October, summer from 1 April. */
export const calendarSeason = (d: Date): Season => (d.getMonth() >= 9 || d.getMonth() <= 2 ? 'winter' : 'summer');

/** The day (ISO) the last `season` began, on or before `d`: the last 1 October for winter, 1 April for summer. */
export function seasonStart(season: Season, d: Date): string {
  const startMonth = season === 'winter' ? 9 : 3;
  const year = d.getMonth() >= startMonth ? d.getFullYear() : d.getFullYear() - 1;
  return `${year}-${String(startMonth + 1).padStart(2, '0')}-01`;
}

/** The stretch of the calendar day `d` is in, named by the day it began: a choice holds until the next one. */
export const periodOf = (d: Date): string => seasonStart(calendarSeason(d), d);

/** The season to show on `today`: `chosen` if it was chosen in today's stretch of the calendar (`since`, from
 *  periodOf), else the calendar's. A choice saved without `since` was made before choices expired: an earlier one. */
export const seasonToShow = (chosen: Season, since: string | undefined, today: Date): Season =>
  since === periodOf(today) ? chosen : calendarSeason(today);

/** The months a line is usually done, first and last (0 for January), from its outings counted by month: from the
 *  busiest month, the run grows towards the busier side until it holds two thirds of them. It may wrap past December.
 *  Null under `least` outings, too few to say. */
export function usualMonths(counts: readonly number[], least = 5): [first: number, last: number] | null {
  const all = counts.reduce((a, b) => a + b, 0);
  if (all < least) return null;
  const at = (m: number): number => counts[(m + 12) % 12] ?? 0;
  let first = counts.indexOf(Math.max(...counts));
  let last = first;
  let held = at(first);
  while (held * 3 < all * 2 && last - first < 11) {
    if (at(first - 1) > at(last + 1)) held += at(--first);
    else held += at(++last);
  }
  return [(first + 12) % 12, last % 12];
}
