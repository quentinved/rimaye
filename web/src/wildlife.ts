// Wildlife on a line: the sensitive areas of Biodiv'sports the line passes through, the months they count and
// what the body in charge asks. Shown on an itinerary's page only when its line crosses one.
import { sensitiveAreas } from './sites/biodiv-sports.ts';
import { escapeHtml } from './ui.ts';
import type { AreaShape, SensitiveArea } from './sites/biodiv-sports.ts';
import type { Family } from './safety.ts';

type At = { lng: number; lat: number };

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

/** The areas a line passes through that concern its kind of outing; twins (same name, same word) count once. */
export function crossed(line: At[], areas: SensitiveArea[], fam: Family): SensitiveArea[] {
  const mine = ON_FOOT.has(fam) ? [1] : [1, 2];
  const seen = new Set<string>();
  return areas.filter((a) => {
    if (!a.practices.some((p) => mine.includes(p)) || !line.some((p) => inside(p, a.geometry))) return false;
    const key = `${a.name}|${a.description}`;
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

const clip = (text: string, most = 320): string =>
  text.length <= most ? text : `${text.slice(0, text.lastIndexOf(' ', most))}…`;

/** The section's HTML; `month` is 0 for January. The areas that count this month come first. */
export function wildlifeHtml(areas: SensitiveArea[], month: number): string {
  const rows = [...areas]
    .sort((a, b) => Number(b.period[month] ?? false) - Number(a.period[month] ?? false))
    .map((a) => {
      const when = months(a.period);
      const now = a.period[month] ?? false;
      const more = a.info_url
        ? ` <a href="${escapeHtml(a.info_url)}" target="_blank" rel="noopener">En savoir plus</a>`
        : '';
      return `<li data-now="${now}"><b>${escapeHtml(a.name)}</b>${when ? ` <small>sensible ${when}${now && a.period.includes(false) ? ', donc en ce moment' : ''}</small>` : ''}
        <p>${escapeHtml(clip(a.description))}${more}</p></li>`;
    });
  return `<h3>Faune sensible sur la ligne</h3><ul class="wildlife-list">${rows.join('')}</ul>
    <p class="footnote">Zones et consignes de Biodiv’sports (LPO et gestionnaires locaux), en France. Sur place, les panneaux font foi.</p>`;
}

const shown = new WeakMap<HTMLElement, number>();

/** Fills the wildlife section of an itinerary's page, or leaves it hidden when its line crosses no area. */
export function showWildlife(el: HTMLElement | null, line: At[], fam: Family): void {
  if (!el) return;
  const seq = (shown.get(el) ?? 0) + 1;
  shown.set(el, seq);
  el.hidden = true;
  if (line.length < 2) return;
  let [w, s, e, n] = [180, 90, -180, -90];
  for (const p of line) {
    w = Math.min(w, p.lng);
    e = Math.max(e, p.lng);
    s = Math.min(s, p.lat);
    n = Math.max(n, p.lat);
  }
  // Biodiv'sports covers France: a line wholly elsewhere is not asked about.
  if (e < -5.5 || w > 9.8 || n < 41 || s > 51.5) return;
  sensitiveAreas([w, s, e, n]).then(
    (areas) => {
      const on = crossed(line, areas, fam);
      if (shown.get(el) !== seq || !el.isConnected || !on.length) return;
      el.innerHTML = wildlifeHtml(on, new Date().getMonth());
      el.hidden = false;
    },
    () => undefined,
  );
}
