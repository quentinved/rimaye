// Metric or imperial: the conversions, how each value is written, and which units the visitor reads. Values come in
// as the app keeps them (metres, km/h, °C) and leave as text in the chosen units.

export type Units = 'metric' | 'imperial';

const FEET = 3.28084; // per metre
const MILE = 1609.344; // metres

/** The units a browser's language points at: imperial for the United States, Liberia and Myanmar, metric
 *  elsewhere. */
// shortcut: Britain reads metric here though it walks in miles and climbs in feet, a third choice if British
// visitors ask for it.
export const unitsFor = (locale: string): Units => (/-(US|LR|MM)$/i.test(locale) ? 'imperial' : 'metric');

let chosen: Units = 'metric';
/** The units the page writes in. */
export const units = (): Units => chosen;
/** Sets the units the page writes in, once, before it draws anything. */
export const useUnits = (u: Units): void => {
  chosen = u;
};

/** A count as the French page writes it: 1 234 grouped with a thin space. */
const count = (n: number): string => Math.round(n).toLocaleString('fr-FR');

/** A height in the chosen units, as a number: for an axis or a map label that prints its unit once. */
export const heightOf = (m: number, u: Units = chosen): number => (u === 'imperial' ? m * FEET : m);
export const heightUnit = (u: Units = chosen): string => (u === 'imperial' ? 'ft' : 'm');

/** A height, a climb or a descent given in metres; `step` rounds it (a cloud base to the nearest hundred). */
export const height = (m: number, u: Units = chosen, step = 1): string =>
  `${count(Math.round(heightOf(m, u) / step) * step)} ${heightUnit(u)}`;

/** A distance given in metres: short ones in metres or feet, longer ones in km or miles. */
export function distance(m: number, u: Units = chosen): string {
  if (u === 'metric') return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
  const mi = m / MILE;
  // Under a tenth of a mile, a walker counts in feet.
  return mi < 0.1 ? `${Math.round(m * FEET)} ft` : `${mi.toFixed(mi < 10 ? 1 : 0)} mi`;
}

/** A speed given in km/h, as a number in the chosen units: for a table that prints its unit once. */
export const speedOf = (kmh: number, u: Units = chosen): number => Math.round(u === 'imperial' ? kmh / 1.609344 : kmh);
export const speedUnit = (u: Units = chosen): string => (u === 'imperial' ? 'mph' : 'km/h');
export const speed = (kmh: number, u: Units = chosen): string => `${speedOf(kmh, u)} ${speedUnit(u)}`;

/** A temperature given in °C, as a number in the chosen units, with a true minus sign. */
export const temperatureOf = (c: number, u: Units = chosen): string =>
  String(Math.round(u === 'imperial' ? (c * 9) / 5 + 32 : c)).replace('-', '−');
export const temperature = (c: number, u: Units = chosen): string =>
  `${temperatureOf(c, u)} °${u === 'imperial' ? 'F' : 'C'}`;
