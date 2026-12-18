// A ski resort's runs as its skiers read them: their colours, which differ between Europe, North America and
// Japan, and the ground around the resort a ski tour from it starts on.
import { rad } from './geo.ts';

/** What a resort's page shows, as the sync builds it (`resort` in openskimap.rs). */
export interface Resort {
  /** Kilometres of downhill runs in all, and by difficulty as OpenStreetMap grades them. */
  km: number;
  runs: Record<string, number>;
  /** Whose colours the difficulties take: europe, north_america or japan. */
  convention: string | null;
  lifts: number;
  top: number | null;
  bottom: number | null;
  website: string | null;
  /** [w, s, e, n] */
  bbox: [number, number, number, number];
}

/** One colour of run, with what the resort has of it. */
export interface RunLevel {
  label: string;
  color: string;
  km: number;
}

const COLOURS = {
  green: ['Vertes', '#2e9e44'],
  blue: ['Bleues', '#2563eb'],
  red: ['Rouges', '#dc2626'],
  black: ['Noires', '#111827'],
  orange: ['Freeride', '#f97316'],
  grey: ['Autres', '#9ca3af'],
} as const;
type Colour = keyof typeof COLOURS;

// The colour of each grade in each part of the world, as OpenSkiMap's format sets them: Europe puts the novice runs
// in green and the easy ones in blue, North America and Japan both in green.
const EUROPE: Record<string, Colour> = {
  novice: 'green',
  easy: 'blue',
  intermediate: 'red',
  advanced: 'black',
  expert: 'black',
  freeride: 'orange',
  extreme: 'orange',
};
const CONVENTIONS: Record<string, Record<string, Colour>> = {
  europe: EUROPE,
  north_america: { ...EUROPE, easy: 'green', intermediate: 'blue' },
  japan: { ...EUROPE, easy: 'green' },
};

/** A resort's runs by the colours its skiers know, green to black, then freeride and the ungraded ones. */
export function runLevels(convention: string | null, runs: Readonly<Record<string, number>>): RunLevel[] {
  const colours = CONVENTIONS[convention ?? ''] ?? EUROPE;
  const km = new Map<Colour, number>();
  for (const [grade, length] of Object.entries(runs)) {
    const c = colours[grade] ?? 'grey';
    km.set(c, (km.get(c) ?? 0) + length);
  }
  return (Object.keys(COLOURS) as Colour[])
    .map((c) => ({ label: COLOURS[c][0], color: COLOURS[c][1], km: Math.round((km.get(c) ?? 0) * 10) / 10 }))
    .filter((l) => l.km > 0);
}

/** The resort's box with `km` more on each side, as the API's bbox: a tour may start from the top lift. */
export function aroundResort([w, s, e, n]: Resort['bbox'], km: number): string {
  const dLat = km / 111;
  const dLon = dLat / Math.cos(rad((s + n) / 2));
  return [w - dLon, s - dLat, e + dLon, n + dLat].map((v) => v.toFixed(5)).join(',');
}
