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
  sourceBadge,
  parkingRow,
  fitPadding,
  heroIndex,
  heroPhotos,
  onPhone,
  setUrlParams,
  share,
  focusHeading,
  asOptions,
  readStored,
  writeStored,
  tapBox,
} from './ui.ts';
import type { HeroImage } from './ui.ts';
import { saveButton } from './saved.ts';
import { press } from './controls.ts';
import type { ProjectLine } from './project.ts';
import { DIFFICULTY, difficulty, facts, gradeNames, legend } from './difficulty.ts';
import {
  disciplineOf,
  driveLinks,
  facing,
  formatDuration,
  frameRelief,
  lineLength,
  resample,
  viewBearing,
} from './geo.ts';
import { terrainAt } from './terrain.ts';
import { trackParts } from './track.ts';
import { waysUp } from './wish.ts';
import { searchPlace } from './sites/nominatim.ts';
import { driveBetween } from './sites/osrm.ts';
import { api } from './sites/versant.ts';
import { flyAlong } from './flyover.ts';
import { showBrief, terrainOf } from './safety.ts';
import { EMPTY, drawImages, geojsonSource, pictogram, viewBbox } from './map.ts';
import { CRAG_ICON, foldCrags, withoutCragRoutes } from './crags.ts';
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
import type { Profile, ProfileStats } from './profile.ts';
import type { Planner, PlanPoint } from './planner.ts';
import type { Places } from './places.ts';
import type {
  DocCard,
  DocDetail,
  DocLive,
  MapCragCollection,
  MapCragProperties,
  MapDocCollection,
  MapDocProperties,
  Navigate,
} from './types.ts';
import { shareable } from './sites/phone.ts';

const NO_PAD = { top: 0, bottom: 0, left: 0, right: 0 };
const FOLDS = 'versant.page-folds';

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
  <small class="tip-kind" style="color:${activityColor(p.activity)}">${p.n ? `Crag · ${p.n} routes` : 'Crag'}${sourceBadge(p.source, true)}</small>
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
  const site = d.source === 'skitour' ? 'Skitour' : 'Camptocamp';
  return d.kind === 'outing'
    ? `No GPX for this one: its author did not add a GPS track on ${site}.`
    : `No GPX for this one: nobody has drawn its line on ${site} yet.`;
};

// Camptocamp marks how complete a page is; from "medium" on, an outing's author wrote what they did.
const WRITTEN = ['medium', 'fine', 'great'];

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
    n > 0 && has(ICON.photo, n === 1 ? 'One photo' : `${n} photos`, String(n)),
    d.has_line && has(ICON.route, d.kind === 'outing' ? 'Has a GPX track' : 'Has a GPX line'),
    written && has(ICON.report, 'Its author wrote a report'),
    cond &&
      has(
        `<i class="dot" style="background:${cond.color}"></i>`,
        `${cond.label} conditions, as rated by the author of this outing`,
        cond.label,
      ),
    d.has_line === false && '<span class="no-gpx">No GPX line</span>',
  ]
    .filter(Boolean)
    .join('');
}

export function card(d: CardDoc): string {
  const color = activityColor(d.activities?.[0]);
  const sub =
    d.kind === 'outing'
      ? [relDays(d.date), d.author && `by ${escapeHtml(d.author)}`].filter(Boolean).join(' · ')
      : [escapeHtml(activityLabel(d.activities?.[0] ?? '')), escapeHtml(d.areas?.[0] ?? '')]
          .filter(Boolean)
          .join(' · ');
  return `<button type="button" class="card" data-doc="${escapeHtml(ref(d))}"${d.has_line === false ? ' data-line="none"' : ''}>
    <span class="card-bar" style="background:${color}"></span>
    <span class="card-body">
      <b>${escapeHtml(d.title)}</b>
      <small>${sub}</small>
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
  }: CatalogOptions,
): Catalog {
  let mapAbort: AbortController | null = null;
  let tip: Popup | null = null;
  let hoverId: string | number | null = null;
  let selected: OpenDoc | null = null; // the doc open in the detail view
  let gallery: readonly HeroImage[] = []; // its photos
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
    '<details class="lines-fold"><summary>What the line colours mean</summary><div class="lines-legend"></div></details>',
  );
  // Below it, what the round marks are: a white circle is a group seen from afar, a badge is a climbing spot.
  const crag = `<svg viewBox="0 0 24 24" aria-hidden="true">${CRAG_ICON.rock.map((d) => `<path d="${d}"/>`).join('')}</svg>`;
  const marks = (acts: string): string =>
    `<div class="legend marks"><span><i class="mark-cluster">12</i>Several itineraries close together: zoom in to see them</span>${
      /climbing|snow_ice/.test(acts)
        ? `<span><i class="mark-crag">${crag}</i>A crag: open it for its routes. Its colour is their middle grade</span>`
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
  // The feature id the server gives a document on the map (store.rs map_features).
  const featureId = (d: DocLink): number =>
    d.source === 'c2c' ? d.id : d.id + (d.kind === 'outing' ? 3_000_000_000 : 2_000_000_000);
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
    heading = `${hits.length} itineraries here, choose one`,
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
      return showTip(e.lngLat, cragTip(p, takes ?? 'Click for its page: grades, routes, topos'));
    }
    const cond = CONDITIONS[p.condition ?? ''];
    const crag = (p.n ?? 0) > 1;
    lightCard(crag ? null : ref(p));
    const hint =
      takes ??
      (hits.length > 1
        ? `${hits.length} itineraries here · click to choose`
        : crag
          ? 'Click for the list of its routes, easiest first'
          : selected && ref(selected) === ref(p)
            ? 'Open now · click the map beside it to unselect'
            : p.line
              ? 'Click to open · line, profile, fly-over'
              : 'Click to open');
    const kind = crag
      ? `${p.activity === 'rock_climbing' ? 'Crag' : 'Climbing spot'} · ${p.n} routes`
      : p.kind === 'outing'
        ? ['Outing', relDays(p.date), p.author && `by ${p.author}`].filter(Boolean).join(' · ')
        : `${activityLabel(p.activity ?? '')} itinerary`;
    const photo = crag ? null : covers.get(ref(p));
    const html = `${photo ? `<img class="tip-photo" src="${escapeHtml(photo)}" alt="">` : ''}<i class="tip-bar" style="background:${activityColor(p.activity)}"></i>
      <small class="tip-kind" style="color:${activityColor(p.activity)}">${escapeHtml(kind)}${sourceBadge(p.source, true)}</small>
      <b>${escapeHtml(p.title)}</b>
      <span class="facts">${crag ? (p.grades ? `<span>${escapeHtml(p.grades)}</span>` : '') : facts(fromMap(p))}${cond ? `<span><i class="dot" style="background:${cond.color}"></i>Reported: ${cond.label}</span>` : ''}</span>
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
      return pick(e.lngLat, hits, c ? `${c.title} · ${c.n} routes${c.grades ? ` · ${c.grades}` : ''}` : undefined);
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
          (more ? '<button type="button" class="pill more" data-more-routes>Show more itineraries</button>' : '')
        : `<p class="empty">No itineraries ${filtered ? 'match your filters' : 'for this activity'} in view.</p>`;
      const matching = filtered ? 'matching your filters ' : '';
      outingsEl.innerHTML = outings.length
        ? (reach
            ? `<p class="empty">None ${matching}within 20 km in the last ${f.recentDays} days: the latest ${reach === 20 ? 'before that' : `within ${reach} km`}.</p>`
            : '') + outings.map((d) => card(known(d))).join('')
        : `<p class="empty">${found ? 'None of the latest outings around here is of the difficulty picked.' : `No outings ${matching}reported within 150 km.`}</p>`;
      peek(null); // its card was just replaced
      watchCovers();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      routesEl.innerHTML = `<p class="empty">The itinerary catalogue is offline (${escapeHtml(err instanceof Error ? err.message : String(err))}).</p>`;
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
        ? 'Nothing by that name in the mountain index. Try a summit, a hut, a valley or a route name.'
        : 'The mountain index cannot be reached from this address.';
      box.innerHTML = `
        ${wished}
        ${found.length ? `<h3>Mountains and places</h3>${found.map(places.row).join('')}` : ''}
        ${flying}
        ${routes.length ? `<h3>Itineraries</h3>${routes.map(card).join('')}` : ''}
        ${outings.length ? `<h3>Outings</h3>${outings.map(card).join('')}` : ''}
        ${docs ? '' : '<div class="card ghost"></div><div class="card ghost"></div>'}
        ${!docs || docs.length || found.length || flying || wished ? '' : `<p class="empty">${none}</p>`}
        <button type="button" class="place-row" data-place="${escapeHtml(q)}">${ICON.search}<span>Look for “${escapeHtml(q)}” on the world map (towns, streets: OpenStreetMap)</span></button>`;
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
      if (!hit) return toast(`No place named “${q}”`);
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
      toast(`Place search failed: ${err instanceof Error ? err.message : String(err)}`);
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
    const parts = trackParts(doc.line);
    geojsonSource(map, 'selected').setData({
      type: 'Feature',
      properties: {},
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
        $('#detail-stats').innerHTML = statTiles(doc, stats);
        showBrief($('#detail-safety'), doc, terrainOf(profile.samples, stats));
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
  const textFold = (key: string, title: string, md: string | null | undefined, open = true): string => {
    const html = renderText(md);
    return html ? fold(key, title, `<div class="text">${html}</div>`, open) : '';
  };

  function conditionsBlock(doc: OpenDoc, live: DocLive | null | undefined): string {
    if (doc.kind !== 'outing') return '';
    const cond = CONDITIONS[doc.condition ?? ''];
    const rows = [
      cond && ['Conditions', `<i class="dot" style="background:${cond.color}"></i>${cond.label}`],
      live?.snow_quality && ['Snow quality', escapeHtml(live.snow_quality)],
      live?.snow_quantity && ['Snow cover', escapeHtml(live.snow_quantity)],
      live?.elevation_up_snow && ['Skis on from', fmtM(live.elevation_up_snow)],
      live?.elevation_down_snow && ['Skis off at', fmtM(live.elevation_down_snow)],
      live?.avalanche_signs?.length && [
        'Avalanche signs',
        escapeHtml(live.avalanche_signs.filter((s) => s !== 'no').join(', ') || 'none seen'),
      ],
    ].filter((row): row is string[] => Boolean(row));
    // The mark is the author's own (Camptocamp's condition_rating), so say whose it is and of which day.
    const how = cond
      ? `<p class="note">How we know: ${doc.author ? escapeHtml(doc.author) : 'the author of this outing'} rated the conditions <b>${cond.label.toLowerCase()}</b> in their Camptocamp report${doc.date ? ` of ${fmtDate(doc.date, { year: 'always' })}` : ''}, on a scale of ${Object.keys(CONDITIONS).join(', ')}. One person's view of one day, not a forecast.</p>`
      : '';
    return rows.length
      ? `<section><h3>What they found</h3><dl class="kv">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>${how}</section>`
      : '';
  }

  function credit(doc: ShownDoc): string {
    const who = doc.source === 'c2c' ? 'Camptocamp' : 'Skitour';
    const by = doc.kind === 'outing' && doc.author ? `${escapeHtml(doc.author)} on ${who}` : `${who} contributors`;
    return `<p class="credit">© ${by} · <a href="${escapeHtml(doc.url)}" target="_blank" rel="noopener">${escapeHtml(doc.license.replace(/-/g, ' '))}</a>. Always check conditions and the avalanche bulletin before you go.</p>`;
  }

  // Whose line is on the map when the document has none of its own (the server borrows one), or that none exists.
  function lineNote(doc: OpenDoc, loading: boolean): string {
    const from = doc.line_from;
    if (from) {
      const what =
        from.kind === 'route'
          ? 'the line of its route'
          : `the GPS track of an outing on ${doc.kind === 'route' ? 'it' : 'the same route'}`;
      const by = [
        from.kind === 'outing' && from.author,
        from.date && fmtDate(from.date, { year: 'always' }),
        from.license?.replace(/-/g, ' '),
      ]
        .filter(Boolean)
        .map(escapeHtml)
        .join(' · ');
      return `<p class="note">${doc.kind === 'route' ? 'Nobody has drawn this route’s own line' : 'This outing has no GPS track of its own'}, so the map shows ${what}: <button type="button" data-doc="${escapeHtml(ref({ source: doc.source, kind: from.kind, id: from.id }))}"><b>${escapeHtml(from.title)}</b></button> (${by}). Check it against the description.</p>`;
    }
    if (doc.line) return '';
    if (loading) return '<p class="note">Loading the line…</p>';
    const n = doc.outings_checked;
    const reports = n === 1 ? 'the one trip report' : `the ${n} latest trip reports`;
    const checked = !n
      ? ''
      : doc.kind === 'route'
        ? ` None of ${reports} on it has a GPS track either.`
        : ` None of ${reports} on its route has a GPS track either.`;
    return `<p class="note no-gpx-note">${noLineText(doc)}${checked} The marker shows where it is; the description says the way.</p>`;
  }

  // The numbers of an itinerary as labelled tiles, its difficulty first: the word, where it sits on the four
  // steps, and every grade with what it measures. `stats` (profile.ts) come once the terrain under the line is read.
  function statTiles(doc: OpenDoc, stats?: ProfileStats): string {
    const d = difficulty(doc.activities?.[0], doc.grade);
    const grades = gradeNames(doc.ratings);
    if (!grades.length && doc.grade) grades.push(['Grade', doc.grade]);
    const up = doc.height_diff_up ?? stats?.gain;
    const top = doc.elevation_max ?? stats?.max;
    const km = stats?.distance ?? doc.live?.route_length;
    const [park] = doc.parking ?? [];
    // Camptocamp's days out ("1", "2"... "10+"): how long, for a route without a line to time.
    const days = doc.live?.durations ?? [];
    const last = days.at(-1);
    const out = days.length > 1 ? `${days[0]} to ${last} days` : last === '1' ? '1 day' : last && `${last} days`;
    const tiles = [
      ['Moving time', stats && `≈ ${formatDuration(stats.hours)}`],
      ['Takes', !stats && out && escapeHtml(out)],
      ['Ascent', up && fmtM(up)],
      ['Highest point', top && fmtM(top)],
      ['Distance', km && fmtKm(km)],
      ['Faces', doc.orientations?.length && escapeHtml(doc.orientations.join(' '))],
      ['Steepest slope', stats && `${Math.round(stats.steepest)}°`],
    ].filter(([, v]) => v);
    const steps = DIFFICULTY.slice(1)
      .map((s, i) => `<i${i < d ? ' class="on"' : ''} style="background:${s.color}"></i>`)
      .join('');
    return (
      (doc.activities
        ? `<div class="difficulty"><dt>How hard</dt>
      <dd><span><i class="dot ring" style="background:${DIFFICULTY[d].color}"></i>${DIFFICULTY[d].label}</span><span class="steps" aria-hidden="true">${steps}</span></dd>
      ${grades.length ? `<dd class="grades">${grades.map(([k, v]) => `<span>${k} <b>${escapeHtml(v)}</b></span>`).join('')}</dd>` : ''}</div>`
        : '') +
      tiles.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('') +
      (park
        ? `<div class="wide"><dt>Starts from</dt><dd>${escapeHtml(park.name)}${park.elevation ? ` · ${fmtM(park.elevation)}` : ''}</dd></div>`
        : '')
    );
  }

  // Where to leave the car, each with its pin in Google Maps and Apple Maps: the trailheads the server found,
  // else where the line starts (usually the car park, but a hut on a route that begins at one).
  function parkingBlock(doc: ShownDoc): string {
    const start = trackParts(doc.line)[0]?.[0];
    const rows = doc.parking?.length
      ? doc.parking.map((p) => parkingRow(p.name, p.elevation ? fmtM(p.elevation) : '', [p.lon, p.lat]))
      : start
        ? [parkingRow('Start of the line', 'No trailhead on record here', start, doc.title)]
        : [];
    return rows.length ? `<section><h3>Where to park</h3>${rows.join('')}</section>` : '';
  }

  /** Where the car stops: the trailhead nearest the start of the line (the server sends them nearest first),
   *  else the start of the line, else the itinerary's own point. */
  function carPark(doc: OpenDoc): { at: LngLat; name: string } | null {
    const [p] = doc.parking ?? [];
    if (p) return { at: [p.lon, p.lat], name: p.name };
    const start = trackParts(doc.line)[0]?.[0];
    if (start) return { at: start, name: 'the start of the line' };
    return doc.lon !== undefined && doc.lat !== undefined
      ? { at: [doc.lon, doc.lat], name: doc.title ?? 'the itinerary' }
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
      box.innerHTML = `<section><h3>Drive</h3><div class="park"><span><b>${escapeHtml(title)}</b><small>${escapeHtml(sub)}</small></span>
        <a href="${escapeHtml(google)}" target="_blank" rel="noopener">Google Maps</a><a href="${escapeHtml(waze)}" target="_blank" rel="noopener">Waze</a><a href="${escapeHtml(apple)}" target="_blank" rel="noopener">Apple Maps</a></div></section>`;
    };
    show('Finding your position…', `To ${park.name}`);
    const pos = await new Promise<GeolocationPosition | null>((done) =>
      navigator.geolocation.getCurrentPosition(done, () => done(null), { timeout: 10000, maximumAge: 600000 }),
    );
    if (selected !== doc) return;
    // Without a position the links still work: the maps app starts from wherever the phone is.
    if (!pos) return show('Your position is not available', `The maps app starts from where you are, to ${park.name}`);
    const you: LngLat = [pos.coords.longitude, pos.coords.latitude];
    show('Finding the road…', `To ${park.name}`, you);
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
        `${formatDuration(drive.duration / 3600)} · ${fmtKm(drive.distance)} by car`,
        `From your position to ${park.name}, OpenStreetMap roads without traffic`,
        you,
      );
      void frameLine([road, ...trackParts(doc.line)]);
    } catch (err) {
      if (selected !== doc) return;
      show(`No road found: ${err instanceof Error ? err.message : String(err)}`, `To ${park.name}`, you);
    }
  }

  // The main facts, the text, then the trip reports; beside them, or below them in the panel, where to park and
  // the safety brief.
  function renderDetail(doc: ShownDoc, loading: boolean): void {
    const live = doc.live;
    const act = doc.activities?.[0];
    const outing = doc.kind === 'outing';
    const site = doc.source === 'c2c' ? 'Camptocamp' : 'Skitour';
    const recent = (doc.recent_outings ?? [])
      .map((o) => card({ ...o, source: doc.source, kind: 'outing', activities: [act] }))
      .join('');
    // A Skitour outing is one text, given as its summary: it is the report.
    const lead = outing && doc.source === 'skitour' ? '' : renderText(live?.summary ?? doc.summary);
    const by = outing && doc.author ? `Trip report by ${doc.author}` : '';
    const save = doc.title
      ? saveButton({ source: doc.source, kind: doc.kind, id: doc.id, title: doc.title, ...(act && { activity: act }) })
      : '';
    gallery = live?.images ?? [];
    $('#detail').innerHTML = `
      <div class="page-main">
        ${heroPhotos(gallery)}
        <header class="detail-head">
          <p class="eyebrow" style="color:${activityColor(act)}">${escapeHtml(activityLabel(act ?? ''))}${outing ? ` · ${escapeHtml(fmtDate(doc.date, { year: 'always' }))}` : ''}</p>
          <h2 tabindex="-1">${escapeHtml(doc.title)}</h2>
          <p class="sub">${escapeHtml([by, ...(doc.areas ?? [])].filter(Boolean).join(' · '))}</p>
          <div class="head-tools">${sourceBadge(doc.source, true)}<span>${outing ? '' : `<button type="button" class="pill" data-action="project" title="Add it to your project, in the Saved tab"${doc.line ? '' : ' disabled'}>+ Project</button>`}${save}</span></div>
        </header>
        <dl id="detail-stats" class="stat-grid">${statTiles(doc)}</dl>
        <div class="actions six">
          <button type="button" class="action" data-action="drive" ${loading ? 'disabled' : ''}>${ICON.car}<span>Drive</span></button>
          <button type="button" class="action" data-action="fly" ${doc.line ? '' : 'disabled'}>${ICON.fly}<span>Fly over</span></button>
          <button type="button" class="action" data-action="plan" ${doc.line ? '' : 'disabled'}>${ICON.plan}<span>Plan</span></button>
          <button type="button" class="action" data-action="gpx" ${doc.line ? '' : 'disabled'}>${ICON.download}<span>GPX</span></button>
          <button type="button" class="action" data-action="share">${ICON.share}<span>Share</span></button>
          <a class="action" href="${escapeHtml(doc.url)}" target="_blank" rel="noopener">${ICON.external}<span>${site}</span></a>
        </div>
        ${doc.line ? '<p class="print-row"><button type="button" class="link" data-action="print">Print a map of it at 1:25 000 or 1:50 000</button></p>' : ''}
        ${lineNote(doc, loading)}
        <div id="detail-drive"></div>
        ${conditionsBlock(doc, live)}
        ${loading ? '<div class="skeleton"></div><div class="skeleton short"></div>' : ''}
        ${lead ? `<div class="text lead">${lead}</div>` : ''}
        ${
          outing
            ? `${textFold('found', 'The conditions, in their words', live?.conditions)}
        ${textFold('report', 'Their report', doc.source === 'skitour' ? doc.summary : live?.description)}
        ${textFold('avalanches', 'Avalanches they saw', live?.avalanches)}
        ${textFold('weather', 'The weather that day', live?.weather, false)}
        ${textFold('timing', 'How long it took', live?.timing, false)}
        ${textFold('access', 'Getting there', live?.access, false)}`
            : `${textFold('route', 'The route, step by step', live?.description)}
        ${textFold('remarks', 'Good to know', live?.remarks, false)}
        ${textFold('gear', 'Gear for this route', live?.gear, false)}`
        }
        ${fold('reports', `Latest trip reports on this route <small>${doc.recent_outings?.length ?? 0}</small>`, recent && `<div class="list">${recent}</div>`)}
        ${fold('around', 'Other lines close by, drawn on the map', doc.around?.length ? `<div class="list">${doc.around.map(card).join('')}</div>` : '')}
        ${credit(doc)}
      </div>
      <aside class="page-side">
        ${parkingBlock(doc)}
        <section id="detail-safety" class="safety"></section>
      </aside>`;
    focusHeading($('#detail'));
    if (!loading) showBrief($('#detail-safety'), doc);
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
      showSelected(doc, fly);
      // Said over the map too, where people look for the line.
      if (!doc.line) toast(noLineText(doc));
    } catch (err) {
      if (selected !== mine) return;
      $('#detail').innerHTML =
        `<p class="empty">Could not open this itinerary (${escapeHtml(err instanceof Error ? err.message : String(err))}).</p>`;
    }
  }

  function close(): void {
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
    const large = closest(e, '[data-large]')?.dataset.large;
    if (large) {
      $<HTMLImageElement>('#detail .hero img').src = large;
      return;
    }
    const action = closest(e, '[data-action]')?.dataset.action;
    if (!action || !selected) return;
    const parts = trackParts(selected.line);
    // The fly-over and the planner frame the whole screen themselves.
    if ((action === 'fly' || action === 'plan') && map.getPadding().bottom) map.setPadding(NO_PAD);
    if (action === 'fly') {
      document.body.classList.add('flying');
      stopFlight = flyAlong(map, parts.flat(), {
        activity: disciplineOf(selected.activities?.[0]) ?? 'hike',
        title: selected.title ?? '',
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
      <small>${none ? 'Click to open: where it is, its description and its trip reports' : 'Click to open: the line, its profile, the fly-over'}</small>`;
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
