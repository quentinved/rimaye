// Coordinates as people write and read them: decimal degrees, degrees-minutes-seconds, UTM, and the Swiss grids
// (LV95 and the older LV03). Pure, for the search box, a place's page and the print grid.
import { deg, rad } from './geo.ts';

/** How a position is written out. */
export type CoordFormat = 'deg' | 'dms' | 'utm' | 'swiss';

export interface LatLon {
  lat: number;
  lon: number;
}

/** A position on the UTM grid: zone 1 to 60, latitude band letter, metres east and north. */
export interface Utm {
  zone: number;
  band: string;
  north: boolean;
  e: number;
  n: number;
}

// ---- UTM: Krüger's series to the third order in n (WGS84), good to a millimetre near the central meridian ----

const A_WGS = 6378137;
const F_WGS = 1 / 298.257223563;
const N3 = F_WGS / (2 - F_WGS);
const K0 = 0.9996;
const RECT = (A_WGS / (1 + N3)) * (1 + N3 ** 2 / 4 + N3 ** 4 / 64);
const ALPHA = [
  N3 / 2 - (2 * N3 ** 2) / 3 + (5 * N3 ** 3) / 16,
  (13 * N3 ** 2) / 48 - (3 * N3 ** 3) / 5,
  (61 * N3 ** 3) / 240,
];
const BETA = [N3 / 2 - (2 * N3 ** 2) / 3 + (37 * N3 ** 3) / 96, N3 ** 2 / 48 + N3 ** 3 / 15, (17 * N3 ** 3) / 480];
const DELTA = [2 * N3 - (2 * N3 ** 2) / 3 - 2 * N3 ** 3, (7 * N3 ** 2) / 3 - (8 * N3 ** 3) / 5, (56 * N3 ** 3) / 15];
const BANDS = 'CDEFGHJKLMNPQRSTUVWX';

/** The UTM zone of a position, Norway's and Svalbard's wider zones included. */
export function utmZone(lat: number, lon: number): number {
  if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) return 32;
  if (lat >= 72 && lat < 84 && lon >= 0 && lon < 42) return lon < 9 ? 31 : lon < 21 ? 33 : lon < 33 ? 35 : 37;
  return Math.min(60, Math.floor((lon + 180) / 6) + 1);
}

/** A position on the UTM grid; `zone` forces one, as a grid drawn across a zone edge needs. */
export function toUtm(lat: number, lon: number, zone = utmZone(lat, lon)): Utm {
  const phi = rad(lat);
  const dl = rad(lon - (zone * 6 - 183));
  const c = (2 * Math.sqrt(N3)) / (1 + N3);
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - c * Math.atanh(c * Math.sin(phi)));
  const xi = Math.atan2(t, Math.cos(dl));
  const eta = Math.atanh(Math.sin(dl) / Math.sqrt(1 + t * t));
  let e = eta;
  let n = xi;
  ALPHA.forEach((a, i) => {
    const j = 2 * (i + 1);
    e += a * Math.cos(j * xi) * Math.sinh(j * eta);
    n += a * Math.sin(j * xi) * Math.cosh(j * eta);
  });
  return {
    zone,
    band: BANDS[Math.max(0, Math.min(19, Math.floor((lat + 80) / 8)))]!,
    north: lat >= 0,
    e: 500000 + K0 * RECT * e,
    n: (lat >= 0 ? 0 : 10000000) + K0 * RECT * n,
  };
}

export function fromUtm(zone: number, north: boolean, east: number, northing: number): LatLon {
  const xi = (northing - (north ? 0 : 10000000)) / (K0 * RECT);
  const eta = (east - 500000) / (K0 * RECT);
  let x = xi;
  let y = eta;
  BETA.forEach((b, i) => {
    const j = 2 * (i + 1);
    x -= b * Math.sin(j * xi) * Math.cosh(j * eta);
    y -= b * Math.cos(j * xi) * Math.sinh(j * eta);
  });
  const chi = Math.asin(Math.sin(x) / Math.cosh(y));
  let phi = chi;
  DELTA.forEach((d, i) => (phi += d * Math.sin(2 * (i + 1) * chi)));
  return { lat: deg(phi), lon: zone * 6 - 183 + deg(Math.atan2(Math.sinh(y), Math.cos(x))) };
}

// ---- Swiss grids: swisstopo's approximate formulas (good to about a metre in Switzerland) ----

/** Where the Swiss grid is worth giving: Switzerland and a band of its neighbours. */
export const inSwissGrid = (lat: number, lon: number): boolean => lat > 45.6 && lat < 48 && lon > 5.7 && lon < 10.7;

/** LV95 (CH1903+): metres east (2 480 000–2 840 000 in Switzerland) and north (1 070 000–1 300 000). */
export function toLv95(lat: number, lon: number): { e: number; n: number } {
  const p = (lat * 3600 - 169028.66) / 10000;
  const l = (lon * 3600 - 26782.5) / 10000;
  return {
    e: 2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p * p - 44.54 * l ** 3,
    n: 1200147.07 + 308807.95 * p + 3745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p ** 3,
  };
}

export function fromLv95(e: number, n: number): LatLon {
  const y = (e - 2600000) / 1000000;
  const x = (n - 1200000) / 1000000;
  const l = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y ** 3;
  const p = 16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.014 * x ** 3;
  return { lat: (p * 100) / 36, lon: (l * 100) / 36 };
}

// ---- Writing a position out ----

const group = (v: number): string => String(Math.round(v)).replace(/\B(?=(\d{3})+$)/g, ' ');

function dms(v: number, pos: string, neg: string): string {
  const s = Math.round(Math.abs(v) * 36000) / 10; // tenths of a second
  const d = Math.floor(s / 3600);
  const m = Math.floor((s - d * 3600) / 60);
  return `${d}°${String(m).padStart(2, '0')}′${(s - d * 3600 - m * 60).toFixed(1).padStart(4, '0')}″ ${v < 0 ? neg : pos}`;
}

/** A position as text in a format; null for the Swiss grid away from Switzerland. */
export function formatCoords(lat: number, lon: number, f: CoordFormat): string | null {
  if (f === 'dms') return `${dms(lat, 'N', 'S')}, ${dms(lon, 'E', 'W')}`;
  if (f === 'utm') {
    const u = toUtm(lat, lon);
    return `${u.zone}${u.band} ${Math.round(u.e)} ${Math.round(u.n)}`;
  }
  if (f === 'swiss') {
    if (!inSwissGrid(lat, lon)) return null;
    const { e, n } = toLv95(lat, lon);
    return `${group(e)} / ${group(n)}`;
  }
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

// ---- Reading what people paste ----

const num = (s: string): number => Number(s.replace(',', '.'));
const valid = (p: LatLon): LatLon | null => (Math.abs(p.lat) <= 85 && Math.abs(p.lon) <= 180 ? p : null);

// "32T 336622 5094092", "32 T 336622E 5094092N". The letter is the latitude band, as maps print it.
function parseUtm(t: string): LatLon | null {
  const m = /^(\d{1,2}) ?([C-HJ-NP-X]) (\d{6}(?:[.,]\d+)?) ?m? ?E? ?[,;/]? ?(\d{6,8}(?:[.,]\d+)?) ?m? ?N?$/i.exec(t);
  const zone = Number(m?.[1]);
  if (!m || zone < 1 || zone > 60) return null;
  return valid(fromUtm(zone, m[2]!.toUpperCase() >= 'N', num(m[3]!), num(m[4]!)));
}

// A number with its thousands set apart or not: "2 600 000", "2600000.5".
const GROUPED = /^\d+(?: \d{3})*(?:\.\d+)?$/;
const isLv95 = (e: number, n: number): boolean => e > 2400000 && e < 2900000 && n > 1000000 && n < 1400000;
const isLv03 = (e: number, n: number): boolean => e > 400000 && e < 900000 && n > 0 && n < 400000;

// "2 600 000 / 1 200 000", "2'600'000, 1'200'000", "E 2600000 N 1200000", LV03's "600 000 200 000". North first
// reads too: the ranges tell them apart.
function parseSwiss(t: string): LatLon | null {
  const s = t
    .replace(/\b(?:LV95|LV03|CH1903\+?|MN95|MN03)\b/gi, '')
    .replace(/[EYNX] ?[:=]? ?(?=\d)/gi, ' ')
    .replace(/['’]/g, ' ')
    .replace(/ +/g, ' ')
    .trim();
  const halves = s.split(/ ?[,;/] ?/);
  const w = s.split(' ');
  const pairs =
    halves.length === 2
      ? [halves]
      : halves.length === 1
        ? w.slice(1).map((_, i) => [w.slice(0, i + 1).join(' '), w.slice(i + 1).join(' ')])
        : [];
  for (const [a = '', b = ''] of pairs) {
    if (!GROUPED.test(a) || !GROUPED.test(b)) continue;
    const x = Number(a.replaceAll(' ', ''));
    const y = Number(b.replaceAll(' ', ''));
    for (const [e, n] of [
      [x, y],
      [y, x],
    ] as const) {
      if (isLv95(e, n)) return fromLv95(e, n);
      if (isLv03(e, n)) return fromLv95(e + 2000000, n + 1000000);
    }
  }
  return null;
}

// Degrees with or without minutes and seconds, the hemisphere before or after each, latitude first unless the
// letters say otherwise: "45.9763, 7.6586", "45°58'34.7"N 7°39'31"E", "N 45° 58.578' E 7° 39.516'", "-33.65 -70.01".
// O is the French and Spanish west.
function parseDegrees(t: string): LatLon | null {
  const s = t
    .replace(/[′’‘]/g, "'")
    .replace(/[″“”]|''/g, '"')
    .replace(/º/g, '°');
  if (!/^[\s\d.,;:/°'"+\-NSEWO]+$/i.test(s)) return null;
  const tokens = s.match(/[NSEWO]|-?\d+(?:[.,]\d+)?|°/gi) ?? [];
  const isSide = (x: string | undefined): boolean => /^[NSEWO]$/i.test(x ?? '');
  const lead = isSide(tokens[0]);
  const groups: { parts: string[]; side?: string }[] = [];
  let open = false; // the last group still takes numbers
  for (const [i, tok] of tokens.entries()) {
    const cur = groups.at(-1);
    if (isSide(tok)) {
      if (lead) groups.push({ parts: [], side: tok.toUpperCase() });
      else if (cur && open) cur.side = tok.toUpperCase();
      open = lead;
    } else if (tok !== '°') {
      // Without letters, a number marked as degrees starts the other coordinate.
      if (!cur || !open || (!lead && tokens[i + 1] === '°' && cur.parts.length)) groups.push({ parts: [] });
      groups.at(-1)!.parts.push(tok);
      open = true;
    }
  }
  // Plain numbers alone: two, four or six of them.
  const flat = groups.length === 1 && !groups[0]!.side ? groups[0]!.parts : null;
  const both =
    flat && flat.length % 2 === 0
      ? [{ parts: flat.slice(0, flat.length / 2) }, { parts: flat.slice(flat.length / 2) }]
      : groups;
  if (both.length !== 2) return null;
  const [a, b] = both.map(({ parts, side }: { parts: string[]; side?: string }) => {
    const [d = '', m = '0', sec = '0', ...rest] = parts;
    const [mv, sv] = [num(m), num(sec)];
    if (!parts.length || rest.length || mv >= 60 || sv >= 60) return null;
    const v = Math.abs(num(d)) + mv / 60 + sv / 3600;
    return { v: d.startsWith('-') || /[SWO]/.test(side ?? '') ? -v : v, side: side ?? '' };
  });
  const isLat = (side: string): boolean => /[NS]/.test(side);
  const isLon = (side: string): boolean => /[EWO]/.test(side);
  if (!a || !b || (isLat(a.side) && isLat(b.side)) || (isLon(a.side) && isLon(b.side))) return null;
  return valid(isLon(a.side) || isLat(b.side) ? { lat: b.v, lon: a.v } : { lat: a.v, lon: b.v });
}

/** A position from text someone pasted: degrees in any usual form, UTM, or the Swiss grids, said by `as`. Null
 *  when the text is not one. */
export function parseCoordinates(text: string): (LatLon & { as: CoordFormat }) | null {
  const t = text.trim().replace(/\s+/g, ' ');
  const utm = parseUtm(t);
  if (utm) return { ...utm, as: 'utm' };
  const swiss = parseSwiss(t);
  if (swiss) return { ...swiss, as: 'swiss' };
  const d = parseDegrees(t);
  return d && { ...d, as: /['"°′″’]/.test(t) ? 'dms' : 'deg' };
}

/** A bearing and a distance as typed: "127°, 850 m", "127 0.85 km", "127° mag 850 m" for a compass bearing. The
 *  distance needs its unit, so that it is not read as coordinates. */
export function parseBearing(text: string): { bearing: number; metres: number; magnetic: boolean } | null {
  const m = /^(\d{1,3}(?:[.,]\d+)?) ?°? ?(mag(?:netic)?|true)? ?[,;/]? ?(\d+(?:[.,]\d+)?) ?(km|m)$/i.exec(
    text.trim().replace(/\s+/g, ' '),
  );
  if (!m) return null;
  const bearing = num(m[1]!);
  const metres = num(m[3]!) * (m[4]!.toLowerCase() === 'km' ? 1000 : 1);
  if (bearing > 360 || metres <= 0) return null;
  return { bearing: bearing % 360, metres, magnetic: /^mag/i.test(m[2] ?? '') };
}
