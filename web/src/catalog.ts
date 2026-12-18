// The itinerary catalogue (Camptocamp, Skitour) from the Versant API: map layers, Explore lists, search and
// the detail view.
import {
  $,
  $$,
  closest,
  escapeHtml,
  toast,
  fmtM,
  fmtKm,
  relDays,
  fmtDate,
  activityColor,
  activityLabel,
  CONDITIONS,
  ICON,
  renderText,
  featureId,
  siteName,
  sourceBadge,
  parkingRow,
  fitPadding,
  heroIndex,
  heroPhotos,
  onPhone,
  setUrlParams,
  share,
  focusHeading,
  redraw,
  asOptions,
  readStored,
  writeStored,
  tapBox,
} from './ui.ts';
import type { HeroImage } from './ui.ts';
import { saveButton } from './saved.ts';
import { doneButton, fitRow } from './me.ts';
import { press } from './controls.ts';
import type { ProjectLine } from './project.ts';
import { DIFFICULTY, difficulty, facts, gradeNames, legend, paintPitches } from './difficulty.ts';
import {
  aspectLabel,
  disciplineOf,
  driveLinks,
  facing,
  formatDuration,
  frameRelief,
  lineLength,
  resample,
  steepStretches,
  viewBearing,
} from './geo.ts';
import type { Stretch } from './geo.ts';
import { usualMonths } from './season.ts';
import { terrainAt } from './terrain.ts';
import { lineKind, trackParts } from './track.ts';
import type { LineKind } from './track.ts';
import { waysUp } from './wish.ts';
import { searchPlace } from './sites/nominatim.ts';
import { driveBetween } from './sites/osrm.ts';
import { api } from './sites/versant.ts';
import { flyAlong } from './flyover.ts';
import { skiTheLine } from './ski.ts';
import { family, showBrief, terrainOf } from './safety.ts';
import { showTrust } from './trust.ts';
import { showWildlife } from './wildlife.ts';
import { showPastNear } from './past-avalanches.ts';
import { EMPTY, drawImages, geojsonSource, pictogram, viewBbox } from './map.ts';
import { CRAG_ICON, MONTH_NAMES, foldCrags, withoutCragRoutes } from './crags.ts';
import type {
  DataDrivenPropertyValueSpecification,
  ExpressionSpecification,
  LngLatLike,
  Map as MapLibreMap,
  MapGeoJSONFeature,
  MapLayerMouseEvent,
  MapMouseEvent,
  Point,
  Popup,
} from 'maplibre-gl';
import type { LngLat } from './geo.ts';
import { nowAround, nowStrip } from './webcams.ts';
import type { Now } from './webcams.ts';
import type { Profile, ProfileStats } from './profile.ts';
import type { Planner, PlanPoint } from './planner.ts';
import type { ProposedFor } from './propose.ts';
import type { Places } from './places.ts';
import type {
  DocCard,
  DocDetail,
  MapCragCollection,
  MapCragProperties,
  MapDocCollection,
  MapDocProperties,
  Navigate,
} from './types.ts';
import { followInApp, shareable } from './sites/phone.ts';

const NO_PAD = { top: 0, bottom: 0, left: 0, right: 0 };
// index.html's title, which a shared itinerary's link replaces with the itinerary's.
const PAGE_TITLE = 'Rimaye · toutes les montagnes en un seul endroit';
const FOLDS = 'versant.page-folds';

const LINE_KIND: Record<LineKind, string> = {
  track: 'Trace GPS enregistrée',
  topo: 'Tracé du topo',
  sketch: 'Tracé sommaire, suis la description',
};

// On snow and in couloirs the slope of the ground is the grade; on a trail it says little about the way itself.
const STEEP_GROUND = new Set(['skitouring', 'snowshoeing', 'snow_ice_mixed', 'mountain_climbing', 'ice_climbing']);

/** What names a document, enough to open it: a link or a card's button carries no more. `kind` is as written
 *  there ('route' or 'outing'; the server refuses anything else). */
export interface DocLink {
  source: string;
  kind: string;
  id: number;
  title?: string;
}

/** What a card shows of a document: its reference, and whatever else is known of it. */
export interface CardDoc extends DocLink {
  activities?: (string | undefined)[] | null;
  areas?: string[] | null;
  elevation_max?: number | null;
  height_diff_up?: number | null;
  grade?: string | null;
  orientations?: string[] | null;
  date?: string | null;
  condition?: string | null;
  author?: string | null;
  has_line?: boolean | null;
  summary?: string | null;
  /** A thumbnail URL, once Camptocamp's full document was read. */
  photo?: string | null;
  /** How many photos it has, when the list it comes from says. */
  photos?: number | null;
  quality?: string | null;
}

/** The document open in the detail view: what its link or card said of it, then all of /api/doc. */
interface OpenDoc extends DocLink, Partial<Omit<DocDetail, keyof DocLink>> {}

/** A document as the detail view draws it: the credit line always has a licence and a link to write. */
interface ShownDoc extends OpenDoc {
  license: string;
  url: string;
}

/** A catalogue line or dot under the pointer: its properties are what /api/map said of the document. */
interface DocFeature extends MapGeoJSONFeature {
  properties: MapDocProperties;
}
/** A crag of the mountain index on the map (/api/crags): it opens the crag's page. */
interface CragFeature extends MapGeoJSONFeature {
  properties: MapCragProperties;
}
const isCrag = (f: DocFeature | CragFeature): f is CragFeature => f.properties.kind === 'crag';

/** A dot of the zoomed-out overview standing for several documents, as MapLibre clusters them. */
interface ClusterFeature extends MapGeoJSONFeature {
  geometry: { type: 'Point'; coordinates: LngLat };
  properties: { cluster_id: number };
}

/** What the lists and the map ask the API for: the activities ticked in Lines, and the Explore filters. */
export interface CatalogFilters {
  /** Activities, as Camptocamp names them, separated by commas. */
  act: string;
  routes: boolean;
  outings: boolean;
  /** Climbing alone: also draw the outings that left a GPS track, asked apart from the routes. */
  tracks?: boolean;
  /** Outings on the map: from this ISO day on ('' for all). */
  since: string;
  /** Outings in the Explore list: from this ISO day on, which is `recentDays` days ago. */
  recentSince: string;
  recentDays: number;
  /** The itinerary filters, named as the API's own params; null is no limit. */
  doc: Record<string, string | number | boolean | null>;
  /** What the crags on the map are filtered by (`cragQuery`). */
  crag: Record<string, string | number | boolean | null>;
}

/** What the catalogue needs from the rest of the app. */
export interface CatalogOptions {
  profile: Profile;
  planner: Planner;
  /** The open itinerary is put in the project of the Saved tab. */
  toProject: (line: ProjectLine) => void;
  places: Places;
  filters: () => CatalogFilters;
  navigate: Navigate;
  /** What a click on the map does in place of opening the itinerary under it, as a tip ends ("Click to start
   *  here"); null when the click opens it. */
  taken: () => string | null;
  /** True when a photo dot is under this point of the screen. */
  photoAt: (pt: Point) => boolean;
  /** Shows these photos full screen, at the one given. */
  showPhotos: (list: readonly HeroImage[], index: number) => void;
  /** The first row of the search results when what is typed asks for an outing rather than a name, or ''. */
  wish: (q: string) => string;
  /** The search results' flying sites named like what is typed (fly.ts), or ''. */
  flyingSites: (q: string) => string;
  /** Someone wants to draw or send the line of a route that has none. */
  propose: (route: ProposedFor) => void;
}

/** The itinerary catalogue, as the app drives it. */
export interface Catalog {
  refreshMap(): Promise<void>;
  refreshExplore(): Promise<void>;
  search(q: string): Promise<void>;
  open(d: DocLink, options?: { fly?: boolean }): Promise<void>;
  close(): void;
  stopFlight(): void;
  /** Keeps these itineraries bright on the map while the others step back; null brings every line back. */
  spotlight(docs: readonly DocLink[] | null): void;
  /** The itinerary marker under this point of the screen: where it stands and its name. A line is no place. */
  markAt(pt: Point): PlanPoint | null;
}

const ref = (d: DocLink): string => `${d.source}/${d.kind}/${d.id}`;
const link = ({ source, kind, id, title }: MapDocProperties): DocLink => ({ source, kind, id, title });
const cragTip = (p: MapCragProperties, hint: string): string =>
  `<i class="tip-bar" style="background:${activityColor(p.activity)}"></i>
  <small class="tip-kind" style="color:${activityColor(p.activity)}">${p.n ? `Site d’escalade · ${p.n} voies` : 'Site d’escalade'}${sourceBadge(p.source, true)}</small>
  <b>${escapeHtml(p.title)}</b>
  ${p.grades ? `<span class="facts"><span>${escapeHtml(p.grades)}</span></span>` : ''}
  <small class="tip-hint">${escapeHtml(hint)}</small>`;

// A map feature's properties, in the shape the cards take.
const fromMap = (p: MapDocProperties): CardDoc => ({
  ...p,
  activities: [p.activity ?? undefined],
  height_diff_up: p.up,
  elevation_max: p.top,
  orientations: p.asp ? p.asp.split(' ') : [],
  has_line: p.line,
});

/** Why a document draws no line on the map: a fact about what its source holds, not a fault. */
export const noLineText = (d: { source: string; kind: string }): string => {
  const site = siteName(d.source);
  return d.kind === 'outing'
    ? `Pas de GPX pour celle-ci\u00a0: son auteur n’a pas ajouté de trace GPS sur ${site}.`
    : `Pas de GPX pour celui-ci\u00a0: personne n’a encore tracé sa ligne sur ${site}.`;
};

// Camptocamp marks how complete a page is; from "medium" on, an outing's author wrote what they did.
const WRITTEN = ['medium', 'fine', 'great'];
// Camptocamp's marks for the snow as people read them: how good it is, then how much there is.
const SNOW: Record<string, [quality: string, cover: string] | undefined> = {
  excellent: ['excellente', 'excellent'],
  good: ['bonne', 'bon'],
  average: ['moyenne', 'moyen'],
  poor: ['médiocre', 'médiocre'],
  awful: ['exécrable', 'exécrable'],
};
const SIGNS: Record<string, string | undefined> = {
  danger_sign: 'signes de danger',
  recent_avalanche: 'avalanche récente',
  natural_avalanche: 'avalanche naturelle',
  accidental_avalanche: 'avalanche accidentelle',
};

// What a card's document holds, as quiet icons: its photos when the count is known (a thumbnail says it
// otherwise), its line, a written report, the conditions its author rated. Only a missing line is said.
function holds(d: CardDoc): string {
  const n = d.photos ?? 0;
  const cond = CONDITIONS[d.condition ?? ''];
  const written =
    d.kind === 'outing' && (d.source === 'c2c' ? WRITTEN.includes(d.quality ?? '') : !!plainSummary(d.summary));
  const has = (icon: string, said: string, shown = ''): string =>
    `<span class="has" title="${said}">${icon}<span class="sr-only">${said}</span>${shown && `<span aria-hidden="true">${shown}</span>`}</span>`;
  return [
    n > 0 && has(ICON.photo, n === 1 ? 'Une photo' : `${n} photos`, String(n)),
    d.has_line && has(ICON.route, d.kind === 'outing' ? 'Avec une trace GPX' : 'Avec une ligne GPX'),
    written && has(ICON.report, 'Son auteur a écrit un compte rendu'),
    cond &&
      has(
        `<i class="dot" style="background:${cond.color}"></i>`,
        `Conditions ${cond.label.toLowerCase()}, d’après l’auteur de cette sortie`,
        cond.label,
      ),
    d.has_line === false && '<span class="no-gpx">Pas de ligne GPX</span>',
  ]
    .filter(Boolean)
    .join('');
}

export function card(d: CardDoc): string {
  const color = activityColor(d.activities?.[0]);
  const sub =
    d.kind === 'outing'
      ? [relDays(d.date), d.author && `par ${escapeHtml(d.author)}`].filter(Boolean).join(' · ')
      : [escapeHtml(activityLabel(d.activities?.[0] ?? '')), escapeHtml(d.areas?.[0] ?? '')]
          .filter(Boolean)
          .join(' · ');
  return `<button type="button" class="card" data-doc="${escapeHtml(ref(d))}"${d.has_line === false ? ' data-line="none"' : ''}>
    <span class="card-bar" style="background:${color}"></span>
    <span class="card-body">
      <b>${d.title ? escapeHtml(d.title) : sub}</b>
      ${d.title ? `<small>${sub}</small>` : ''}
      <span class="facts">${facts(d)}${holds(d)}</span>
    </span>
    ${d.photo ? cardPhoto(d.photo) : ''}
    ${sourceBadge(d.source)}
  </button>`;
}
const cardPhoto = (src: string): string => `<img class="card-photo" src="${escapeHtml(src)}" alt="" loading="lazy">`;

// Summaries are plain text from Camptocamp, but Skitour's join paragraphs with <br>.
const plainSummary = (s: string | null | undefined): string =>
  (s ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function createCatalog(
  map: MapLibreMap,
  {
    profile,
    planner,
    toProject,
    places,
    filters,
    navigate,
    taken,
    photoAt,
    showPhotos,
    wish,
    flyingSites,
    propose,
  }: CatalogOptions,
): Catalog {
  let mapAbort: AbortController | null = null;
  let tip: Popup | null = null;
  let hoverId: string | number | null = null;
  let selected: OpenDoc | null = null; // the doc open in the detail view
  let gallery: readonly HeroImage[] = []; // its photos
  let now: Now = { cams: [], photos: [] }; // its "En ce moment" strip
  let stopFlight: (() => void) | null = null;
  let flightEndedAt = 0;
  let framing = 0; // the latest frameLine: one still waiting for the terrain must not move the camera after it
  let picker: Popup | null = null; // the list shown when a click lands on several itineraries
  let crags = new Map<number, MapDocProperties[]>(); // the routes of each crag marker on the map (crags.ts)

  // ---- Map data ----
  async function refreshMap(): Promise<void> {
    mapAbort?.abort();
    const f = filters();
    showLegend(f.act);
    const z = map.getZoom();
    const kinds = [f.routes && 'route', f.outings && 'outing'].filter(Boolean);
    if (z < 7.5 || !kinds.length) {
      geojsonSource(map, 'catalog').setData(EMPTY);
      geojsonSource(map, 'catalog-overview').setData(EMPTY);
      return;
    }
    const abort = (mapAbort = new AbortController());
    const overview = z < 10;
    try {
      const ask = (kind: string, doc: CatalogFilters['doc']): Promise<MapDocCollection> =>
        api<MapDocCollection>(
          '/api/map',
          {
            bbox: overview ? viewBbox(map, 1.3, 150) : viewBbox(map),
            z: z.toFixed(1),
            act: f.act,
            kind,
            since: f.since,
            ...doc,
          },
          abort.signal,
        );
      // Climbing: the server keeps drawn lines first under its cap, and most crag routes have none, so in a busy
      // massif they were the ones left out. Asked apart, each gets the whole cap.
      const apart = f.tracks && !overview && f.doc.line == null;
      const climbing = !overview && f.routes && f.act.split(',').includes('rock_climbing');
      const [data, tracks, dots, spots] = await Promise.all([
        ask(kinds.join(','), apart ? { ...f.doc, line: true } : f.doc),
        f.tracks && !overview ? ask('outing', { ...f.doc, line: true }) : null,
        apart ? ask(kinds.join(','), { ...f.doc, line: false }) : null,
        climbing ? api<MapCragCollection>('/api/crags', { bbox: viewBbox(map), ...f.crag }, abort.signal) : null,
      ]);
      for (const more of [tracks, dots]) if (more) data.features.push(...more.features);
      // The colour of a line is its difficulty (map.ts difficultyColor).
      for (const { properties: p } of [...data.features, ...(spots?.features ?? [])])
        p.diff = difficulty(p.activity ?? undefined, p.grade);
      if (spots) data.features = withoutCragRoutes(data.features, spots.features);
      data.features = data.features.filter((f) => inStep(f.properties.diff));
      if (!overview) ({ features: data.features, routes: crags } = foldCrags(data.features));
      geojsonSource(map, overview ? 'catalog-overview' : 'catalog').setData({
        type: 'FeatureCollection',
        features: [...data.features, ...(spots?.features ?? []).filter((f) => inStep(f.properties.diff))],
      });
      geojsonSource(map, overview ? 'catalog' : 'catalog-overview').setData(EMPTY);
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) console.warn('catalogue', err);
    }
  }

  let mapTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleMap = (): void => {
    clearTimeout(mapTimer);
    mapTimer = setTimeout(refreshMap, 250);
  };
  map.on('moveend', scheduleMap);
  // What the line colours mean, for the activities shown: a card on the map (#lines-card), and above the lists on
  // phones, where the map is too small for it.
  $('#explore-hint').insertAdjacentHTML(
    'beforebegin',
    '<details class="lines-fold"><summary>Ce que disent les couleurs des lignes</summary><div class="lines-legend"></div></details>',
  );
  // Below it, what the round marks are: a white circle is a group seen from afar, a badge is a climbing spot.
  const crag = `<svg viewBox="0 0 24 24" aria-hidden="true">${CRAG_ICON.rock.map((d) => `<path d="${d}"/>`).join('')}</svg>`;
  const marks = (acts: string): string =>
    `<div class="legend marks"><span><i class="mark-cluster">12</i>Plusieurs itinéraires proches\u00a0: zoome pour les voir</span>${
      /climbing|snow_ice/.test(acts)
        ? `<span><i class="mark-crag">${crag}</i>Un site d’escalade\u00a0: ouvre-le pour ses voies. Sa couleur est leur cotation médiane</span>`
        : ''
    }</div>`;
  // Drawn again only when the activities change: a map move must not close the grades someone opened.
  let legendFor: string | null = null;
  const showLegend = (acts: string): void => {
    if (acts === legendFor) return;
    legendFor = acts;
    for (const el of $$('.lines-legend')) el.innerHTML = legend(acts.split(','), onlySteps, marks(acts));
  };
  // The steps the legend keeps, on the map and in Explore's lists; none is all of them, every chip lit (`press`).
  // Not kept from one visit to the next: lines missing with nothing in sight to say why would look broken.
  // shortcut: sorted out here from what the server sent under its caps (1 500 lines on the map, 100 cards in a
  // list), so a crowded view can hold more of a step than it shows; a `diff` param on /api/map and /api/search
  // when that is felt.
  let onlySteps = new Set<number>();
  const inStep = (diff: number | undefined): boolean => !onlySteps.size || onlySteps.has(diff ?? 0);
  document.addEventListener('click', (e) => {
    const step = closest(e, '.lines-legend [data-diff]')?.dataset.diff;
    if (step === undefined) return;
    onlySteps = press(onlySteps, +step, DIFFICULTY.length);
    for (const b of $$('.lines-legend [data-diff]'))
      b.setAttribute('aria-pressed', String(inStep(Number(b.dataset.diff))));
    void refreshMap();
    void refreshExplore();
  });

  // ---- Hover and click on the map ----
  const setHover = (id: string | number | null): void => {
    if (id === hoverId) return;
    if (hoverId !== null) map.setFeatureState({ source: 'catalog', id: hoverId }, { hover: false });
    hoverId = id;
    if (id !== null) map.setFeatureState({ source: 'catalog', id }, { hover: true });
  };
  // A box around the pointer also makes thin lines easy to catch. Lines win over dots, routes over outings.
  // From afar, a dot standing alone is one itinerary too.
  const HIT = ['catalog-routes', 'catalog-outings', 'catalog-points', 'catalog-crags', 'overview-points'];
  const featuresAt = (pt: Point): (DocFeature | CragFeature)[] => {
    const found = map.queryRenderedFeatures(tapBox(pt, 9), {
      layers: HIT.filter((id) => map.getLayer(id)),
    }) as (DocFeature | CragFeature)[];
    const seen = new Set<string>(); // a line crossing a tile edge comes back once per tile
    return found
      .sort((a, b) => HIT.indexOf(a.layer.id) - HIT.indexOf(b.layer.id))
      .filter((f) => !seen.has(ref(f.properties)) && seen.add(ref(f.properties)));
  };

  // With an itinerary open the others step back, so the open one reads at a glance. Hovering still lights them.
  const DIM: Record<string, [prop: 'line-opacity' | 'circle-opacity' | 'icon-opacity', faint: number]> = {
    'catalog-casing': ['line-opacity', 0.1],
    'catalog-routes': ['line-opacity', 0.3],
    'catalog-outings': ['line-opacity', 0.3],
    'catalog-points': ['circle-opacity', 0.35],
    'catalog-crags': ['circle-opacity', 0.35],
    'catalog-crag-icons': ['icon-opacity', 0.35],
  };
  const lit: Record<string, DataDrivenPropertyValueSpecification<number> | undefined> = {};
  const hovered: ExpressionSpecification = ['boolean', ['feature-state', 'hover'], false];
  // A place's page keeps the ways up it bright, unless one of them is open.
  let spotlit: number[] = [];
  function dimOthers(on: boolean): void {
    const keep: ExpressionSpecification =
      selected || !spotlit.length ? hovered : ['any', hovered, ['boolean', ['feature-state', 'spot'], false]];
    // The open itinerary's line on the map, and the one it borrowed, are its track as stored: the tidied one
    // is drawn in their place.
    const from = selected?.line_from;
    const mine = selected?.line
      ? [selected, ...(from ? [{ source: selected.source, kind: from.kind, id: from.id }] : [])].map(featureId)
      : [];
    for (const [layer, [prop, faint]] of Object.entries(DIM)) {
      lit[layer] ??= map.getPaintProperty(layer, prop);
      const dim: ExpressionSpecification =
        mine.length && prop === 'line-opacity'
          ? ['case', ['in', ['id'], ['literal', mine]], 0, keep, 1, faint]
          : ['case', keep, 1, faint];
      // A value that follows the zoom must keep following it: the tiles already drawn hold a zoom binder, and
      // MapLibre throws on every frame ("interpolationFactor is not a function") if it gets a flat one.
      const byZoom = JSON.stringify(lit[layer] ?? null).includes('["zoom"]');
      const faded: ExpressionSpecification = byZoom ? ['interpolate', ['linear'], ['zoom'], 0, dim, 24, dim] : dim;
      map.setPaintProperty(layer, prop, on ? faded : lit[layer]);
    }
  }
  function spotlight(docs: readonly DocLink[] | null): void {
    for (const id of spotlit) map.setFeatureState({ source: 'catalog', id }, { spot: false });
    spotlit = (docs ?? []).map(featureId);
    for (const id of spotlit) map.setFeatureState({ source: 'catalog', id }, { spot: true });
    if (!selected) dimOthers(spotlit.length > 0);
  }

  // Several itineraries under one click: the person chooses, the app does not guess.
  function pick(
    lngLat: LngLatLike,
    hits: MapDocProperties[],
    heading = `${hits.length} itinéraires ici, choisis-en un`,
  ): void {
    const html = `<small class="tip-kind">${escapeHtml(heading)}</small>${hits.map((p) => card(fromMap(p))).join('')}`;
    // Phones: the bottom sheet would cover a popup on the map, so the choices take the sheet (Back leaves them).
    if (onPhone()) {
      if (selected) close();
      navigate('detail');
      $('#detail').innerHTML = `<div class="list">${html}</div>`;
      return;
    }
    picker = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: 'map-tip map-pick',
      offset: 10,
      maxWidth: '330px',
    })
      .setLngLat(lngLat)
      .setHTML(html)
      .addTo(map);
    if (selected)
      picker
        .getElement()
        .querySelector(`[data-doc="${CSS.escape(ref(selected))}"]`)
        ?.setAttribute('aria-current', 'true');
  }
  // A line under the pointer lights its card in the list, as a card lights its line. The list scrolls to it only
  // once the pointer rests: a sweep across the map must not drag the panel along.
  let litCard: HTMLElement | null = null;
  let litLate: ReturnType<typeof setTimeout> | undefined;
  function lightCard(doc: string | null): void {
    const el = doc
      ? document.querySelector<HTMLElement>(`.view:not([hidden]) .card[data-doc="${CSS.escape(doc)}"]`)
      : null;
    if (el === litCard) return;
    clearTimeout(litLate);
    litCard?.classList.remove('lit');
    litCard = el;
    el?.classList.add('lit');
    if (el) litLate = setTimeout(() => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 300);
  }
  const clearHover = (): void => {
    if (hoverId === null && !tip?.isOpen()) return;
    if (!taken()) map.getCanvas().style.cursor = ''; // a tab that takes the click keeps its own cursor
    setHover(null);
    lightCard(null);
    tip?.remove();
  };
  let hoverAt = 0;
  let hoverLate: ReturnType<typeof setTimeout> | undefined;
  // One look every 40 ms, the last move kept for the end of it: a pointer that stops in between would otherwise
  // leave the tip of the marker it left, or none on the one it rests on.
  map.on('mousemove', (e: MapMouseEvent) => {
    clearTimeout(hoverLate);
    const wait = hoverAt + 40 - performance.now();
    if (wait > 0) hoverLate = setTimeout(() => hover(e), wait);
    else hover(e);
  });
  function hover(e: MapMouseEvent): void {
    hoverAt = performance.now();
    if (picker?.isOpen()) return clearHover();
    const hits = featuresAt(e.point);
    const f = hits[0];
    if (!f) return clearHover();
    const takes = taken();
    if (!takes) map.getCanvas().style.cursor = 'pointer';
    setHover(f.id ?? null);
    const p = f.properties;
    if (p.kind === 'crag') {
      lightCard(null);
      return showTip(e.lngLat, cragTip(p, takes ?? 'Clique pour sa page\u00a0: cotations, voies, topos'));
    }
    const cond = CONDITIONS[p.condition ?? ''];
    const crag = (p.n ?? 0) > 1;
    lightCard(crag ? null : ref(p));
    const hint =
      takes ??
      (hits.length > 1
        ? `${hits.length} itinéraires ici · clique pour choisir`
        : crag
          ? 'Clique pour la liste de ses voies, la plus facile d’abord'
          : selected && ref(selected) === ref(p)
            ? 'Ouvert · clique sur la carte à côté pour désélectionner'
            : p.line
              ? 'Clique pour ouvrir · ligne, profil, survol'
              : 'Clique pour ouvrir');
    const kind = crag
      ? `${p.activity === 'rock_climbing' ? 'Site d’escalade' : 'Secteur de grimpe'} · ${p.n} voies`
      : p.kind === 'outing'
        ? ['Sortie', relDays(p.date), p.author && `par ${p.author}`].filter(Boolean).join(' · ')
        : ['Itinéraire', activityLabel(p.activity ?? '')].filter(Boolean).join(' · ');
    const photo = crag ? null : covers.get(ref(p));
    const html = `${photo ? `<img class="tip-photo" src="${escapeHtml(photo)}" alt="">` : ''}<i class="tip-bar" style="background:${activityColor(p.activity)}"></i>
      <small class="tip-kind" style="color:${activityColor(p.activity)}">${escapeHtml(kind)}${sourceBadge(p.source, true)}</small>
      <b>${escapeHtml(p.title)}</b>
      <span class="facts">${crag ? (p.grades ? `<span>${escapeHtml(p.grades)}</span>` : '') : facts(fromMap(p))}${cond ? `<span><i class="dot" style="background:${cond.color}"></i>Conditions\u00a0: ${cond.label.toLowerCase()}</span>` : ''}</span>
      ${crag || p.line ? '' : `<span class="tip-none">${noLineText(p)}</span>`}
      <small class="tip-hint">${escapeHtml(hint)}</small>`;
    showTip(e.lngLat, html);
  }
  let tipHtml = '';
  // The same tip under the pointer only follows it: addTo would take it off the map and put it back.
  function showTip(at: LngLatLike, html: string): void {
    tip ??= new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: 'map-tip',
      offset: 14,
      maxWidth: '300px',
    });
    tip.setLngLat(at);
    if (html !== tipHtml) tip.setHTML(html);
    tipHtml = html;
    if (!tip.isOpen()) tip.addTo(map);
  }
  map.on('mouseout', () => {
    clearTimeout(hoverLate);
    clearHover();
  });
  // The choice is for one spot: once the map moves the list can slide off screen or under the panel, and while it
  // is open no other line shows its card.
  map.on('movestart', () => picker?.remove());
  // The pictogram inside a crag marker (map.ts catalog-crag-icons): white strokes.
  drawImages((id) => {
    const paths = id === 'crag-rock' ? CRAG_ICON.rock : id === 'crag-alpine' ? CRAG_ICON.alpine : null;
    return paths && pictogram(paths);
  });
  map.on('click', (e: MapMouseEvent) => {
    if (taken() || e.defaultPrevented || photoAt(e.point)) return; // a photo dot under the pointer opens the photo
    if (performance.now() - flightEndedAt < 600) return; // this click only stopped the fly-over
    const found = featuresAt(e.point);
    const place = found.find(isCrag)?.properties;
    // A crag marker stands for its routes: the choice is among them.
    const hits = found
      .filter((f): f is DocFeature => !isCrag(f))
      .flatMap((f) => ((f.properties.n ?? 0) > 1 ? (crags.get(Number(f.id)) ?? []) : [f.properties]));
    const hadPicker = picker?.isOpen();
    picker?.remove();
    clearHover();
    // A crag of the mountain index opens its own page, which lists its routes.
    if (place) return void places.open({ source: place.source, id: place.id }, { fly: false });
    if (hits.length > 1) {
      const c = found.length === 1 ? found[0]?.properties : null;
      return pick(e.lngLat, hits, c ? `${c.title} · ${c.n} voies${c.grades ? ` · ${c.grades}` : ''}` : undefined);
    }
    // Even a line already on screen gets the camera brought round to it: the view it was clicked in rarely shows it.
    const [hit] = hits;
    if (hit) return open(link(hit));
    // A click on the bare map lets go of the open itinerary (or only closes the list of choices).
    if (
      document.body.dataset.view === 'detail' &&
      !hadPicker &&
      !map.queryRenderedFeatures(e.point, { layers: ['overview-points', 'overview-clusters'] }).length
    )
      $('#detail-back').click();
  });
  map.on('click', 'overview-clusters', (e: MapLayerMouseEvent) => {
    const [f] = e.features as ClusterFeature[];
    if (!f || taken() || e.defaultPrevented) return;
    geojsonSource(map, 'catalog-overview')
      .getClusterExpansionZoom(f.properties.cluster_id)
      .then(
        (zoom) => map.easeTo({ center: f.geometry.coordinates, zoom: Math.max(zoom, 10.5), duration: 900 }),
        () => {}, // the clusters were redrawn since the click: this one is gone
      );
  });
  for (const layer of ['overview-points', 'overview-clusters']) {
    map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''));
  }

  // ---- Photos on the cards ----
  // Camptocamp lists no images, so a card whose document was never read in full asks for its photo once it
  // scrolls into sight: only what someone looks at costs the server a call to Camptocamp. null: it has none.
  const covers = new Map<string, string | null>();
  const queued = new Set<string>();
  let coverTimer: ReturnType<typeof setTimeout> | undefined;
  const sighted = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting || !(e.target instanceof HTMLElement)) continue;
      sighted.unobserve(e.target);
      if (e.target.dataset.doc) queued.add(e.target.dataset.doc);
    }
    clearTimeout(coverTimer);
    coverTimer = setTimeout(() => void askCovers(), 120);
  });
  function watchCovers(): void {
    sighted.disconnect();
    for (const el of document.querySelectorAll<HTMLElement>('.view[data-view="explore"] .card[data-doc^="c2c/"]'))
      if (!el.querySelector('.card-photo') && !covers.has(el.dataset.doc ?? '')) sighted.observe(el);
  }
  async function askCovers(): Promise<void> {
    const byKind = new Map<string, string[]>();
    for (const r of queued) {
      const kind = r.split('/')[1] ?? '';
      byKind.set(kind, [...(byKind.get(kind) ?? []), r]);
    }
    queued.clear();
    for (const [kind, refs] of byKind)
      for (let i = 0; i < refs.length; i += 25) {
        const batch = refs.slice(i, i + 25);
        const found = await api<Record<string, string | null>>('/api/covers', {
          kind,
          ids: batch.map((r) => r.split('/')[2]).join(','),
        }).catch(() => ({}) as Record<string, string | null>);
        for (const r of batch) {
          const id = r.split('/')[2] ?? '';
          if (!Object.hasOwn(found, id)) continue; // Camptocamp did not answer: asked again next time
          const photo = found[id] ?? null;
          covers.set(r, photo);
          const d = shown.get(r);
          if (d) d.photo = photo;
          if (photo)
            for (const el of document.querySelectorAll(`.card[data-doc="${CSS.escape(r)}"]`))
              if (!el.querySelector('.card-photo'))
                el.querySelector('.card-body')?.insertAdjacentHTML('afterend', cardPhoto(photo));
        }
      }
  }

  // ---- Explore: what is around ----
  let exploreAbort: AbortController | null = null;
  // The API gives at most 100; "Show more" asks for the next 25.
  let routeLimit = 25;
  // What each card drawn in Explore said, for the preview beside the panel.
  const shown = new Map<string, CardDoc>();
  async function refreshExplore(): Promise<void> {
    exploreAbort?.abort();
    const routesEl = $('#explore-routes');
    const outingsEl = $('#explore-outings');
    const f = filters();
    showLegend(f.act); // here too: the panel comes up before the map does
    // A kind switched off in Filters leaves the lists as it leaves the map.
    routesEl.hidden = (routesEl.previousElementSibling as HTMLElement).hidden = !f.routes;
    outingsEl.hidden = (outingsEl.previousElementSibling as HTMLElement).hidden = !f.outings;
    if (map.getZoom() < 9) {
      $('#explore-hint').hidden = false;
      routesEl.innerHTML = outingsEl.innerHTML = '';
      return;
    }
    $('#explore-hint').hidden = true;
    const abort = (exploreAbort = new AbortController());
    const bbox = viewBbox(map, 1.1);
    // Outings are few: zoomed in on a village, as the locate button leaves the map, the view would hold none.
    const around = viewBbox(map, 1.1, 35, 20);
    // None lately: the newest ever reported, in a box grown until it holds one (150 km is about the widest the
    // API takes). An empty list tells nothing about the snow; an older outing nearby still does.
    const wider: [string, number][] = [
      [around, 20],
      [viewBbox(map, 1, 60, 60), 60],
      [viewBbox(map, 1, 150, 150), 150],
    ];
    // A step picked in the legend is sorted out here: the most the API gives is asked for, to have enough left.
    const most = (n: number): number => (onlySteps.size ? 100 : n);
    const outingsIn = (box: string, since?: string): Promise<DocCard[]> =>
      api<DocCard[]>(
        '/api/search',
        { bbox: box, act: f.act, kind: 'outing', since, sort: 'date', limit: most(12), ...f.doc },
        abort.signal,
      );
    const skeleton = '<div class="card ghost"></div>'.repeat(3);
    if (!routesEl.children.length) routesEl.innerHTML = skeleton;
    if (!outingsEl.children.length) outingsEl.innerHTML = skeleton;
    try {
      const [inView, recent] = await Promise.all([
        api<DocCard[]>(
          '/api/search',
          { bbox, act: f.act, kind: 'route', limit: most(routeLimit), ...f.doc },
          abort.signal,
        ),
        outingsIn(around, f.recentSince),
      ]);
      const kept = (d: DocCard): boolean => inStep(difficulty(d.activities?.[0], d.grade));
      const matches = inView.filter(kept);
      const routes = matches.slice(0, routeLimit);
      const more = routeLimit < 100 && (onlySteps.size ? matches.length > routeLimit : inView.length === routeLimit);
      let outings = recent;
      let reach = 0;
      for (const [box, km] of recent.length ? [] : wider) {
        outings = await outingsIn(box);
        if (outings.length) {
          reach = km;
          break;
        }
      }
      const found = outings.length;
      outings = outings.filter(kept).slice(0, 12);
      const filtered = onlySteps.size > 0 || Object.values(f.doc).some((v) => v != null && v !== '');
      const known = (d: DocCard): CardDoc => ({ ...d, photo: d.photo ?? covers.get(ref(d)) });
      shown.clear();
      for (const d of [...routes, ...outings]) {
        if (d.photo) covers.set(ref(d), d.photo);
        shown.set(ref(d), known(d));
      }
      routesEl.innerHTML = routes.length
        ? routes.map((d) => card(known(d))).join('') +
          (more ? '<button type="button" class="pill more" data-more-routes>Voir plus d’itinéraires</button>' : '')
        : `<p class="empty">Aucun itinéraire ${filtered ? 'dans tes filtres' : 'pour cette activité'} dans cette vue.</p>`;
      const matching = filtered ? 'dans tes filtres ' : '';
      outingsEl.innerHTML = outings.length
        ? (reach
            ? `<p class="empty">Aucune sortie ${matching}à moins de ${fmtKm(20000)} ces ${f.recentDays} derniers jours\u00a0: voici les dernières ${reach === 20 ? 'd’avant' : `à moins de ${fmtKm(reach * 1000)}`}.</p>`
            : '') + outings.map((d) => card(known(d))).join('')
        : `<p class="empty">${found ? 'Aucune des dernières sorties autour n’a la difficulté choisie.' : `Aucune sortie ${matching}à moins de ${fmtKm(150000)}.`}</p>`;
      peek(null); // its card was just replaced
      watchCovers();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      routesEl.innerHTML = `<p class="empty">Le catalogue d’itinéraires est hors ligne (${escapeHtml(err instanceof Error ? err.message : String(err))}).</p>`;
      outingsEl.innerHTML = '';
    }
  }
  let exploreTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleExplore = (): void => {
    clearTimeout(exploreTimer);
    exploreTimer = setTimeout(() => document.body.dataset.view === 'explore' && refreshExplore(), 450);
  };
  map.on('moveend', scheduleExplore);

  // ---- Search ----
  let searchAbort: AbortController | null = null;
  async function search(q: string): Promise<void> {
    searchAbort?.abort();
    const box = $('#search-results');
    if (!q) {
      box.innerHTML = '';
      delete box.dataset.q;
      return;
    }
    const abort = (searchAbort = new AbortController());
    const f = filters();
    // The mountain itself first (places.ts): it comes from a small index in milliseconds, so it shows at
    // once; the itineraries and outings named like it fill in when their slower search answers.
    const docsAsked = api<DocCard[]>(
      '/api/search',
      { q, bbox: viewBbox(map, 1), act: f.act, limit: 30, ...f.doc },
      abort.signal,
    ).catch((): DocCard[] => []);
    const asked = await places.search(q, abort.signal);
    const found = asked ?? [];
    const flying = flyingSites(q);
    const show = (docs: DocCard[] | null): void => {
      if (abort.signal.aborted) return;
      const named = (docs ?? []).filter((d) => d.kind === 'route');
      // Named like a mountain of the index, they are its ways up: the easiest first, as on its page. Otherwise
      // the best match first.
      const routes = found.length ? waysUp(named, () => true) : named;
      const outings = (docs ?? []).filter((d) => d.kind === 'outing');
      const wished = wish(q);
      // No answer is not the same as nothing found: the static copy of the site has no index to ask.
      const none = asked
        ? 'Rien de ce nom dans l’index des montagnes. Essaie un sommet, un refuge, une vallée ou le nom d’un itinéraire.'
        : 'L’index des montagnes est injoignable depuis cette adresse.';
      box.innerHTML = `
        ${wished}
        ${found.length ? `<h3>Montagnes et lieux</h3>${found.map(places.row).join('')}` : ''}
        ${flying}
        ${routes.length ? `<h3>Itinéraires</h3>${routes.map(card).join('')}` : ''}
        ${outings.length ? `<h3>Sorties</h3>${outings.map(card).join('')}` : ''}
        ${docs ? '' : '<div class="card ghost"></div><div class="card ghost"></div>'}
        ${!docs || docs.length || found.length || flying || wished ? '' : `<p class="empty">${none}</p>`}
        <button type="button" class="place-row" data-place="${escapeHtml(q)}">${ICON.search}<span>Chercher «\u00a0${escapeHtml(q)}\u00a0» sur la carte du monde (villes, rues\u00a0: OpenStreetMap)</span></button>`;
      asOptions(box);
    };
    // Enter may open the first result as soon as places, or a wish, are there (app.ts reads data-q).
    if ((found.length || flying || wish(q)) && !abort.signal.aborted) {
      box.dataset.q = q;
      show(null);
    }
    const docs = await docsAsked;
    if (abort.signal.aborted) return;
    // Someone already walking the list with the arrows keeps their place.
    const active = box.querySelector<HTMLElement>('[aria-selected="true"]')?.dataset.placeId;
    box.dataset.q = q;
    show(docs);
    if (active) box.querySelector(`[data-place-id="${CSS.escape(active)}"]`)?.setAttribute('aria-selected', 'true');
  }

  /** Flies to a town or a street by name (OpenStreetMap), outside the mountain index. */
  async function searchPlaces(q: string): Promise<void> {
    try {
      const [hit] = await searchPlace(q);
      if (!hit) return toast(`Aucun lieu nommé «\u00a0${q}\u00a0»`);
      const [south, north, west, east] = hit.boundingbox;
      const [s, n, w, e] = [Number(south), Number(north), Number(west), Number(east)];
      if (Math.abs(n - s) > 0.05 || Math.abs(e - w) > 0.05)
        map.fitBounds(
          [
            [w, s],
            [e, n],
          ],
          { maxZoom: 13, padding: fitPadding(), duration: 2500 },
        );
      else map.flyTo({ center: [Number(hit.lon), Number(hit.lat)], zoom: 13.5, pitch: 62, duration: 2500 });
      navigate('explore');
    } catch (err) {
      toast(`La recherche de lieux a échoué\u00a0: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ---- Detail ----

  /** The height of the map the phone's bottom sheet covers; none on a wide screen. */
  const sheetCover = (): number => (onPhone() ? window.innerHeight - $('.sheet').getBoundingClientRect().top : 0);

  /** Flies the camera to the whole line, relief included, in the part of the map no panel covers, turned to
   *  `bearing` (null: to the ground under the line, see viewBearing). The end of a fly-over uses it too. */
  async function frameLine(
    parts: LngLat[][],
    duration = 2400,
    bearing: number | null = map.getBearing(),
  ): Promise<void> {
    const mine = ++framing;
    const length = parts.reduce((sum, p) => sum + lineLength(p), 0);
    const points = parts.flatMap((p) => resample(p, Math.max(10, length / 80)));
    // A drive to the car park only needs the shape of the land, not its detail.
    const z = length > 20000 ? 9 : 12;
    const lift = map.getTerrain()?.exaggeration ?? 0;
    const terrain = await terrainAt(
      points.map((p) => [p.lng, p.lat]),
      z,
    );
    if (mine !== framing) return;
    const ground = points.map((p, i) => {
      const t = terrain[i];
      return { lng: p.lng, lat: p.lat, e: (t?.e ?? NaN) * lift, slope: t?.slope ?? NaN, aspect: t?.aspect };
    });
    const turned = bearing ?? viewBearing(ground, map.getBearing()) ?? map.getBearing();
    // Phones: the profile (about 150 px) sits above the sheet, and the line has to fit in the strip of map that
    // is left, at least 60 px of it. MapLibre's camera padding aims the camera at the middle of that strip; close()
    // gives the camera its whole screen back.
    const top = fitPadding().top;
    const phone = onPhone();
    const bottom = phone ? Math.min(sheetCover() + 150, window.innerHeight - top - 60) : 230;
    const padding = phone ? { ...NO_PAD, bottom } : NO_PAD;
    const c = map.getCanvas();
    const view = {
      bearing: turned,
      pitch: 58,
      fov: map.getVerticalFieldOfView(),
      width: c.clientWidth,
      height: c.clientHeight,
      padding,
      box: phone ? { top, bottom: bottom + 10, left: 30, right: 30 } : { ...fitPadding(), bottom },
      maxZoom: 15,
    };
    const fit = await frameRelief(ground, view, async (at) => (await terrainAt(at, z)).map((t) => t.e * lift));
    if (!fit || mine !== framing) return;
    // The flight shows where the line is, so it runs with Reduce Motion on too, as a place's does.
    map.flyTo({ ...fit, bearing: turned, pitch: 58, padding, duration, essential: true });
  }

  function showSelected(doc: DocDetail, move = true): void {
    // The tab and the history name the itinerary, as its shared link does (the server writes it in the page's head).
    document.title = `${doc.title} · Rimaye`;
    const parts = trackParts(doc.line);
    geojsonSource(map, 'selected').setData({
      type: 'Feature',
      // A GPS track keeps its points in the order they were walked, so the map can show which way it went
      // (selected-arrows); a line drawn by hand on Camptocamp may run either way.
      properties: {
        track: doc.line_from ? doc.line_from.kind === 'outing' : doc.kind === 'outing',
        sketch: lineKind(doc) === 'sketch',
      },
      geometry: parts.length
        ? { type: 'MultiLineString', coordinates: parts }
        : { type: 'Point', coordinates: [doc.lon, doc.lat] },
    });
    dimOthers(true);
    // The camera faces the route's wall or slope, as you would stand to look at it: the aspect the route lists,
    // else the ground under its line.
    const bearing = facing(doc.orientations);
    if (parts.length) {
      if (move) void frameLine(parts, 2400, bearing);
      const activity = disciplineOf(doc.activities?.[0]) ?? 'hike';
      profile.show(parts, { activity, title: doc.title }).then((stats) => {
        if (!stats || selected !== doc) return; // another itinerary was opened meanwhile
        // The tiles and the safety section again, now that the terrain under the line is known.
        // Runs under 50 m are a step, not a section worth naming.
        const steep = STEEP_GROUND.has(doc.activities?.[0] ?? '')
          ? steepStretches(profile.samples, 30).filter((r) => r.length >= 50)
          : [];
        redraw($('#detail-stats'), statTiles(doc, stats, steep));
        showBrief($('#detail-safety'), doc, terrainOf(profile.samples, stats));
        showWildlife($('#detail-wildlife'), profile.samples, family(doc));
        showPastNear($('#detail-past'), parts, family(doc));
      });
    } else {
      profile.hide();
      if (move)
        map.flyTo({
          center: [doc.lon, doc.lat],
          zoom: 13.2,
          pitch: 62,
          bearing: bearing ?? map.getBearing(),
          duration: 2400,
          essential: true,
          ...(onPhone() && { padding: { ...NO_PAD, bottom: sheetCover() } }),
        });
    }
  }

  // A part of the page under a line saying what it holds, folded or open as the person last left that part on
  // any page (versant.page-folds), else as `open` says.
  function fold(key: string, title: string, body: string, open = true): string {
    if (!body) return '';
    const kept = readStored<Record<string, boolean>>(FOLDS, {})[key];
    return `<details class="fold" data-fold="${key}"${(kept ?? open) ? ' open' : ''}><summary>${title}</summary>${body}</details>`;
  }
  const textDiv = (html: string): string => (html ? `<div class="text">${html}</div>` : '');
  const textFold = (key: string, title: string, md: string | null | undefined, open = true): string =>
    fold(key, title, textDiv(renderText(md)), open);

  // What the author of an outing wrote, first and open: it is why one opens an outing. Camptocamp keeps the main
  // account as often under route_description ("how the route was") as under description; a Skitour outing is one
  // text, given as its summary.
  function storyBlock(doc: ShownDoc, loading: boolean): string {
    const live = doc.live;
    const cond = CONDITIONS[doc.condition ?? ''];
    const who = doc.author ? escapeHtml(doc.author) : 'l’auteur';
    const parts: [string, string | null | undefined][] =
      doc.source === 'skitour'
        ? [['', doc.summary]]
        : [
            ['', live?.summary],
            ['Sur l’itinéraire', live?.route_description],
            ['Récit', live?.description],
            ['Conditions', live?.conditions],
            ['Avalanches', live?.avalanches],
            ['Météo', live?.weather],
            ['Horaires', live?.timing],
            ['Accès', live?.access],
          ];
    const texts = parts.flatMap(([h, md]) => {
      const html = renderText(md);
      return html ? [[h, html] as const] : [];
    });
    const body = texts.map(([h, html]) => `${h && texts.length > 1 ? `<h4>${h}</h4>` : ''}${html}`).join('');
    // Who wrote it, as under a comment: a name alone reads as part of the title.
    const day = doc.date ? ` · ${escapeHtml(fmtDate(doc.date, { year: 'always' }))}` : '';
    const byline = doc.author
      ? `<p class="byline"><span class="initial" aria-hidden="true">${escapeHtml([...doc.author.trim()][0]?.toUpperCase() ?? '')}</span><span><b>${who}</b><small>Auteur de la sortie${day}</small></span></p>`
      : '';
    // The mark is the author's own (Camptocamp's condition_rating): said as theirs, of that day.
    const verdict = cond
      ? `<p class="verdict"><i class="dot" style="background:${cond.color}"></i><b>Conditions ${cond.label.toLowerCase()}</b><small>${doc.author ? 'Son avis' : 'L’avis de l’auteur'} ce jour-là, pas une prévision</small></p>`
      : '';
    const signs = live?.avalanche_signs?.filter((s) => s !== 'no');
    const snow = [
      live?.snow_quality && `Neige\u00a0: ${escapeHtml(SNOW[live.snow_quality]?.[0] ?? live.snow_quality)}`,
      live?.snow_quantity && `Enneigement\u00a0: ${escapeHtml(SNOW[live.snow_quantity]?.[1] ?? live.snow_quantity)}`,
      live?.elevation_up_snow && `Chaussage à ${fmtM(live.elevation_up_snow)}`,
      live?.elevation_down_snow && `Déchaussage à ${fmtM(live.elevation_down_snow)}`,
      live?.avalanche_signs?.length &&
        `Signes d’avalanche\u00a0: ${escapeHtml(signs?.map((s) => SIGNS[s] ?? s).join(', ') || 'aucun')}`,
    ].filter(Boolean);
    const empty = loading
      ? '<div class="skeleton"></div><div class="skeleton short"></div>'
      : '<p class="empty">Pas de récit écrit pour cette sortie : ses conditions et ses chiffres seulement.</p>';
    return `<section class="story"><h3>Le récit de la sortie</h3>${byline}${verdict}${snow.length ? `<p class="found">${snow.join(' · ')}</p>` : ''}${body ? `<div class="text">${body}</div>` : empty}</section>`;
  }

  // Under an outing, the route it was on: what the route is and asks, its own page a tap away.
  async function showRouteOf(doc: DocDetail): Promise<void> {
    const box = document.querySelector<HTMLElement>('#detail-route');
    if (!box || !doc.route_id) return;
    try {
      const route = await api<DocDetail>(`/api/doc/${doc.source}/route/${doc.route_id}`);
      if (selected !== doc) return;
      const lead = renderText(route.live?.summary ?? route.summary);
      box.innerHTML = `<h3>La course</h3>${card(route)}${lead ? `<div class="text lead">${lead}</div>` : ''}
        ${fold('route-of', 'L’itinéraire, pas à pas', textDiv(paintPitches(renderText(route.live?.description), route.activities?.[0])), false)}
        ${textFold('route-of-gear', 'Le matériel', route.live?.gear, false)}
        ${textFold('route-of-remarks', 'Bon à savoir', route.live?.remarks, false)}`;
      box.hidden = false;
    } catch {
      // The outing reads without it: its route stays one tap away on Camptocamp.
    }
  }

  // The open data sources say how they want to be named.
  const CREDITED: Record<string, string> = {
    swisstopo: '© swisstopo, itinéraires du CAS',
    skitourenguru: 'Itinéraire créé et tenu à jour par la Fondation Petzl, en coopération avec Skitourenguru GmbH',
    osm: '© les contributeurs d’<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  };
  // Licence Ouverte asks for the licensor's name and the day its data was last updated.
  const parkCredit = (doc: OpenDoc): string =>
    `Source\u00a0: ${escapeHtml(doc.author ?? 'le parc')}${doc.ratings?.updated ? `, mise à jour le ${escapeHtml(fmtDate(doc.ratings.updated, { year: 'always' }))}` : ''}`;
  // opendata.swiss asks for the author, the title and a link to the dataset: SuisseMobile's are three, one for
  // each activity.
  const SWISS_SETS: Record<string, [title: string, layer: string] | undefined> = {
    hiking: ['Mobilité douce - la Suisse à pied', 'wanderland'],
    mountain_biking: ['Mobilité douce - la Suisse à VTT', 'mountainbikeland'],
    snowshoeing: ['Chemins de randonnée en raquettes', 'schneeschuhwanderwege'],
  };
  function swissCredit(doc: OpenDoc): string {
    const [title, layer] = SWISS_SETS[doc.activities?.[0] ?? ''] ?? [];
    const set = layer
      ? `, <a href="https://data.geo.admin.ch/browser/index.html#/collections/ch.astra.${layer}" target="_blank" rel="noopener">«\u00a0${title}\u00a0»</a>`
      : '';
    return `Source\u00a0: Office fédéral des routes OFROU, cantons et SuisseMobile${set}`;
  }
  /** Whose itinerary it is, as its source asks to be credited: on its page, and in a story of its fly-over. */
  function creditBy(doc: OpenDoc): string {
    const who = siteName(doc.source);
    return (
      (doc.source === 'geotrek'
        ? parkCredit(doc)
        : doc.source === 'schweizmobil'
          ? swissCredit(doc)
          : CREDITED[doc.source]) ??
      (doc.kind === 'outing' && doc.author ? `© ${escapeHtml(doc.author)} sur ${who}` : `© contributeurs ${who}`)
    );
  }
  function credit(doc: ShownDoc): string {
    return `<p class="credit">${creditBy(doc)} · <a href="${escapeHtml(doc.url)}" target="_blank" rel="noopener">${escapeHtml(doc.license.replace(/-/g, ' '))}</a>. Vérifie toujours les conditions et le bulletin d’avalanche avant de partir.</p>`;
  }

  // Whose line is on the map when the document has none of its own (the server borrows one), or that none exists.
  function lineNote(doc: OpenDoc, loading: boolean): string {
    const by = doc.line_by;
    if (by) {
      const who = by.author ? `<b>${escapeHtml(by.author)}</b>` : 'un visiteur';
      const shown = by.link
        ? ` (<a href="${escapeHtml(by.link)}" target="_blank" rel="noopener">là où elle a été montrée</a>)`
        : '';
      return `<p class="note">Ligne proposée par ${who}${shown} le ${fmtDate(by.at.slice(0, 10), { year: 'always' })}, relue avant d’être montrée · ${escapeHtml(by.license.replace(/-/g, ' '))}.</p>`;
    }
    // A route without a line of its own: whoever went there can give it one.
    const offer =
      doc.kind === 'route'
        ? '<button type="button" class="pill propose-line" data-action="propose">Proposer sa ligne</button>'
        : '';
    const from = doc.line_from;
    if (from) {
      // One line: whose line it is, linked, with the date and licence its credit needs.
      const what =
        from.kind === 'route'
          ? 'la ligne de son itinéraire'
          : `la trace GPS${from.author ? ` de ${escapeHtml(from.author)}` : ' d’une sortie'}`;
      const credit = [from.date && fmtDate(from.date, { year: 'always' }), from.license?.replace(/-/g, ' ')]
        .filter(Boolean)
        .map(escapeHtml)
        .join(' · ');
      return `<p class="note">Pas de ligne tracée\u00a0: la carte montre <button type="button" data-doc="${escapeHtml(ref({ source: doc.source, kind: from.kind, id: from.id }))}" title="${escapeHtml(from.title)}"><b>${what}</b></button>${credit ? ` (${credit})` : ''}.</p>${offer}`;
    }
    if (doc.line) return '';
    if (loading) return '<p class="note">Chargement de la ligne…</p>';
    const n = doc.outings_checked;
    const reports = n === 1 ? 'La seule sortie' : `Aucune des ${n} dernières sorties`;
    const checked = !n
      ? ''
      : doc.kind === 'route'
        ? ` ${reports} sur cet itinéraire n’a ${n === 1 ? 'pas ' : ''}de trace GPS non plus.`
        : ` ${reports} sur son itinéraire n’a ${n === 1 ? 'pas ' : ''}de trace GPS non plus.`;
    return `<p class="note no-gpx-note">${noLineText(doc)}${checked} Le repère montre l’endroit\u202f; la description dit par où passer.</p>${offer}`;
  }

  // What an itinerary asks, at a glance, as one sheet of named rows: its difficulty and headline grade first (every
  // grade a tap away, as six in a row read as jargon), then its numbers. `stats` (profile.ts) come once the terrain
  // under the line is read.
  function statTiles(doc: OpenDoc, stats?: ProfileStats, steep: readonly Stretch[] = []): string {
    const d = difficulty(doc.activities?.[0], doc.grade);
    const grades = gradeNames(doc.ratings);
    const headline = doc.grade || grades[0]?.[1];
    const up = doc.height_diff_up ?? stats?.gain;
    const top = doc.elevation_max ?? stats?.max;
    const km = stats?.distance ?? doc.live?.route_length;
    // Camptocamp's days out ("1", "2"... "10+"): how long, for a route without a line to time.
    const days = doc.live?.durations ?? [];
    const kind = lineKind(doc);
    const last = days.at(-1);
    const out = days.length > 1 ? `${days[0]} à ${last} jours` : last === '1' ? '1 jour' : last && `${last} jours`;
    const all =
      grades.length > 1
        ? `<details class="all-grades" data-keep="grades"><summary>Toutes les cotations</summary><dl>${grades.map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`).join('')}</dl></details>`
        : '';
    const level = doc.activities
      ? `<div class="level"><dt>Difficulté</dt><dd><span><i class="dot ring" style="background:${DIFFICULTY[d].color}"></i>${DIFFICULTY[d].label}${headline ? ` · ${escapeHtml(headline)}` : ''}</span>${all}</dd></div>`
      : '';
    // An outing is someone else's day: the question is asked of the route.
    return sheet(level + (doc.kind === 'route' ? fitRow(doc) : ''), [
      [ICON.clock, 'Horaire', stats && `≈ ${formatDuration(stats.hours)}`],
      [ICON.calendar, 'Durée', !stats && out && escapeHtml(out)],
      [ICON.ascent, 'Dénivelé', up && fmtM(up)],
      [ICON.peak, 'Point haut', top && fmtM(top)],
      [ICON.ruler, 'Distance', km && fmtKm(km)],
      [
        ICON.compass,
        'Orientation',
        doc.orientations?.length && escapeHtml(doc.orientations.map(aspectLabel).join(' ')),
      ],
      [
        ICON.slope,
        steep.length > 1 ? 'Sections raides' : steep.length ? 'Section raide' : 'Pente max',
        steep.length
          ? steep.map((r) => `${Math.round(r.mean)}° sur ${fmtM(r.length)} (max ${Math.round(r.max)}°)`).join(' · ')
          : stats && `${Math.round(stats.steepest)}°`,
      ],
      [
        ICON.route,
        'Ligne',
        doc.line_by
          ? `Proposée par ${escapeHtml(doc.line_by.author ?? 'un visiteur')}`
          : kind
            ? LINE_KIND[kind]
            : doc.kind === 'route' &&
              '<button type="button" class="link" data-action="propose">Aucune, propose la tienne</button>',
      ],
    ]);
  }

  /** Named rows, each a small line icon, what it is and its value; the ones without a value are left out. `first` is a
   *  row already written, put on top. */
  const sheet = (
    first: string,
    rows: [mark: string, name: string, value: string | number | false | null | undefined][],
  ): string => {
    const items =
      first +
      rows
        .filter(([, , v]) => v)
        .map(([m, k, v]) => `<div><dt>${m}${k}</dt><dd>${v}</dd></div>`)
        .join('');
    return items ? `<dl class="key-rows">${items}</dl>` : '';
  };

  // When a route is done, read from its outings' dates: a bar per month and the run most of them fall in.
  function monthsBlock(doc: ShownDoc): string {
    const counts = doc.months?.counts ?? [];
    const run = usualMonths(counts);
    if (!run || !doc.months) return '';
    const [first, last] = run;
    const span = (last - first + 12) % 12;
    const name = (i: number): string => MONTH_NAMES[i] ?? '';
    const from = /^[aeiou]/.test(name(first)) ? `d’${name(first)}` : `de ${name(first)}`;
    const when = span === 11 ? 'toute l’année' : span ? `${from} à ${name(last)}` : `en ${name(first)}`;
    const top = Math.max(...counts);
    const counted = counts.reduce((a, b) => a + b, 0);
    const of = doc.months.total > counted ? `les ${counted} dernières sorties` : `${counted} sorties`;
    const bars = counts
      .map((n, i) => {
        const usual = (i - first + 12) % 12 <= span;
        return `<li${usual ? ' class="usual"' : ''} title="${escapeHtml(name(i))} : ${n}"><i style="height:${Math.round((n / top) * 100)}%"></i><span>${escapeHtml(name(i).charAt(0).toUpperCase())}</span></li>`;
      })
      .join('');
    return `<section class="months"><h3>Quand y aller</h3><ol class="month-bars" aria-hidden="true">${bars}</ol><p>Le plus souvent ${when}, d’après ${of} sur ${siteName(doc.source)}.</p></section>`;
  }

  // Where to leave the car, each with its pin in Google Maps and Apple Maps: the trailheads the server found,
  // else where the line starts (usually the car park, but a hut on a route that begins at one).
  function parkingBlock(doc: ShownDoc): string {
    const start = trackParts(doc.line)[0]?.[0];
    const rows = doc.parking?.length
      ? doc.parking.map((p) => parkingRow(p.name, p.elevation ? fmtM(p.elevation) : '', [p.lon, p.lat]))
      : start
        ? [parkingRow('Début de la ligne', 'Aucun départ connu ici', start, doc.title)]
        : [];
    return rows.length ? `<section><h3>Où se garer</h3>${rows.join('')}</section>` : '';
  }

  /** Where the car stops: the trailhead nearest the start of the line (the server sends them nearest first),
   *  else the start of the line, else the itinerary's own point. */
  function carPark(doc: OpenDoc): { at: LngLat; name: string } | null {
    const [p] = doc.parking ?? [];
    if (p) return { at: [p.lon, p.lat], name: p.name };
    const start = trackParts(doc.line)[0]?.[0];
    if (start) return { at: start, name: 'le début de la ligne' };
    return doc.lon !== undefined && doc.lat !== undefined
      ? { at: [doc.lon, doc.lat], name: doc.title ?? 'l’itinéraire' }
      : null;
  }

  // Drive there: from where you are to the car park by road, drawn on the map with the line, and the
  // turn-by-turn in Google Maps or Apple Maps one click away.
  async function driveThere(doc: OpenDoc): Promise<void> {
    const park = carPark(doc);
    const box = document.querySelector<HTMLElement>('#detail-drive');
    if (!park || !box) return;
    const show = (title: string, sub: string, from?: LngLat): void => {
      const { google, apple, waze } = driveLinks(park.at, from);
      box.innerHTML = `<section><h3>La route</h3><div class="park"><span><b>${escapeHtml(title)}</b><small>${escapeHtml(sub)}</small></span>
        <a href="${escapeHtml(google)}" target="_blank" rel="noopener">Google Maps</a><a href="${escapeHtml(waze)}" target="_blank" rel="noopener">Waze</a><a href="${escapeHtml(apple)}" target="_blank" rel="noopener">Plans</a></div></section>`;
    };
    show('Recherche de ta position…', `Vers ${park.name}`);
    const pos = await new Promise<GeolocationPosition | null>((done) =>
      navigator.geolocation.getCurrentPosition(done, () => done(null), { timeout: 10000, maximumAge: 600000 }),
    );
    if (selected !== doc) return;
    // Without a position the links still work: the maps app starts from wherever the phone is.
    if (!pos) return show('Ta position n’est pas disponible', `L’app de cartes part de là où tu es, vers ${park.name}`);
    const you: LngLat = [pos.coords.longitude, pos.coords.latitude];
    show('Recherche de la route…', `Vers ${park.name}`, you);
    try {
      const drive = await driveBetween(you, park.at);
      if (selected !== doc) return;
      const road = drive.geometry.coordinates;
      geojsonSource(map, 'drive').setData({
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: road },
      });
      show(
        `${formatDuration(drive.duration / 3600)} · ${fmtKm(drive.distance)} en voiture`,
        `De ta position vers ${park.name}, routes OpenStreetMap, sans le trafic`,
        you,
      );
      void frameLine([road, ...trackParts(doc.line)]);
    } catch (err) {
      if (selected !== doc) return;
      show(`Aucune route trouvée\u00a0: ${err instanceof Error ? err.message : String(err)}`, `Vers ${park.name}`, you);
    }
  }

  // The main facts, the text, then the trip reports; beside them, or below them in the panel, where to park and
  // the safety brief.
  // An itinerary's or an outing's page. What one comes to read is first and open: an outing's account, a route's
  // way up. The short facts to keep in sight (parking, safety, whose line and text it is) go in the side column,
  // beside the text in a wide panel and under it in a narrow one.
  function renderDetail(doc: ShownDoc, loading: boolean): void {
    const live = doc.live;
    const act = doc.activities?.[0];
    const outing = doc.kind === 'outing';
    // swisstopo's routes link to the SAC's own page, a park's to the park's, where its text and photos are.
    const site =
      doc.source === 'swisstopo' ? 'Portail du CAS' : doc.source === 'geotrek' ? 'Site du parc' : siteName(doc.source);
    const recent = (doc.recent_outings ?? [])
      .map((o) =>
        card({
          ...o,
          source: doc.source,
          kind: 'outing',
          activities: [act],
          title: o.title === doc.title ? '' : o.title,
        }),
      )
      .join('');
    const lead = renderText(live?.summary ?? doc.summary);
    const by = outing && doc.author ? `Sortie de ${doc.author}` : '';
    const save = doc.title
      ? saveButton({ source: doc.source, kind: doc.kind, id: doc.id, title: doc.title, ...(act && { activity: act }) })
      : '';
    const did = doc.kind === 'route' && doc.title ? doneButton(doc) : '';
    const way = paintPitches(renderText(live?.description), act);
    gallery = live?.images ?? [];
    $('#detail').innerHTML = `
      <div class="page-main">
        ${heroPhotos(gallery)}
        <header class="detail-head">
          <p class="eyebrow" style="color:${activityColor(act)}">${escapeHtml(activityLabel(act ?? ''))}${outing ? ` · ${escapeHtml(fmtDate(doc.date, { year: 'always' }))}` : ''}</p>
          <h2 tabindex="-1">${escapeHtml(doc.title)}</h2>
          <p class="sub">${escapeHtml([by, ...(doc.areas ?? [])].filter(Boolean).join(' · '))}</p>
          <div class="head-tools">${sourceBadge(doc.source, true)}<span>${outing ? '' : `<button type="button" class="pill" data-action="project" title="L’ajouter à ton projet, dans l’onglet Enregistrés"${doc.line ? '' : ' disabled'}>+ Projet</button>`}${did}${save}</span></div>
          ${doc.line && followInApp ? `<button type="button" class="pill primary go-line" data-action="go">${ICON.go}Y aller</button>` : ''}
        </header>
        <div id="detail-stats" class="key-facts">${statTiles(doc)}</div>
        <div class="actions six">
          <button type="button" class="action" data-action="drive" ${loading ? 'disabled' : ''}>${ICON.car}<span>Route</span></button>
          <button type="button" class="action" data-action="fly" ${doc.line ? '' : 'disabled'}>${ICON.fly}<span>Survol</span></button>
          <button type="button" class="action" data-action="plan" ${doc.line ? '' : 'disabled'}>${ICON.plan}<span>Préparer</span></button>
          <button type="button" class="action" data-action="gpx" ${doc.line ? '' : 'disabled'}>${ICON.download}<span>GPX</span></button>
          <button type="button" class="action" data-action="share">${ICON.share}<span>Partager</span></button>
          <a class="action" href="${escapeHtml(doc.url)}" target="_blank" rel="noopener">${ICON.external}<span>${site}</span></a>
        </div>
        ${doc.line && act === 'skitouring' ? `<button type="button" class="pill ski-the-line" data-action="ski">${ICON.ski}Descendre la ligne</button>` : ''}
        ${outing ? '' : monthsBlock(doc)}
        <div id="detail-drive"></div>
        <div id="detail-now"></div>
        ${
          outing
            ? `${storyBlock(doc, loading)}
        <section id="detail-route" class="route-of" hidden></section>`
            : `${lead ? `<div class="text lead">${lead}</div>` : ''}
        ${way ? `<section class="story"><h3>L’itinéraire</h3><div class="text">${way}</div></section>` : loading ? '<div class="skeleton"></div><div class="skeleton short"></div>' : ''}
        ${textFold('gear', 'Le matériel', live?.gear, false)}
        ${textFold('remarks', 'Bon à savoir', live?.remarks, false)}
        ${fold('reports', `Dernières sorties <small>${doc.recent_outings?.length ?? 0}</small>`, recent && `<div class="list">${recent}</div>`)}`
        }
        ${fold('around', 'D’autres lignes tout près, tracées sur la carte', doc.around?.length ? `<div class="list">${doc.around.map(card).join('')}</div>` : '')}
      </div>
      <aside class="page-side">
        ${parkingBlock(doc)}
        <section id="detail-trust" class="safety trust" hidden></section>
        <section id="detail-safety" class="safety"></section>
        <section id="detail-wildlife" class="safety wildlife" hidden></section>
        <section id="detail-past" class="safety" hidden></section>
        <footer class="small-print">
          ${doc.line ? '<p><button type="button" class="link" data-action="print">Imprimer sa carte au 1:25 000 ou au 1:50 000</button></p>' : ''}
          ${lineNote(doc, loading)}
          ${credit(doc)}
        </footer>
      </aside>`;
    focusHeading($('#detail'));
    if (!loading) {
      showTrust($('#detail-trust'), doc);
      showBrief($('#detail-safety'), doc);
    }
  }

  // The webcams nearest the itinerary's point and the latest photos around it, once the page is drawn.
  async function showNow(doc: OpenDoc): Promise<void> {
    if (doc.lon === undefined || doc.lat === undefined) return;
    const at: LngLat = [doc.lon, doc.lat];
    const found = await nowAround(at, doc.elevation_max ?? null);
    if (selected !== doc) return;
    now = found;
    $('#detail-now').innerHTML = nowStrip(now, at);
  }

  async function open(d: DocLink, { fly = true }: { fly?: boolean } = {}): Promise<void> {
    picker?.remove();
    if (selected?.url && ref(selected) === ref(d)) return navigate('detail'); // already open and loaded: nothing to reload
    stopFlight?.();
    framing++; // the camera is this itinerary's now, whatever the last one's framing still waits for
    navigate('detail');
    setUrlParams({ doc: ref(d) });
    geojsonSource(map, 'drive').setData(EMPTY);
    // What `selected` holds for as long as this call is the latest: a slow answer must not draw over a newer page.
    let mine: OpenDoc = { ...d, live: null };
    selected = mine;
    renderDetail({ license: '', url: '#', areas: [], ...d }, true);
    try {
      const doc = await api<DocDetail>(`/api/doc/${ref(d)}`);
      if (selected !== mine) return;
      selected = mine = doc;
      renderDetail(doc, false);
      void showNow(doc);
      void showRouteOf(doc);
      showSelected(doc, fly);
      // Said over the map too, where people look for the line.
      if (!doc.line) toast(noLineText(doc));
    } catch (err) {
      if (selected !== mine) return;
      $('#detail').innerHTML =
        `<p class="empty">Impossible d’ouvrir cet itinéraire (${escapeHtml(err instanceof Error ? err.message : String(err))}).</p>`;
    }
  }

  function close(): void {
    document.title = PAGE_TITLE;
    stopFlight?.();
    framing++;
    selected = null;
    picker?.remove();
    dimOthers(spotlit.length > 0);
    geojsonSource(map, 'selected').setData(EMPTY);
    geojsonSource(map, 'drive').setData(EMPTY);
    profile.hide();
    // Phones: the camera gets its whole screen back, after any flight already under way (stopping one to do it
    // would cancel a search's fly-to), and unless another itinerary was opened meanwhile.
    const unpad = (): void => {
      if (!selected && map.getPadding().bottom) map.easeTo({ padding: NO_PAD, duration: 300 });
    };
    if (map.isMoving()) map.once('moveend', unpad);
    else unpad();
    setUrlParams({ doc: null });
  }

  // toggle does not bubble: caught on the way down.
  $('#detail').addEventListener(
    'toggle',
    (e) => {
      const d = e.target;
      if (!(d instanceof HTMLDetailsElement) || !d.dataset.fold) return;
      const folds = readStored<Record<string, boolean>>(FOLDS, {});
      if (folds[d.dataset.fold] !== d.open) writeStored(FOLDS, { ...folds, [d.dataset.fold]: d.open });
    },
    true,
  );

  $('#detail').addEventListener('click', (e) => {
    if (closest(e, '[data-zoom]')) return showPhotos(gallery, heroIndex($('#detail'), gallery));
    const nowAt = closest(e, '[data-now]')?.dataset.now;
    if (nowAt) return showPhotos(now.photos, Number(nowAt));
    const large = closest(e, '[data-large]')?.dataset.large;
    if (large) {
      $<HTMLImageElement>('#detail .hero img').src = large;
      return;
    }
    const action = closest(e, '[data-action]')?.dataset.action;
    if (!action || !selected) return;
    if (action === 'propose') return propose({ source: selected.source, id: selected.id, title: selected.title ?? '' });
    const parts = trackParts(selected.line);
    // The fly-over and the planner frame the whole screen themselves.
    if ((action === 'fly' || action === 'plan' || action === 'ski') && map.getPadding().bottom) map.setPadding(NO_PAD);
    if (action === 'ski') {
      document.body.classList.add('flying', 'skiing');
      // Back from the foot of the line, the camera faces the slope again: kept looking down it, it would stand
      // behind the summit and the ridge would hide the line.
      const face = facing(selected.orientations);
      stopFlight = skiTheLine(map, parts, {
        title: selected.title ?? '',
        onEnd: () => {
          flightEndedAt = performance.now();
          document.body.classList.remove('flying', 'skiing');
          void frameLine(parts, 3000, face);
        },
      });
    } else if (action === 'fly') {
      document.body.classList.add('flying');
      stopFlight = flyAlong(map, parts.flat(), {
        activity: disciplineOf(selected.activities?.[0]) ?? 'hike',
        title: selected.title ?? '',
        grade: selected.grade,
        gain: selected.height_diff_up,
        credit: [creditBy(selected), selected.license?.replace(/-/g, ' ')].filter(Boolean).join(' · '),
        onEnd: (finished) => {
          flightEndedAt = performance.now();
          document.body.classList.remove('flying');
          // The flight ends on the whole line, pulled back slowly.
          if (finished) void frameLine(parts, 3000);
        },
      });
    } else if (action === 'plan') {
      planner.load(parts, selected.title, selected.activities?.[0]);
      navigate('plan', { keepSelection: true });
    } else if (action === 'drive') {
      void driveThere(selected);
    } else if (action === 'gpx') {
      planner.exportGpx(parts, selected.title ?? '');
    } else if (action === 'go') {
      void planner.goThere(parts, selected.title ?? '', ref(selected));
    } else if (action === 'project') {
      const activity = selected.activities?.[0];
      toProject({
        name: selected.title ?? '',
        parts,
        gain: selected.height_diff_up ?? null,
        doc: { source: selected.source, kind: 'route', id: selected.id },
        ...(activity && { activity }),
      });
    } else if (action === 'print') {
      planner.print(parts, selected.title ?? '', selected.activities?.[0]);
    } else if (action === 'share') {
      share(selected.title ?? '', shareable());
    }
  });

  // A card under the mouse lights its line on the map: a list reads against the mountain.
  for (const type of ['pointerover', 'pointerout'] as const)
    $('#sidebar').addEventListener(type, (e) => {
      const el = closest(e, '.card[data-doc]');
      if (!el || e.pointerType !== 'mouse' || (e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) return;
      const [source = '', kind = '', id] = (el.dataset.doc ?? '').split('/');
      setHover(type === 'pointerover' ? featureId({ source, kind, id: Number(id) }) : null);
      peek(type === 'pointerover' ? el : null);
    });

  // And beside the panel, a closer look at it: the photo, and what its author says of it.
  const peekEl = document.createElement('aside');
  peekEl.className = 'peek';
  peekEl.hidden = true;
  document.body.append(peekEl);
  function peek(el: HTMLElement | null): void {
    const d = el ? shown.get(el.dataset.doc ?? '') : undefined;
    const summary = plainSummary(d?.summary);
    const [source = '', kind = ''] = (el?.dataset.doc ?? '').split('/');
    const none = el?.dataset.line === 'none' ? noLineText({ source, kind }) : '';
    // In full screen the page covers the map the peek would sit over.
    if (!el || (!d?.photo && !summary && !none) || onPhone() || document.body.classList.contains('side-full')) {
      peekEl.hidden = true;
      return;
    }
    const cut = (d?.summary?.length ?? 0) >= 280 ? '…' : '';
    peekEl.innerHTML = `${d?.photo ? `<img src="${escapeHtml(d.photo)}" alt="">` : ''}
      <b>${escapeHtml(d?.title ?? el.querySelector('b')?.textContent)}</b>
      ${none ? `<p class="peek-none">${none}</p>` : ''}
      ${summary ? `<p>${escapeHtml(summary)}${cut}</p>` : ''}
      <small>${none ? 'Clique pour ouvrir\u00a0: où c’est, sa description et ses sorties' : 'Clique pour ouvrir\u00a0: la ligne, son profil, le survol'}</small>`;
    peekEl.style.left = `${$('#sidebar').getBoundingClientRect().right + 12}px`;
    peekEl.hidden = false;
    const top = el.getBoundingClientRect().top;
    peekEl.style.top = `${Math.max(12, Math.min(top, innerHeight - peekEl.offsetHeight - 12))}px`;
  }
  $('.views').addEventListener('scroll', () => peek(null), { passive: true });
  $('#explore-routes').addEventListener('click', (e) => {
    if (!closest(e, '[data-more-routes]')) return;
    routeLimit = Math.min(routeLimit + 25, 100);
    void refreshExplore();
  });

  // Cards anywhere in the sidebar open their itinerary.
  document.addEventListener('click', (e) => {
    const el = closest(e, '[data-doc]');
    if (el) {
      peek(null);
      const [source, kind, id] = (el.dataset.doc ?? '').split('/');
      if (source && kind) open({ source, kind, id: Number(id), title: el.querySelector('b')?.textContent ?? '' });
      return;
    }
    const place = closest(e, '[data-place]')?.dataset.place;
    if (place) searchPlaces(place);
  });

  return {
    refreshMap,
    refreshExplore,
    search,
    open,
    close,
    stopFlight: () => stopFlight?.(),
    spotlight,
    markAt(pt: Point): PlanPoint | null {
      const mark = featuresAt(pt).find((f) => f.geometry.type === 'Point');
      const [lon, lat] = mark?.geometry.type === 'Point' ? mark.geometry.coordinates : [];
      return mark && lon !== undefined && lat !== undefined ? { at: [lon, lat], name: mark.properties.title } : null;
    },
  };
}
