// Wildlife zones: the places where the law or the body in charge asks people to keep away from animals, each read
// from its authority's own service and put in one shape (Zone). A line's page lists the zones its line passes
// through; the map draws them (wildlife-zones.ts).
import { sensitiveAreas } from './sites/biodiv-sports.ts';
import { swissZones } from './sites/geo-admin.ts';
import { TYROL, tyrolProtectionZones, tyrolRestAreas } from './sites/tiris.ts';
import { NORWAY, norwegianBans } from './sites/miljodirektoratet.ts';
import { SWEDEN, swedishBans } from './sites/naturvardsverket.ts';
import { vorarlbergZones } from './sites/versant.ts';
import { FRANCE, SWITZERLAND } from './sites/aerial.ts';
import { escapeHtml } from './ui.ts';
import type { MultiPolygon, Polygon } from 'geojson';
import type { Bounds } from './sites/aerial.ts';
import type { AreaShape, SensitiveArea } from './sites/biodiv-sports.ts';
import type { SwissZone } from './sites/geo-admin.ts';
import type { TyrolProtectionZone, TyrolRestArea } from './sites/tiris.ts';
import type { NorwegianBan } from './sites/miljodirektoratet.ts';
import type { SwedishBan } from './sites/naturvardsverket.ts';
import type { VorarlbergZone } from './sites/versant.ts';
import type { Family } from './safety.ts';

/** A wildlife zone in the app's own shape, whoever publishes it. */
export interface Zone {
  name: string;
  /** January to December: true in the months it counts; every month when the body does not say. */
  period: boolean[];
  /** When it counts, in words: "de décembre à avril", "du 20 décembre au 30 avril", or the body's own words. */
  when: string;
  /** What is asked, in a few words of French; empty when only `note` says it. */
  rule: string;
  /** A rule of law, or a request. */
  binding: boolean;
  /** The body's own words, in its own language. */
  note: string;
  url: string | null;
  /** Who publishes it, as the credit names it. */
  by: string;
  /** The sports it concerns, as Biodiv'sports numbers them: 1 on the ground, 2 on a wall, 3 in the air. */
  practices: number[];
  geometry: AreaShape;
}

type At = { lng: number; lat: number };
type Outline = Polygon | MultiPolygon | null | undefined;

function inRing(p: At, ring: number[][]): boolean {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi = 0, yi = 0] = ring[i] ?? [];
    const [xj = 0, yj = 0] = ring[j] ?? [];
    if (yi > p.lat !== yj > p.lat && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}

const polygons = (g: AreaShape): number[][][][] =>
  g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];

const inside = (p: At, g: AreaShape): boolean =>
  polygons(g).some(([outer, ...holes]) => outer !== undefined && inRing(p, outer) && !holes.some((h) => inRing(p, h)));

const ON_FOOT = new Set<Family>(['snow', 'hike', 'mtb']);

/** The zones a line passes through that concern its kind of outing; twins (same name, same word) count once. */
export function crossed(line: At[], zones: Zone[], fam: Family): Zone[] {
  const mine = ON_FOOT.has(fam) ? [1] : [1, 2];
  const seen = new Set<string>();
  return zones.filter((z) => {
    if (!z.practices.some((p) => mine.includes(p)) || !line.some((p) => inside(p, z.geometry))) return false;
    const key = `${z.name}|${z.note}`;
    return !seen.has(key) && Boolean(seen.add(key));
  });
}

const MONTHS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];
const from = (m: number): string => (/^[ao]/.test(MONTHS[m] ?? '') ? `d’${MONTHS[m]}` : `de ${MONTHS[m]}`);

/** The months of an area in words: "toute l’année", "de décembre à avril", "en mai et d’août à octobre". */
export function months(period: boolean[]): string {
  if (period.length === 12 && period.every(Boolean)) return 'toute l’année';
  const runs: [number, number][] = [];
  for (let m = 0; m < 12; m++) {
    if (!period[m]) continue;
    const last = runs.at(-1);
    if (last && last[1] === m - 1) last[1] = m;
    else runs.push([m, m]);
  }
  // A winter that passes New Year is one stretch, not two.
  const first = runs[0];
  const last = runs.at(-1);
  if (first && last && first !== last && first[0] === 0 && last[1] === 11) {
    first[0] = last[0];
    runs.pop();
    runs.push(runs.shift() ?? first);
  }
  return runs.map(([a, b]) => (a === b ? `en ${MONTHS[a]}` : `${from(a)} à ${MONTHS[b]}`)).join(' et ');
}

const ALL_YEAR = Array<boolean>(12).fill(true);
// A zone asked of the services at a point comes without its outline.
const NOWHERE: AreaShape = { type: 'GeometryCollection' };
const EVERY_SPORT = [1, 2, 3];

/** When a zone counts, from the first two dates in a body's words ("01.12. - 30.04.", "1.3-31.7", "15/5 1/8"):
 *  "du 1er décembre au 30 avril" and its months. Words without two dates are kept as they are, every month
 *  counting, since nothing says when they do not. */
export function dates(text: string): Pick<Zone, 'period' | 'when'> {
  const [a, b] = [...text.matchAll(/(\d{1,2})\s*[./]\s*(\d{1,2})/g)].map(([, d, m]) => [Number(d), Number(m) - 1]);
  const words = { period: ALL_YEAR, when: text.trim().replace(/\.+$/, '') };
  if (!a || !b) return words;
  const [d1 = 0, m1 = -1] = a;
  const [d2 = 0, m2 = -1] = b;
  if (![d1, d2].every((d) => d >= 1 && d <= 31) || ![m1, m2].every((m) => m >= 0 && m <= 11)) return words;
  if (d1 === 1 && m1 === 0 && d2 === 31 && m2 === 11) return { period: ALL_YEAR, when: 'toute l’année' };
  const inOrder = m1 < m2 || (m1 === m2 && d1 <= d2);
  const day = (d: number): string => (d === 1 ? '1er' : String(d));
  return {
    period: MONTHS.map((_, m) => (inOrder ? m >= m1 && m <= m2 : m >= m1 || m <= m2)),
    when: `du ${day(d1)} ${MONTHS[m1]} au ${day(d2)} ${MONTHS[m2]}`,
  };
}

// Of a French regulation's rules, those that touch someone moving through: not the camper vans or the fishing.
const MOVING = /accès|sentier|ski|escalade|alpinisme|raquette|parapente|deltaplane|vtt|bivouac|canyon/i;

/** A Biodiv'sports area: an area under a regulation (no species) is binding, a species' area is a request. */
export const fromBiodiv = (a: SensitiveArea): Zone => ({
  name: a.name,
  period: a.period,
  when: months(a.period),
  rule: a.rules.filter((r) => MOVING.test(r)).join(' · '),
  binding: a.species_id === null,
  note: a.description,
  url: a.info_url,
  by: 'Biodiv’sports',
  practices: a.practices,
  geometry: a.geometry,
});

/** A Swiss rest zone or game reserve; a row of their network of allowed routes is not a zone. "Autre disposition"
 *  says the rule is in the canton's words. */
export function fromSwiss({ properties: p, geometry }: SwissZone): Zone | null {
  const name = (p.wrz_name ?? p.jb_name)?.replace(/\s*\(Nr\.[^)]*\)$/, '');
  if (!name) return null;
  return {
    name,
    ...dates(p.schutzzeit ?? ''),
    rule: p.best_fr && !p.best_fr.startsWith('Autre') ? p.best_fr : '',
    binding: p.schutzs_de !== 'empfohlen',
    note: p.zusatzinformation ?? '',
    url: p.url_kanton ?? null,
    by: 'OFEV',
    practices: EVERY_SPORT,
    geometry: geometry ?? NOWHERE,
  };
}

/** A Tyrolean rest area: the hunting law's ban, in the winter feeding time. */
export const fromTyrolRestArea = (p: TyrolRestArea, geometry: Outline): Zone => ({
  name: p.BEZEICHNUNG,
  period: dates('16.11. 15.05.').period,
  when: 'pendant l’affouragement d’hiver, au plus du 16 novembre au 15 mai',
  rule: 'Interdiction d’accès hors des routes et chemins ouverts à tous, des itinéraires de ski habituels et des pistes',
  binding: true,
  note: '',
  url: null,
  by: 'Land Tirol',
  practices: EVERY_SPORT,
  geometry: geometry ?? NOWHERE,
});

const PROTECTS: Record<string, string> = {
  SGBiAu: 'le tétras-lyre et le grand tétras',
  SGGaSt: 'les chamois et les bouquetins',
  SGRot: 'le cerf',
  SGOsw: 'la forêt qui protège la vallée',
};

/** A Tyrolean protection zone: agreed with ski tourers, asked of them in winter. */
export const fromTyrolZone = (p: TyrolProtectionZone, geometry: Outline): Zone => ({
  name: p.ORTSBEZEICHNUNG.replace(/^[A-Za-z]{3}_/, ''),
  ...dates('01.12. 15.04.'),
  rule: `Merci de ne pas y entrer, pour ${PROTECTS[p.OBJEKT] ?? 'la faune et la forêt'}`,
  binding: false,
  note: '',
  url: p.LINK,
  by: 'Land Tirol',
  practices: EVERY_SPORT,
  geometry: geometry ?? NOWHERE,
});

/** A Vorarlberg rest zone: the hunting law (§ 33) bars it except on the roads, paths and pistes open to all. */
export const fromVorarlberg = (p: VorarlbergZone, geometry: Outline): Zone => ({
  name: p.name,
  ...dates([p.befristet_, p.befristet1].filter(Boolean).join(' – ')),
  rule: 'Interdiction d’accès, sauf sur les routes, chemins et pistes ouverts à tous',
  binding: true,
  note: '',
  url: 'https://vorarlberg.at/-/wildruhezonen',
  by: 'Land Vorarlberg',
  practices: EVERY_SPORT,
  geometry: geometry ?? NOWHERE,
});

/** A Norwegian ban on going in; its exceptions are in the agency's words. */
export const fromNorway = (p: NorwegianBan, geometry: Outline): Zone => ({
  name: p.navn,
  ...dates(/Ferdselsforbud \(([^)]*)\)/.exec(p.restriksjonerBeskrivelse ?? '')?.[1] ?? ''),
  rule: 'Interdiction d’accès',
  binding: true,
  note: p.restriksjonerBeskrivelse ?? '',
  url: p.faktaark,
  by: 'Miljødirektoratet',
  practices: EVERY_SPORT,
  geometry: geometry ?? NOWHERE,
});

const FOR: Record<string, string> = { Fågel: 'pour protéger les oiseaux', Säl: 'pour protéger les phoques' };

/** A Swedish access ban. */
export const fromSweden = (p: SwedishBan): Zone => ({
  name: [p.OBJEKTNAMN, p.FORESKRIFTSOMRADENAMN.trim()].filter(Boolean).join(' – '),
  ...dates(`${p.FRANDATUM} ${p.TILLDATUM}`),
  rule: ['Interdiction d’accès', FOR[p.FORESKRIFTSSUBTYP]].filter(Boolean).join(', '),
  binding: true,
  note: '',
  url: null,
  by: 'Naturvårdsverket',
  practices: EVERY_SPORT,
  geometry: NOWHERE,
});

/** A service that gives the zones in a box, with their outlines, and the box it covers. */
interface Source {
  covers: Bounds;
  zones: (box: Bounds, signal: AbortSignal) => Promise<Zone[]>;
}

const VORARLBERG: Bounds = [9.53, 46.84, 10.24, 47.6];
// Some fifty zones in all, asked once.
let vorarlberg: Promise<Zone[]> | null = null;

/** The services whose zones the app draws itself, for want of their own tiles. */
export const DRAWN: Source[] = [
  { covers: FRANCE, zones: (box, signal) => sensitiveAreas(box, signal).then((all) => all.map(fromBiodiv)) },
  {
    covers: TYROL,
    zones: async (box, signal) => {
      const [rest, asked] = await Promise.all([tyrolRestAreas(box, signal), tyrolProtectionZones(box, signal)]);
      return [
        ...rest.features.map((f) => fromTyrolRestArea(f.properties, f.geometry)),
        ...asked.features.map((f) => fromTyrolZone(f.properties, f.geometry)),
      ];
    },
  },
  {
    covers: VORARLBERG,
    zones: () =>
      (vorarlberg ??= vorarlbergZones()
        .then((all) => all.features.map((f) => fromVorarlberg(f.properties, f.geometry)))
        .catch((err: unknown) => {
          vorarlberg = null;
          throw err;
        })),
  },
  {
    covers: NORWAY,
    zones: (box, signal) =>
      norwegianBans(box, signal).then((all) => all.features.map((f) => fromNorway(f.properties, f.geometry))),
  },
];

/** Switzerland draws its own (map.ts); a line's page asks it for the zones' outlines. */
const SWISS: Source = {
  covers: SWITZERLAND,
  zones: (box, signal) => swissZones(box, signal).then((all) => all.flatMap((z) => fromSwiss(z) ?? [])),
};

const overlaps = (a: Bounds, b: Bounds): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** The zones that touch a box, from the services that cover it; one that fails leaves out only its own. */
export async function zonesIn(box: Bounds, sources: Source[], signal: AbortSignal): Promise<Zone[]> {
  const asked = sources.filter((s) => overlaps(s.covers, box)).map((s) => s.zones(box, signal));
  return (await Promise.allSettled(asked)).flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
}

/** What Switzerland and Sweden, which draw their own zones, hold at a point. */
export async function zonesAt(lng: number, lat: number, signal: AbortSignal): Promise<Zone[]> {
  const box: Bounds = [lng, lat, lng, lat];
  const asked = [
    overlaps(SWITZERLAND, box) && swissZones([lng, lat], signal).then((all) => all.flatMap((z) => fromSwiss(z) ?? [])),
    overlaps(SWEDEN, box) && swedishBans([lng, lat], signal).then((all) => all.map(fromSweden)),
  ].filter((p) => p !== false);
  return (await Promise.allSettled(asked)).flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
}

const clip = (text: string, most = 320): string =>
  text.length <= most ? text : `${text.slice(0, text.lastIndexOf(' ', most))}…`;

const kind = (z: Zone): string => (z.binding ? 'Réglementé' : 'Recommandé');
const more = (z: Zone): string =>
  z.url ? ` <a href="${escapeHtml(z.url)}" target="_blank" rel="noopener">En savoir plus</a>` : '';

/** What a tap on a zone shows: who says it, its name, when it counts and what is asked. */
export function zoneHtml(z: Zone): string {
  return `<small class="tip-kind">${kind(z)} · ${escapeHtml(z.by)}</small><b>${escapeHtml(z.name)}</b>
    ${z.when ? `<span>${escapeHtml(z.when.charAt(0).toUpperCase() + z.when.slice(1))}</span>` : ''}
    ${z.rule ? `<span>${escapeHtml(z.rule)}</span>` : ''}
    ${z.note || z.url ? `<small class="zone-note">${escapeHtml(clip(z.note, 160))}${more(z)}</small>` : ''}`;
}

const CREDIT: Record<string, string> = {
  'Biodiv’sports': 'Biodiv’sports (LPO et gestionnaires locaux)',
  OFEV: 'OFEV (BAFU)',
  'Land Tirol': 'Land Tirol – data.tirol.gv.at',
  'Land Vorarlberg': 'Land Vorarlberg – data.vorarlberg.gv.at',
  Miljødirektoratet: 'Miljødirektoratet (NLOD)',
};

/** The section's HTML; `month` is 0 for January. The zones that count this month come first. */
export function wildlifeHtml(zones: Zone[], month: number): string {
  const rows = [...zones]
    .sort((a, b) => Number(b.period[month] ?? false) - Number(a.period[month] ?? false))
    .map((z) => {
      const now = (z.period[month] ?? false) && z.period.includes(false) ? ', donc en ce moment' : '';
      return `<li data-now="${Boolean(now)}"><b>${escapeHtml(z.name)}</b> <small>${kind(z)}${z.when ? `\u00a0: ${escapeHtml(z.when)}` : ''}${now}</small>
        <p>${z.rule ? `${escapeHtml(z.rule)}. ` : ''}${escapeHtml(clip(z.note))}${more(z)}</p></li>`;
    });
  const by = [...new Set(zones.map((z) => CREDIT[z.by] ?? z.by))].join(', ');
  return `<h3>Faune sensible sur la ligne</h3><ul class="wildlife-list">${rows.join('')}</ul>
    <p class="footnote">Zones et consignes\u00a0: ${escapeHtml(by)}. Sur place, les panneaux font foi.</p>`;
}

const shown = new WeakMap<HTMLElement, number>();

/** Fills the wildlife section of an itinerary's page, or leaves it hidden when its line crosses no zone. */
export function showWildlife(el: HTMLElement | null, line: At[], fam: Family): void {
  if (!el) return;
  const seq = (shown.get(el) ?? 0) + 1;
  shown.set(el, seq);
  el.hidden = true;
  if (line.length < 2) return;
  const box: Bounds = [180, 90, -180, -90];
  for (const p of line) {
    box[0] = Math.min(box[0], p.lng);
    box[2] = Math.max(box[2], p.lng);
    box[1] = Math.min(box[1], p.lat);
    box[3] = Math.max(box[3], p.lat);
  }
  void zonesIn(box, [...DRAWN, SWISS], AbortSignal.timeout(12000)).then((zones) => {
    const on = crossed(line, zones, fam);
    if (shown.get(el) !== seq || !el.isConnected || !on.length) return;
    el.innerHTML = wildlifeHtml(on, new Date().getMonth());
    el.hidden = false;
  });
}
