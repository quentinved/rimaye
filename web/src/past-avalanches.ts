// Past avalanches: the accidents the SLF recorded in Switzerland since 1970/71, and the avalanches the Tyrol and
// Carinthia services recorded since October 2026 (/api/avalanches; server/src/slf.rs and avalanche.rs). A dot where
// each one started, coloured by what became of the people; the avalanche card sums up those in view, and a route's
// page counts those that started near its line. History is not a forecast: it says where snow has slid before.
import type { GeoJSONSource, Map as MapLibreMap, Popup } from 'maplibre-gl';
import { $, escapeHtml, fmtDate, fmtM, tapBox } from './ui.ts';
import { ASPECTS, aspectLabel, flatViewBox } from './geo.ts';
import type { Coord } from './geo.ts';
import type { Family } from './safety.ts';
import { api } from './sites/versant.ts';
import { filming } from './story.ts';

/** An avalanche as /api/avalanches gives it (`avalanches` in store.rs): where it started, how high, facing where,
 *  and the people it caught and killed (null when not known). */
export interface Recorded {
  source: string;
  day: string;
  within: number | null;
  elevation: number | null;
  aspect: string | null;
  place: string | null;
  caught: number | null;
  dead: number | null;
  url: string;
}
interface Found {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: Recorded & { outcome?: Outcome };
}
interface Collection {
  type: 'FeatureCollection';
  features: Found[];
}

export type Outcome = 'dead' | 'caught' | 'none';
export const outcome = (a: Pick<Recorded, 'caught' | 'dead'>): Outcome =>
  (a.dead ?? 0) > 0 ? 'dead' : (a.caught ?? 0) > 0 ? 'caught' : 'none';
const OUTCOMES: Record<Outcome, { color: string; kind: string; legend: [string, string] }> = {
  dead: { color: '#111827', kind: 'Avalanche mortelle', legend: ['mortelle', 'mortelles'] },
  caught: {
    color: '#e11d48',
    kind: 'Accident d’avalanche',
    legend: ['avec des personnes prises', 'avec des personnes prises'],
  },
  none: {
    color: '#94a3b8',
    kind: 'Avalanche observée',
    legend: ['sans personne prise ou inconnu', 'sans personne prise ou inconnu'],
  },
};

/** Who recorded an avalanche, as their terms ask to credit them. */
const BY: Record<string, { name: string; link: string }> = {
  slf: { name: 'SLF', link: 'https://www.slf.ch' },
  'at-07': { name: 'Lawinenwarndienst Tirol, via avalanche.report', link: 'https://avalanche.report/incidents' },
  'at-02': { name: 'Lawinenwarndienst Kärnten, via avalanche.report', link: 'https://avalanche.report/incidents' },
};
const LICENCE =
  '<a href="https://creativecommons.org/licenses/by/4.0/deed.fr" target="_blank" rel="noopener">CC BY 4.0</a>';
const CREDIT = `Avalanches passées\u00a0: <a href="https://www.slf.ch" target="_blank" rel="noopener">WSL Institut pour l’étude de la neige et des avalanches SLF</a>, Lawinenwarndienst Tirol et Kärnten via <a href="https://avalanche.report" target="_blank" rel="noopener">avalanche.report</a> (CC BY 4.0)`;
const NOT_A_FORECAST =
  'L’historique n’est pas une prévision\u00a0: il montre où la neige est déjà partie, pas où elle partira. Le bulletin du jour et le terrain décident.';
const COVERS = 'la Suisse depuis l’hiver 1970-1971, le Tyrol et la Carinthie depuis octobre 2026';

const plural = (n: number, one: string, many: string): string => `${n} ${n > 1 ? many : one}`;
const words = (list: readonly string[]): string =>
  list.length > 1 ? `${list.slice(0, -1).join(', ')} et ${list.at(-1)}` : (list[0] ?? '');

/** What the avalanches of an area have in common: how many and what became of the people, their years, how many
 *  started facing each way (`rose`, N first), the aspects most of them faced, and the 400 m band most started in. */
export interface Summary {
  count: number;
  dead: number;
  caught: number;
  none: number;
  years: [number, number] | null;
  rose: number[];
  aspects: string[];
  band: { lo: number; hi: number; n: number } | null;
}

/** The 400 m of altitude, from a round hundred, where most of the starts lie; null with fewer than three known. */
export function band(elevations: readonly number[], width = 400): Summary['band'] {
  if (elevations.length < 3) return null;
  const hundreds = new Map<number, number>();
  for (const e of elevations)
    hundreds.set(Math.floor(e / 100) * 100, (hundreds.get(Math.floor(e / 100) * 100) ?? 0) + 1);
  let best: Summary['band'] = null;
  // The best band can always start at a hundred that holds a start: try those, the lowest first.
  for (const lo of [...hundreds.keys()].sort((a, b) => a - b)) {
    let n = 0;
    for (const [h, k] of hundreds) if (h >= lo && h < lo + width) n += k;
    if (!best || n > best.n) best = { lo, hi: lo + width, n };
  }
  return best;
}

/** The aspects that together hold half of the starts whose aspect is known, the most first, three at most. */
export function dominant(rose: readonly number[]): string[] {
  const known = rose.reduce((a, b) => a + b, 0);
  const order = ASPECTS.map((a, i) => ({ a, n: rose[i] ?? 0 }))
    .filter((x) => x.n > 0)
    .sort((x, y) => y.n - x.n);
  const out: string[] = [];
  let held = 0;
  for (const { a, n } of order) {
    if (held * 2 >= known || out.length === 3) break;
    out.push(a);
    held += n;
  }
  return out;
}

export function summary(list: readonly Recorded[]): Summary {
  const rose = ASPECTS.map((a) => list.filter((x) => x.aspect === a).length);
  const years = list.map((x) => Number(x.day.slice(0, 4))).filter(Number.isFinite);
  return {
    count: list.length,
    dead: list.filter((x) => outcome(x) === 'dead').length,
    caught: list.filter((x) => outcome(x) === 'caught').length,
    none: list.filter((x) => outcome(x) === 'none').length,
    years: years.length ? [Math.min(...years), Math.max(...years)] : null,
    rose,
    aspects: dominant(rose),
    band: band(list.flatMap((x) => (x.elevation === null ? [] : [x.elevation]))),
  };
}

/** Metres from the point (lng, lat) to the nearest point of a line's parts, on a plane around the point. */
function metresTo(lng: number, lat: number, parts: readonly (readonly Coord[])[]): number {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180);
  const ky = 110574;
  let best = Infinity;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      const a = part[i]!;
      const b = part[i + 1] ?? a;
      const [ax, ay, bx, by] = [(a[0] - lng) * kx, (a[1] - lat) * ky, (b[0] - lng) * kx, (b[1] - lat) * ky];
      const [dx, dy] = [bx - ax, by - ay];
      const t = dx || dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return best;
}

/** The avalanches that started within `metres` of a line. */
export function nearLine<T extends { lng: number; lat: number }>(
  list: readonly T[],
  parts: readonly (readonly Coord[])[],
  metres: number,
): T[] {
  return list.filter((x) => metresTo(x.lng, x.lat, parts) <= metres);
}

/** What a route's page says of the avalanches near its line: how many, the years, and what became of the people. */
export function nearText(list: readonly Recorded[], metres: number): string {
  const years = [...new Set(list.map((x) => x.day.slice(0, 4)))].sort();
  const when = years.length > 6 ? `entre ${years[0]} et ${years.at(-1)}` : `en ${words(years)}`;
  const s = summary(list);
  // What became of the people, said of one avalanche, of all of them, or counted kind by kind.
  const kinds = (
    [
      ['dead', 'mortelle', 'mortelles'],
      ['caught', 'des personnes prises', 'avec des personnes prises'],
      ['none', 'personne de pris connu', 'sans personne prise connue'],
    ] as const
  ).filter(([k]) => s[k] > 0);
  const [only] = kinds;
  const people =
    list.length === 1 && only
      ? ` (${only[1]})`
      : kinds.length === 1 && only
        ? `, toutes ${only[2]}`
        : `\u00a0: ${words(kinds.map(([k, , many]) => `${s[k]} ${s[k] > 1 || k !== 'dead' ? many : 'mortelle'}`))}`;
  return `${list.length > 1 ? `${list.length} avalanches recensées` : 'Une avalanche recensée'} à moins de ${metres}\u00a0m de cette ligne, ${when}${people}.`;
}

/** The starts of an area by aspect, as a rose of eight wedges, N up. */
function roseSvg(rose: readonly number[]): string {
  const most = Math.max(1, ...rose);
  const wedges = rose
    .map((n, i) => {
      if (!n) return '';
      const r = 4 + 24 * Math.sqrt(n / most);
      const at = (deg: number): string => {
        const a = ((deg - 90) * Math.PI) / 180;
        return `${(32 + r * Math.cos(a)).toFixed(1)} ${(32 + r * Math.sin(a)).toFixed(1)}`;
      };
      return `<path d="M32 32L${at(i * 45 - 21)}A${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${at(i * 45 + 21)}Z"><title>${aspectLabel(ASPECTS[i] ?? '')} : ${n}</title></path>`;
    })
    .join('');
  return `<svg class="past-rose" viewBox="0 0 64 64" role="img" aria-label="Départs par orientation"><circle cx="32" cy="32" r="28"/>${wedges}<text x="32" y="9">N</text></svg>`;
}

function summaryHtml(s: Summary): string {
  if (!s.count) return `<p class="av-note">Aucune avalanche recensée dans la vue. Les données couvrent ${COVERS}.</p>`;
  const legend = (['dead', 'caught', 'none'] as const)
    .filter((o) => s[o])
    .map((o) => {
      const [one, many] = OUTCOMES[o].legend;
      return `<span><i style="background:${OUTCOMES[o].color}"></i>${plural(s[o], one, many)}</span>`;
    })
    .join('');
  const where = [
    s.aspects.length ? `en ${s.aspects.map(aspectLabel).join(', ')}` : '',
    s.band ? `entre ${fmtM(s.band.lo)} et ${fmtM(s.band.hi)} (${s.band.n} sur ${s.count})` : '',
  ].filter(Boolean);
  const years = s.years && (s.years[0] === s.years[1] ? `en ${s.years[0]}` : `de ${s.years[0]} à ${s.years[1]}`);
  return `<div class="past-sum">${roseSvg(s.rose)}<div>
      <p><b>${plural(s.count, 'avalanche recensée', 'avalanches recensées')}</b> dans la vue${years ? `, ${years}` : ''}</p>
      <p class="past-legend">${legend}</p>
      ${where.length ? `<p>Surtout parties ${escapeHtml(where.join(', '))}.</p>` : ''}
    </div></div>`;
}

function people(a: Recorded): string {
  if (a.caught === null) return 'On ne sait pas si quelqu’un a été pris.';
  if (!a.caught) return 'Personne n’a été pris.';
  const caught = plural(a.caught, 'personne prise', 'personnes prises');
  return a.dead ? `${caught}, dont ${plural(a.dead, 'tuée', 'tuées')}.` : `${caught}, aucune tuée.`;
}

function tipHtml(a: Recorded): string {
  const o = OUTCOMES[outcome(a)];
  const by = BY[a.source] ?? { name: a.source, link: a.url };
  const facts = [
    a.place,
    a.elevation === null ? '' : `départ à ${fmtM(a.elevation)}`,
    a.aspect ? `face ${aspectLabel(a.aspect)}` : '',
  ]
    .filter(Boolean)
    .map((f) => `<span>${escapeHtml(f)}</span>`)
    .join('');
  return `<i class="tip-bar" style="background:${o.color}"></i>
    <small class="tip-kind">${o.kind}</small>
    <b>${escapeHtml(fmtDate(a.day, { year: 'always' }))}</b>
    <span class="facts">${facts}</span>
    <span>${people(a)}</span>
    ${(a.within ?? 0) >= 100 ? `<small class="tip-hint">Point de départ à ${escapeHtml(fmtM(a.within ?? 0))} près.</small>` : ''}
    <small class="tip-hint">Recensée par <a href="${escapeHtml(by.link)}" target="_blank" rel="noopener">${escapeHtml(by.name)}</a>, ${LICENCE}. Pas une prévision.</small>`;
}

const SOURCE = 'past-avalanches';
const LAYER = 'past-avalanches';
// Further out a country's worth of dots would hide the regions' danger tint.
const MIN_ZOOM = 8;
// Half the side of the box asked for and summed up, in km: the API takes 300 km across at most.
const CAP_KM = 140;

const flatBox = (map: MapLibreMap, factor: number): [number, number, number, number] => {
  const { lng, lat } = map.getCenter();
  const { clientWidth, clientHeight } = map.getCanvas();
  return flatViewBox(lng, lat, map.getZoom(), clientWidth, clientHeight, factor, CAP_KM);
};

export interface PastAvalanches {
  /** The avalanche tool was turned on or off: the past avalanches are drawn while both it and their switch are on. */
  follow(toolOn: boolean): void;
}

export function createPastAvalanches(map: MapLibreMap): PastAvalanches {
  const box = $<HTMLInputElement>('#past-av');
  const body = $('#past-av-body');
  let tool = false;
  let shown: Found[] = [];
  let abort: AbortController | null = null;
  let tip: Popup | null = null;
  const on = (): boolean => tool && box.checked;

  function draw(data: Collection): void {
    if (!map.getSource(SOURCE)) {
      map.addSource(SOURCE, { type: 'geojson', data, attribution: CREDIT });
      map.addLayer({
        id: LAYER,
        type: 'circle',
        source: SOURCE,
        // The deadly on top of the others.
        layout: { 'circle-sort-key': ['match', ['get', 'outcome'], 'dead', 2, 'caught', 1, 0] },
        paint: {
          'circle-color': [
            'match',
            ['get', 'outcome'],
            'dead',
            OUTCOMES.dead.color,
            'caught',
            OUTCOMES.caught.color,
            OUTCOMES.none.color,
          ],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 2.5, 12, 4.5, 15, 7],
          'circle-stroke-color': '#fff',
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 1, 12, 1.5],
        },
      });
      map.on('mouseenter', LAYER, () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', LAYER, () => (map.getCanvas().style.cursor = ''));
    } else map.getSource<GeoJSONSource>(SOURCE)?.setData(data);
    map.setLayoutProperty(LAYER, 'visibility', on() && !filming() ? 'visible' : 'none');
  }

  function render(loading = false): void {
    body.hidden = !box.checked;
    if (!box.checked) return;
    const credit = `<p class="av-note">${NOT_A_FORECAST}</p>
      <p class="av-note">Suisse depuis 1970\u00a0: <a href="https://www.slf.ch" target="_blank" rel="noopener" title="WSL Institut pour l’étude de la neige et des avalanches SLF">SLF</a>. Tyrol et Carinthie depuis octobre 2026\u00a0: leurs services, via <a href="https://avalanche.report/incidents" target="_blank" rel="noopener">avalanche.report</a>. ${LICENCE}, extraits.</p>`;
    if (map.getZoom() < MIN_ZOOM)
      return void (body.innerHTML = `<p class="av-note">Zoome sur un massif pour voir les avalanches recensées.</p>${credit}`);
    if (loading && !shown.length)
      return void (body.innerHTML = `<p class="av-note">Chargement des avalanches passées…</p>${credit}`);
    const [w, s, e, n] = flatBox(map, 1);
    const inView = shown
      .filter((f) => {
        const [x, y] = f.geometry.coordinates;
        return x >= w && x <= e && y >= s && y <= n;
      })
      .map((f) => f.properties);
    body.innerHTML = summaryHtml(summary(inView)) + credit;
  }

  async function refresh(): Promise<void> {
    abort?.abort();
    if (!on() || map.getZoom() < MIN_ZOOM) {
      shown = [];
      if (map.getSource(SOURCE)) draw({ type: 'FeatureCollection', features: [] });
      return render();
    }
    abort = new AbortController();
    render(true);
    try {
      const bbox = flatBox(map, 1.3)
        .map((v) => v.toFixed(5))
        .join(',');
      const data = await api<Collection>('/api/avalanches', { bbox }, abort.signal);
      for (const f of data.features) f.properties.outcome = outcome(f.properties);
      shown = data.features;
      draw(data);
      render();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      body.innerHTML =
        '<p class="av-note">Les avalanches passées n’ont pas répondu\u00a0: éteins et rallume le bouton pour redemander.</p>';
    }
  }

  // Before the summits' and the itineraries' own click (app.ts creates this first): a dot on them opens the dot.
  map.on('click', (e) => {
    if (!on() || e.defaultPrevented || !map.getLayer(LAYER)) return;
    const f = map.queryRenderedFeatures(tapBox(e.point, 8), { layers: [LAYER] })[0];
    if (!f) return;
    e.preventDefault();
    // The map hands back the properties as they were set: plain values, null left out.
    const p = { caught: null, dead: null, within: null, elevation: null, aspect: null, place: null, ...f.properties };
    const [lng = 0, lat = 0] = f.geometry.type === 'Point' ? f.geometry.coordinates : [];
    tip ??= new maplibregl.Popup({ closeButton: false, className: 'map-tip past-tip', offset: 10, maxWidth: '280px' });
    tip
      .setLngLat([lng, lat])
      .setHTML(tipHtml(p as Recorded))
      .addTo(map);
  });
  map.on('moveend', () => {
    if (on()) void refresh();
  });
  box.addEventListener('change', () => {
    if (!on()) tip?.remove();
    void refresh();
  });

  return {
    follow(toolOn) {
      if (toolOn === tool) return;
      tool = toolOn;
      if (!tool) tip?.remove();
      void refresh();
    },
  };
}

const NEAR_M = 150;
const SNOWY = new Set<Family>(['snow', 'alpine', 'ice']);
const sections = new WeakMap<HTMLElement, number>();

/** Fills the section of a route's page on the avalanches recorded near its line, or leaves it hidden when there
 *  are none, or when the route is not one where snow is the ground. */
export function showPastNear(el: HTMLElement | null, parts: readonly (readonly Coord[])[], fam: Family): void {
  if (!el) return;
  const seq = (sections.get(el) ?? 0) + 1;
  sections.set(el, seq);
  el.hidden = true;
  const points = parts.flat();
  if (!SNOWY.has(fam) || points.length < 2) return;
  // The line's box, and a margin of about 200 m around it.
  const lngs = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  const bbox = [
    Math.min(...lngs) - 0.003,
    Math.min(...lats) - 0.002,
    Math.max(...lngs) + 0.003,
    Math.max(...lats) + 0.002,
  ];
  api<Collection>('/api/avalanches', { bbox: bbox.map((v) => v.toFixed(5)).join(',') }).then(
    (data) => {
      const at = data.features.map((f) => ({
        ...f.properties,
        lng: f.geometry.coordinates[0],
        lat: f.geometry.coordinates[1],
      }));
      const near = nearLine(at, parts, NEAR_M);
      if (sections.get(el) !== seq || !el.isConnected || !near.length) return;
      el.innerHTML = `<h3>Avalanches passées près de la ligne</h3>
        <p>${escapeHtml(nearText(near, NEAR_M))}</p>
        <p class="footnote">${NOT_A_FORECAST} Recensées par le <a href="https://www.slf.ch" target="_blank" rel="noopener">SLF</a> en Suisse depuis 1970-1971, par les services du Tyrol et de Carinthie (<a href="https://avalanche.report/incidents" target="_blank" rel="noopener">avalanche.report</a>) depuis octobre 2026, ${LICENCE}.</p>`;
      el.hidden = false;
    },
    () => undefined,
  );
}
