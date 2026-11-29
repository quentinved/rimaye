/** An activity the Lines menu offers: the Camptocamp activities it stands for. */
export interface Chip {
  id: string;
  label: string;
  acts: string[];
  /** The map tools this activity needs, the others step out of the way; All and a mix show them all. */
  uses?: readonly string[];
}

/** The activities ticked in the Lines menu as one chip. `chips[0]` is All; null is everything ticked. */
export function ticked(chips: readonly [Chip, ...Chip[]], ids: readonly string[] | null): Chip {
  const on = chips.slice(1).filter((c) => !ids || ids.includes(c.id));
  // Nothing ticked hides the lines on the map, but the lists still show every activity.
  if (on.length === 0 || on.length === chips.length - 1) return chips[0];
  if (on.length === 1) return on[0]!;
  return { id: 'mix', label: on.map((c) => c.label).join(', '), acts: on.flatMap((c) => c.acts) };
}

const CLIMBS = new Set(['rock_climbing', 'mountain_climbing', 'snow_ice_mixed', 'ice_climbing']);

/** Only climbing and alpine routes: most have no line, so their dots and names show from further out. */
export const climbingOnly = (acts: readonly string[]): boolean => acts.length > 0 && acts.every((a) => CLIMBS.has(a));
