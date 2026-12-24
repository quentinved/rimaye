import {
  $,
  $$,
  ICON,
  fmtM,
  activityColor,
  loadUnits,
  closest,
  escapeHtml,
  onPhone,
  readStored,
  setUrlParams,
  tapTips,
  toast,
  writeStored,
  siteName,
} from './ui.ts';
import type { IconName } from './ui.ts';
import { routeOfPath } from './address.ts';
import { aspectLabel, formatSlope } from './geo.ts';
import type { Discipline } from './geo.ts';
import { terrainAt } from './terrain.ts';
import { createMap } from './map.ts';
import type { MapView } from './map.ts';
import { createProfile } from './profile.ts';
import { createPlanner } from './planner.ts';
import { createProposal } from './propose.ts';
import { createWays } from './ways.ts';
import { createIdeas } from './ideas.ts';
import { createPlaces } from './places.ts';
import { card, createCatalog } from './catalog.ts';
import { createSaved } from './saved.ts';
import { createMe } from './me.ts';
import { createOfflineAreas } from './offline-areas.ts';
import { createOutings } from './outings.ts';
import { createProject } from './project.ts';
import { api, giveAccess, hasAccess } from './sites/versant.ts';
import { createFly } from './fly.ts';
import { createHikeFly } from './hikefly.ts';
import { createAvalanche } from './avalanche.ts';
import { createPastAvalanches } from './past-avalanches.ts';
import { createSlopeDanger } from './avalanche-slopes.ts';
import { createHuts } from './huts.ts';
import { createSnow } from './snow.ts';
import { createResorts } from './resorts.ts';
import { createWildlifeZones } from './wildlife-zones.ts';
import { createTopo } from './topo.ts';
import { createSafety } from './safety.ts';
import { createFeedback } from './feedback.ts';
import { createAssistant } from './assistant.ts';
import { createReview } from './review.ts';
import { createBoard } from './board.ts';
import { createWelcome } from './welcome.ts';
import { createDock } from './dock.ts';
import type { Base } from './dock.ts';
import { createFilters, cragQuery, describe, docQuery, NO_FILTERS, scaleOf } from './filters.ts';
import type { DocFilters, Period, Scale } from './filters.ts';
import { createPanel } from './panel.ts';
import { climbingOnly, ticked } from './activities.ts';
import type { Chip } from './activities.ts';
import { fits, hardestWithin, readWish } from './wish.ts';
import type { Limits, Wish } from './wish.ts';
import { searchPlace } from './sites/nominatim.ts';
import type { CatalogStats, DocCard, Season, View } from './types.ts';
import { calendarSeason, periodOf, seasonStart, seasonToShow } from './season.ts';

/** What the app remembers on this device (localStorage). */
interface Prefs {
  season: Season;
  /** When the season was chosen (season.ts periodOf): a choice holds until the calendar's season turns. */
  seasonSince?: string;
  /** The activities ticked in the Lines menu, as chip ids of the season; null is all of them. */
  sports: string[] | null;
  /** null: follows the season. */
  base: Base | null;
  routes: boolean;
  outings: boolean;
  period: Period;
  filters: DocFilters;
}

loadUnits(); // before anything writes a number

const HOME: MapView = { center: [6.875, 45.875], zoom: 12.2, bearing: 165 }; // Mont Blanc from Chamonix

// Activity filters per season, as Camptocamp names activities. Wind and its flying sites are for paragliding, a tool
// of its own on the map, which shows the take-offs in place of the itineraries: no activity here uses them.
const LOOK = ['sun', 'photos', 'lines'];
const SNOW = [...LOOK, 'avalanche', 'terrain', 'trails', 'huts'];
const ALPINE = [...LOOK, 'avalanche', 'huts'];
const CHIPS: Record<Season, [Chip, ...Chip[]]> = {
  summer: [
    {
      id: 'all',
      label: 'Tout',
      acts: ['hiking', 'mountain_biking', 'mountain_climbing', 'snow_ice_mixed', 'rock_climbing', 'via_ferrata'],
    },
    { id: 'hiking', label: 'Randonnée', acts: ['hiking'], uses: [...LOOK, 'trails', 'huts'] },
    { id: 'mtb', label: 'VTT', acts: ['mountain_biking'], uses: [...LOOK, 'trails'] },
    { id: 'alpine', label: 'Alpinisme', acts: ['mountain_climbing', 'snow_ice_mixed'], uses: ALPINE },
    { id: 'rock', label: 'Escalade', acts: ['rock_climbing'], uses: LOOK },
    { id: 'ferrata', label: 'Via ferrata', acts: ['via_ferrata'], uses: [...LOOK, 'trails'] },
  ],
  winter: [
    { id: 'all', label: 'Tout', acts: ['skitouring', 'snowshoeing', 'snow_ice_mixed', 'ice_climbing'] },
    { id: 'ski', label: 'Ski de rando', acts: ['skitouring'], uses: SNOW },
    { id: 'snowshoe', label: 'Raquettes', acts: ['snowshoeing'], uses: SNOW },
    { id: 'alpine', label: 'Alpinisme', acts: ['snow_ice_mixed'], uses: ALPINE },
    { id: 'ice', label: 'Cascade de glace', acts: ['ice_climbing'], uses: [...LOOK, 'avalanche'] },
  ],
};

// Each discipline's mark in the Lines card.
const CHIP_ICON: Record<string, IconName> = {
  hiking: 'hike',
  mtb: 'mtb',
  alpine: 'alpine',
  rock: 'rock',
  ferrata: 'ferrata',
  ski: 'ski',
  snowshoe: 'snowshoe',
  ice: 'ice',
};

const PREFS = 'versant.prefs';
const today = new Date();
// `chip`, where prefs hold it, is one activity ticked alone.
const { chip: oldChip, ...stored } = readStored<Partial<Prefs> & { chip?: string }>(PREFS, {});
const prefs: Prefs = {
  season: calendarSeason(today),
  sports: oldChip && oldChip !== 'all' ? [oldChip] : null,
  base: null, // follows the season unless chosen
  routes: true,
  outings: true,
  period: '30',
  ...stored,
  filters: { ...NO_FILTERS, ...stored.filters },
};
const savePrefs = (): void => {
  writeStored(PREFS, prefs);
};
// A season chosen last winter is not this summer's: a new season brings the calendar's back, with a way to undo.
const seasonBefore = prefs.season;
prefs.season = seasonToShow(prefs.season, prefs.seasonSince, today);
prefs.seasonSince = periodOf(today);
if (prefs.season !== seasonBefore) {
  prefs.sports = null;
  prefs.base = null;
}
savePrefs();

const isoDaysAgo = (n: number): string => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

const chip = (): Chip => ticked(CHIPS[prefs.season], prefs.sports);
const otherSeason = (): Season => (prefs.season === 'winter' ? 'summer' : 'winter');
// Every activity once, in whichever season has it, this season's first.
const everySport = (): Chip[] =>
  [...CHIPS[prefs.season], ...CHIPS[otherSeason()]].filter(
    (c, i, all) => c.id !== 'all' && all.findIndex((o) => o.id === c.id) === i,
  );
const SPORTS = everySport();
const scale = (): Scale | undefined => scaleOf(chip().id);
const plannerActivity = (): Discipline => {
  const a = chip().acts[0];
  return a === 'skitouring' || (prefs.season === 'winter' && a !== 'mountain_biking')
    ? 'skitour'
    : a === 'mountain_biking'
      ? 'mtb'
      : 'hike';
};

$$('[data-icon]').forEach((el) => (el.innerHTML = ICON[el.dataset.icon as IconName] ?? ''));

const searchBox = $<HTMLInputElement>('#search');

// An access code sent as a link (#acces=…) is traded for a cookie and taken off the address: here, before the
// map reads the address, and again when the link is opened on a page already open.
function takeAccessCode(): Promise<void> {
  const code = /^#acces=([\w-]+)$/.exec(location.hash)?.[1];
  if (code) history.replaceState(null, '', location.pathname + location.search);
  return (
    code
      ? giveAccess(code).then(
          () => toast('Les fonctions IA sont ouvertes sur ce navigateur.'),
          () => toast('Ce lien d’accès ne marche pas, ou plus.'),
        )
      : Promise.resolve()
  )
    .then(hasAccess)
    .catch(() => false)
    .then((ok) => {
      for (const door of $$('[data-assistant]')) door.hidden = !ok;
    });
}
void takeAccessCode();
addEventListener('hashchange', () => {
  if (location.hash.startsWith('#acces=')) void takeAccessCode();
});

const initialHash = location.hash.length > 1;
// Read before the sheets a link opens (?roadmap, ?plan) take their parameter off the address.
const linked = new URLSearchParams(location.search);
const ownRoute = routeOfPath(location.pathname);
if (ownRoute) linked.set('doc', ownRoute);
const map = ((): ReturnType<typeof createMap> => {
  try {
    return createMap('map', HOME);
  } catch (e) {
    $('#map').innerHTML = `<div class="no-3d" role="alert"><b>Ton navigateur n’arrive pas à dessiner la carte 3D.</b>
      <p>Elle a besoin de WebGL 2\u00a0: mets ton navigateur à jour, ou active l’accélération graphique dans ses réglages.</p>
      <p><a href="/itineraires">Les itinéraires par massif</a> se lisent sans elle.</p></div>`;
    throw e;
  }
})();
// MapLibre opens its credits over a third of a small map until the first drag: marked folded before they arrive,
// they wait in their (i) button. On a wide screen they fold after the five seconds OpenStreetMap asks for.
const credits = document.querySelector('.maplibregl-ctrl-attrib');
if (matchMedia('(max-width: 760px), (max-height: 500px), (pointer: coarse)').matches)
  credits?.classList.add('maplibregl-compact');
else setTimeout(() => credits?.classList.remove('maplibregl-compact-show'), 6000);
const panel = createPanel({
  reading,
  // A finger moved the sheet: the page open stays in the middle of the map left in sight.
  onMove: (from, to, ms) => {
    if (!reading() || map.isMoving()) return;
    const pad = map.getPadding();
    if (pad.bottom) map.easeTo({ padding: { ...pad, bottom: Math.max(0, pad.bottom + to - from) }, duration: ms });
    else map.panBy([0, (to - from) / 2], { duration: ms });
  },
  onLower: () => filters.close(),
});
const profile = createProfile(map);
// Before Fly: a walk under the finger opens the walk, and Fly keeps its take-offs and stations.
const hikefly = createHikeFly(map, {
  flying: () => chip().acts.includes('paragliding'),
  navigate: (v) => navigate(v),
});
// Before the planner and the catalogue: its map click handler must run first (a wind station under the finger
// wins over a line or a new planner point).
const fly = createFly(map, {
  navigate: (v) => navigate(v),
  isActive: () => view === 'fly',
});
const planner = createPlanner(map, profile, {
  defaultDiscipline: plannerActivity,
  onOpenSaved: () => navigate('plan'),
  toProject: (line) => project.add(line),
  onEdit: () => ways.edit(),
  onSport: () => ways.refresh(),
  onEnds: (from, to) => ways.drawn(from, to),
  toOuting: (name, segments) => void outings.edit(name, segments),
});
const proposal = createProposal(() => planner.line());
const ways = createWays(map, {
  planner,
  profile,
  open: (doc) => void catalog.open(doc),
  spotlight: (docs) => catalog.spotlight(docs),
  markAt: (pt) => catalog.markAt(pt),
  showMap: () => panel.sheet('peek'),
});
const ideas = createIdeas(map, {
  open: (doc) => void catalog.open(doc),
  planTo: (place) => {
    navigate('plan');
    ways.goTo(place);
  },
  openPlace: (p) => void places.open(p),
  showFly: (center) => {
    navigate('fly');
    map.flyTo({ center, zoom: 13, pitch: 60, duration: 1600, essential: true });
  },
});
// Before places and the catalog, as the huts: a click on a snow station is the station's.
const snow = createSnow(map, { onToggle: () => dock.sync() });
// Before places and the catalog: a click on a hut is the hut's, not the summit's or the line's under it.
const huts = createHuts(map, {
  open: (p, options) => void places.open(p, options),
  close: () => view === 'place' && $('#place-back').click(),
  busy: () => ['plan', 'fly', 'ideas', 'outing'].includes(view),
  onToggle: () => dock.sync(),
});
// Before places and the catalog too: a past avalanche's dot on a summit or a line opens the dot.
const past = createPastAvalanches(map);
const resorts = createResorts(map, {
  open: (p) => void places.open(p),
  busy: () => ['plan', 'fly', 'ideas', 'outing'].includes(view),
});
const places = createPlaces(map, {
  navigate: (v) => navigate(v),
  planTo: (place) => ways.goTo(place),
  showPhotos: (list, i) => dock.photos?.open(list, i),
  wanted: () => wanted(),
  activities: () => ({ chips: everySport(), picked: prefs.sports?.length === 1 ? (prefs.sports[0] ?? null) : null }),
  spotlight: (docs) => catalog.spotlight(docs),
});
const avalanche = createAvalanche(map, {
  onToggle: () => {
    slopeDanger.sync();
    dock.sync();
    past.follow(avalanche.on);
  },
});
const slopeDanger = createSlopeDanger(map, avalanche);
createTopo(map);
createSafety(map, { showSlope: () => dock.setSlope(true) });
createWildlifeZones(map);
createFeedback();
createAssistant(map, { card });
// Before the Beta and review sheets, which take ?roadmap and ?review off the address: a link to them is not a
// first visit's guide.
createWelcome(SPORTS.map((c) => ({ id: c.id, label: c.label, color: activityColor(c.acts[0]) })));
createBoard();
createReview(places);

let view: View = 'explore';
/** Parapente on: Explore is the take-offs and the wind (the fly view) in place of the itineraries. */
let flying = false;
const home = (): View => (flying ? 'fly' : 'explore');
let previous: View = 'explore';
/** The tab a place's page was opened from: Back from a crag tapped in Plan returns to Plan. */
let placeFrom: View = 'explore';
const catalog = createCatalog(map, {
  profile,
  planner,
  toProject: (line) => project.add(line),
  places,
  showPhotos: (list, i) => dock.photos?.open(list, i),
  // In Fly a tap on the map reads the wind there, in Ideas it moves the circle: neither draws the itineraries
  // (noLines below).
  taken: () => (view === 'plan' ? ways.tapHint() : null),
  photoAt: (pt) => !!dock.photos?.hit(pt),
  wish: (q) => wishRow(q),
  flyingSites: (q) => fly.find(q),
  navigate: (v, opts) => navigate(v, opts),
  // Plan's editor, empty, with the form to send what is drawn there.
  propose: (route) => {
    planner.clear();
    navigate('plan', { keepSelection: true });
    ways.edit();
    proposal.start(route);
  },
  filters: () => ({
    act: chip().acts.join(','),
    routes: prefs.routes,
    outings: prefs.outings,
    tracks: climbing(),
    since:
      prefs.period === '30' ? isoDaysAgo(30) : prefs.period === 'season' ? seasonStart(prefs.season, new Date()) : '',
    recentSince: isoDaysAgo(30),
    recentDays: 30,
    doc: docQuery(prefs.filters, scale()),
    crag: cragQuery(prefs.filters, scale()),
  }),
});
const saved = createSaved({
  open: (p) => void (p.kind === 'place' ? places.open({ source: p.source, id: p.id }) : catalog.open(p)),
});
createMe({ open: (d) => void catalog.open(d) });
const offline = createOfflineAreas(map);
const project = createProject(map, {
  open: (doc) => void catalog.open(doc),
  onShown: () => dock.drawLines(),
});
const outings = createOutings(map, {
  navigate: (v) => navigate(v),
  open: (doc) => void catalog.open(doc),
});
const dock = createDock(map, {
  prefs,
  save: savePrefs,
  chip,
  planning: () => view === 'plan',
  // Saved, while the project is on the map: its lines are the ones to read, the catalogue's step out.
  noLines: () => view === 'ideas' || view === 'fly' || view === 'outing' || (view === 'saved' && project.shown),
  // On a phone the sheet folds: the tool's card and what it draws take the map's room.
  toolOn: () => panel.sheet('peek'),
  draw: () => {
    navigate('plan');
    // A line already in the editor stays as it is: the tool only brings it back.
    if ($('#plan-editor').hidden) ways.edit();
  },
  huts,
  avalanche,
  fly: {
    get on() {
      return fly.on;
    },
    toggle: () => (fly.on ? stopFlying() : startFlying()),
  },
  snow,
});
const filters = createFilters({ prefs, save: savePrefs, chip, onChange: refresh });

const climbing = (): boolean => climbingOnly(chip().acts);

// ---- Views and tabs ----

function navigate(
  next: View,
  { keepSelection = false, keepClosed = false }: { keepSelection?: boolean; keepClosed?: boolean } = {},
): void {
  // A panel slid off for the map alone comes back to show what was asked, a second page of the same view too. A map
  // tool's own view (keepClosed) leaves it off, as it leaves a phone's sheet folded.
  if (!keepClosed) panel.setClosed(false);
  if (next === view) return;
  // On a phone the open filters are the whole sheet, and their button is Explore's alone.
  if (next !== 'explore' && onPhone()) filters.close();
  if (view === 'detail' && !keepSelection) catalog.close();
  if ((next === 'detail') !== (view === 'detail')) makeWay(next === 'detail');
  // A place stays pinned while one of its itineraries is open: Back returns to it.
  if (next !== 'place' && next !== 'detail') {
    places.close();
    panel.setFull(false); // full screen is for reading a page; the lists and tools need the map beside them
  }
  if (next === 'detail' && view !== 'detail') previous = view;
  if (next === 'place' && view !== 'detail') placeFrom = view;
  view = next;
  if (next === 'explore' || next === 'fly') flying = next === 'fly';
  document.body.dataset.view = next;
  $$('.view').forEach((s) => (s.hidden = s.dataset.view !== next));
  const tab = next === 'outing' ? 'saved' : ['ideas', 'plan', 'saved'].includes(next) ? next : 'explore';
  $$('.tabbar [data-tab]').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  searchBox.setAttribute('aria-expanded', String(next === 'search'));
  if (next !== 'search') searchBox.removeAttribute('aria-activedescendant');
  ideas.setActive(next === 'ideas');
  fly.setActive(next === 'fly', { keepWind: ['search', 'place', 'detail'].includes(next) });
  dock.drawLines();
  ways.setActive(next === 'plan'); // after Fly, which lets go of the cursor: Plan's crosshair says a tap is its own
  if (next === 'explore') {
    catalog.refreshExplore();
    hikefly.refresh();
  }
  if (next === 'saved') {
    saved.render();
    offline.render();
    planner.renderSaved();
    outings.render();
  }
  if (next !== 'plan' && next !== 'detail') profile.hide();
  $('.views').scrollTop = 0;
  // A page opens half way up a phone's sheet, the map above framing what it is about.
  if (reading() || next === 'hikefly' || next === 'outing') panel.sheet('half');
  else panel.expand();
  // Last: the project frames its lines clear of the phone's sheet, at the height the sheet was just given.
  project.setActive(next === 'saved');
  outings.setActive(next === 'outing');
}

$$('[data-tab]').forEach((b) =>
  b.addEventListener('click', () => {
    // With Parapente on, Explore is its take-offs.
    const tab = b.dataset.tab === 'explore' ? home() : (b.dataset.tab as View);
    if (tab === 'explore' || tab === 'fly') searchBox.value = '';
    if (tab === 'fly' && view === 'fly') fly.back(); // where to fly, from the Parapente card: back to the list
    navigate(tab);
    panel.expand(); // the tab already open, on a folded sheet
  }),
);
$('#detail-back').addEventListener('click', () =>
  navigate(
    previous === 'place' ? 'place' : searchBox.value.trim() ? 'search' : previous === 'detail' ? home() : previous,
  ),
);
$('#place-back').addEventListener('click', () =>
  navigate(searchBox.value.trim() ? 'search' : placeFrom === 'plan' ? 'plan' : home()),
);
$('#hikefly-back').addEventListener('click', () => navigate(home()));
$('#outing-back').addEventListener('click', () => navigate('saved'));
// Préparer's own line: the editor, empty, waiting for a first tap on the map.
$('[data-draw]').addEventListener('click', () => ways.edit());

// ---- Search ----

let searchTimer: ReturnType<typeof setTimeout> | undefined;
searchBox.addEventListener('input', () => {
  const q = searchBox.value.trim();
  searchBox.removeAttribute('aria-activedescendant');
  clearTimeout(searchTimer);
  if (!q) return navigate(home());
  navigate('search');
  searchTimer = setTimeout(() => catalog.search(q), 200);
});
// Arrows walk the results, Enter opens the one walked to, or the first: the mountain when there is one.
searchBox.addEventListener('keydown', (e) => {
  const rows = $$('#search-results button');
  const at = rows.findIndex((r) => r.getAttribute('aria-selected') === 'true');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!rows.length) return;
    e.preventDefault();
    rows[at]?.setAttribute('aria-selected', 'false');
    const next = rows[(at + (e.key === 'ArrowDown' ? 1 : at < 0 ? 0 : -1) + rows.length) % rows.length]!;
    next.setAttribute('aria-selected', 'true');
    searchBox.setAttribute('aria-activedescendant', next.id);
    next.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    const q = searchBox.value.trim();
    if (!q) return;
    clearTimeout(searchTimer);
    const open = (): void =>
      (
        document.querySelector<HTMLElement>('#search-results [aria-selected="true"]') ??
        document.querySelector<HTMLElement>('#search-results button')
      )?.click();
    // Enter typed faster than the results come: wait for the results of what is typed now.
    if ($('#search-results').dataset.q === q) open();
    else catalog.search(q).then(open);
  }
});
document.addEventListener('keydown', (e) => {
  const active = document.activeElement;
  const typing = active instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
  if ((e.key === '/' && !typing) || (e.key === 'k' && (e.metaKey || e.ctrlKey))) {
    e.preventDefault();
    panel.setClosed(false);
    searchBox.focus();
    searchBox.select();
  } else if ((e.key === 'f' || e.key === 'F') && !typing && !e.metaKey && !e.ctrlKey && !e.altKey && reading()) {
    panel.setFull(!panel.full);
  } else if (e.key === 'Escape') {
    if (document.body.classList.contains('flying')) return;
    if (dock.close() || filters.close()) return;
    if (panel.full) return panel.setFull(false);
    if (view === 'detail') $('#detail-back').click();
    else if (view === 'place') $('#place-back').click();
    else if (view === 'outing') navigate('saved');
    else if (view === 'fly') fly.back();
    else if (view === 'plan' && (planner.cancel() || ways.back()))
      return; // a search in flight: Escape stops that first; then a way's sheet goes back to the list
    else if (view === 'search' && !searchBox.value.trim())
      navigate(home()); // the recent places: Escape closes them
    else if (typing) active.blur();
    else if (view === 'plan') navigate(home()); // out of drawing: the line stays, the Plan tab comes back to it
  }
});

// ---- Season and activities ----

// Every discipline, under the search and in the Lines menu: their mark and their name, lit once picked, with
// "Toutes" lit while none is. All of them, whatever the season: nobody should have to know it is a winter
// discipline to find it.
function renderLines(): void {
  const html = SPORTS.map(
    (c) =>
      `<button type="button" data-chip="${c.id}" style="--c:${activityColor(c.acts[0])}">${ICON[CHIP_ICON[c.id] ?? 'route']}<span>${escapeHtml(c.label)}</span></button>`,
  ).join('');
  for (const el of $$('.sports')) el.innerHTML = html;
  syncLines();
}
/** Parapente on from the map, as the other tools: on a phone the sheet folds for its card, and the card's "Où voler
 *  autour de toi" brings the take-offs up. */
function startFlying(): void {
  navigate('fly', { keepClosed: true });
  panel.sheet('peek');
}
/** Parapente off: the itineraries come back, at once on a page opened while it was on. */
function stopFlying(): void {
  flying = false;
  if (view === 'fly') navigate('explore', { keepClosed: true });
  else if (fly.on) {
    fly.setActive(false);
    dock.sync();
  }
}
const acts = $('.acts-row .sports');
// A mouse wheel turns the row sideways: a laptop's panel has no room for every activity at once.
acts.addEventListener(
  'wheel',
  (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    acts.scrollLeft += e.deltaY;
    e.preventDefault();
  },
  { passive: false },
);
function syncLines(): void {
  const shown = new Set(CHIPS[prefs.season].map((c) => c.id));
  $$('.sports [data-chip]').forEach((b) => {
    const id = b.dataset.chip ?? '';
    const on = shown.has(id) && !!prefs.sports?.includes(id);
    b.setAttribute('aria-pressed', String(on));
    b.title = `${on ? 'Retirer' : prefs.sports && shown.has(id) ? 'Ajouter' : 'Ne montrer que'} ${b.textContent ?? ''}`;
  });
  $$('[data-sports-all]').forEach((b) => b.setAttribute('aria-pressed', String(!prefs.sports)));
  // The row under the search scrolls: with none of what the map keeps in sight, the first of it is brought there.
  const lit = [...acts.querySelectorAll<HTMLElement>('[aria-pressed="true"]')];
  const seen = (b: HTMLElement): boolean =>
    b.offsetLeft >= acts.scrollLeft && b.offsetLeft + b.offsetWidth <= acts.scrollLeft + acts.clientWidth;
  if (lit[0] && !lit.some(seen)) acts.scrollLeft = lit[0].offsetLeft;
  const c = chip();
  $('#explore-acts').textContent = c.id === 'all' ? 'Toutes les activités' : c.label;
  filters.render();
  dock.sync();
}
function setSports(ids: string[] | null): void {
  prefs.sports = ids;
  savePrefs();
  syncLines();
  dock.drawLines();
  refresh();
}
// Filter chips as on most maps: a tap adds that discipline, a second takes it away, and none left is all of them.
document.addEventListener('click', (e) => {
  if (closest(e, '[data-sports-all]')) return setSports(null);
  const id = closest(e, '.sports [data-chip]')?.dataset.chip;
  if (!id) return;
  // An activity on foot or on skis: its itineraries, not the take-offs.
  stopFlying();
  // A discipline of the other season brings that season (its snow, its avalanche maps), with that one alone.
  if (!CHIPS[prefs.season].some((c) => c.id === id)) {
    setSeason(otherSeason());
    return setSports([id]);
  }
  const on = new Set(prefs.sports ?? []);
  if (!on.delete(id)) on.add(id);
  setSports(on.size ? [...on] : null);
});
// The welcome's first question; paragliding is the fly view.
document.addEventListener('click', (e) => {
  const id = closest(e, '[data-pick]')?.dataset.pick;
  if (!id) return;
  if (id === 'fly' || id === 'all') {
    setSports(null);
    if (id === 'fly') startFlying();
    return;
  }
  if (!CHIPS[prefs.season].some((c) => c.id === id)) setSeason(otherSeason());
  setSports([id]);
});

function setSeason(season: Season, { initial = false }: { initial?: boolean } = {}): void {
  if (!initial && prefs.season !== season) {
    prefs.sports = null;
    prefs.base = null;
  }
  prefs.season = season;
  if (!initial) prefs.seasonSince = periodOf(new Date());
  savePrefs();
  document.body.dataset.season = season;
  $$('[data-season]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.season === season)));
  renderLines();
  dock.followSeason();
  if (!initial) refresh();
}
$$('button[data-season]').forEach((b) => b.addEventListener('click', () => setSeason(b.dataset.season as Season)));

function refresh(): void {
  catalog.refreshMap();
  hikefly.refresh();
  resorts.refresh();
  if (view === 'explore') catalog.refreshExplore();
  if (view === 'search') catalog.search(searchBox.value.trim());
  places.refresh();
}

// ---- Itinerary filters ----

/** The activities a place's page lists first, and the filters its itineraries are checked against: the ones
 *  ticked in Lines, and the Explore filters. */
function wanted(): { acts: string[]; fits: (d: DocCard) => boolean } {
  const f = prefs.filters;
  const s = scale();
  const max = s && f[s.param];
  const l: Limits = { ...f, grade: s && max ? { max, values: s.values, acts: chip().acts } : null };
  return { acts: chip().acts, fits: (d) => fits(d, l) };
}

// ---- An outing asked for in words (wish.ts) ----

/** The season, activity and filters a wish asks for. It starts from no filter: only the sources chosen stay. */
function fromWish(w: Wish): { season: Season; chip: Chip; filters: DocFilters; scale: Scale | undefined } {
  const season = w.season ?? prefs.season;
  const c = w.chip
    ? (CHIPS[season].find((x) => x.id === w.chip) ?? CHIPS[season][0])
    : season === prefs.season
      ? chip()
      : CHIPS[season][0];
  const s = scaleOf(c.id);
  const filters: DocFilters = {
    ...NO_FILTERS,
    src: prefs.filters.src,
    dmin: w.dmin ?? null,
    dmax: w.dmax ?? null,
    asp: w.asp ?? [],
    line: w.line ?? null,
  };
  if (s && w.level && c.acts[0]) filters[s.param] = hardestWithin(s.values, c.acts[0], w.level);
  return { season, chip: c, filters, scale: s };
}

let wished: Wish | null = null;
// What the model on our server read in the sentences the patterns miss (/api/wish): null for a name.
const sentences = new Map<string, Wish | null>();
let sentenceTimer: ReturnType<typeof setTimeout> | undefined;
let sentencesOff = false;
/** The model's reading of `q` when it is known. When it is not, asks for it once the typing pauses, and shows
 *  the results again if `q` is still what is typed. */
function sentence(q: string): Wish | null {
  clearTimeout(sentenceTimer);
  if (sentencesOff || sentences.has(q) || q.split(/\s+/).length < 3) return sentences.get(q) ?? null;
  sentenceTimer = setTimeout(() => {
    api<Wish | null>('/api/wish', { q }, AbortSignal.timeout(8000)).then(
      (w) => {
        sentences.set(q, w);
        if (w && searchBox.value.trim() === q) void catalog.search(q);
      },
      // A server without the model: nothing more is asked of it until the page is opened again.
      () => (sentencesOff = true),
    );
  }, 700);
  return null;
}

// The first search result when the box holds a wish: what will be kept, and where.
function wishRow(q: string): string {
  const typed = readWish(q);
  wished = typed ?? sentence(q);
  if (!wished) return '';
  const { chip: c, filters, scale: s } = fromWish(wished);
  const where = wished.near ? `vers ${wished.near}` : wished.nearMe ? 'autour de toi' : 'en vue';
  const unscaled = wished.level && !s ? ' · la difficulté n’est pas filtrée pour cette activité' : '';
  return `<button type="button" class="place-hit" data-wish>${ICON.filter}<span><b>${escapeHtml(describe(c, filters, s) || 'Tous les itinéraires')}</b><small>Afficher les itinéraires ${escapeHtml(where)}${unscaled}${typed ? '' : ' · lu par une IA'}</small></span></button>`;
}

// Close enough to see the itineraries of a valley or two (Explore lists from zoom 9).
function flyNear(center: [number, number]): void {
  map.flyTo({ center, zoom: 11, pitch: 50, duration: 2400, essential: true });
}

/** Flies to where the browser says the visitor is; `unavailable` is the toast when it cannot say. */
function nearMe(unavailable: string): void {
  // A position ten minutes old will do and comes at once; with no limit, a phone that finds none says nothing.
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => flyNear([coords.longitude, coords.latitude]),
    () => toast(unavailable),
    { timeout: 10000, maximumAge: 600000 },
  );
}

async function applyWish(w: Wish): Promise<void> {
  const { season, chip: c, filters: wishFilters } = fromWish(w);
  if (season !== prefs.season) setSeason(season);
  if (w.chip) prefs.sports = c.id === 'all' ? null : [c.id];
  prefs.routes = true;
  syncLines();
  dock.drawLines();
  filters.set(wishFilters);
  searchBox.value = '';
  navigate('explore');
  if (w.nearMe) nearMe('Ta position n’est pas disponible\u00a0: les itinéraires sont ceux en vue.');
  else if (w.near) {
    const name = w.near;
    const [hit] = (await places.search(name)) ?? [];
    const osm = hit ? null : (await searchPlace(name).catch(() => []))[0];
    if (hit) flyNear([hit.lon, hit.lat]);
    else if (osm) flyNear([Number(osm.lon), Number(osm.lat)]);
    else toast(`Aucun lieu nommé «\u00a0${name}\u00a0»\u00a0: les itinéraires sont ceux en vue.`);
  } else if (map.getZoom() < 9) map.easeTo({ zoom: 10, duration: 900 });
}

document.addEventListener('click', (e) => {
  if (closest(e, '[data-wish]') && wished) void applyWish(wished);
  else if (closest(e, '[data-filters-clear]')) $('#filters-reset').click();
  else if (closest(e, '[data-near-me]')) nearMe('Ta position n’est pas disponible\u00a0: la carte reste où elle est.');
});

// ---- The map ----

// What is under the pointer: altitude, slope and the way the ground faces.
let probeAt = 0;
let probeSeq = 0;
map.on('mousemove', (e) => {
  const now = performance.now();
  if (now - probeAt < 70) return;
  probeAt = now;
  const seq = ++probeSeq;
  terrainAt([[e.lngLat.lng, e.lngLat.lat]]).then(([t]) => {
    if (seq !== probeSeq || !t || !Number.isFinite(t.e)) return;
    $('#probe').hidden = false;
    $('#probe').innerHTML =
      `<b>${fmtM(t.e)}</b><span>${formatSlope(t.slope)}</span><span>versant ${aspectLabel(t.aspect ?? '')}</span>`;
  });
});
map.on('mouseout', () => {
  probeSeq++;
  $('#probe').hidden = true;
});

// Which map cards someone folded, kept across visits: once the colours are learned, the map stays clear.
const FOLDED = 'versant.folded';
const folded = new Set(readStored<string[]>(FOLDED, []));
// The cards folded for an open line, given back as they were when it closes; folding them is not the person's choice.
const madeWay = new Set<HTMLDetailsElement>();
function makeWay(on: boolean): void {
  for (const card of $$<HTMLDetailsElement>('.tray details[id]')) {
    if (on && card.open && !card.hidden) {
      madeWay.add(card);
      card.open = false;
    } else if (!on && madeWay.has(card)) card.open = true;
  }
  if (!on) madeWay.clear();
}
for (const card of $$<HTMLDetailsElement>('.tray details[id]')) {
  // The sun's card is always there: on a phone it opens folded, one line that says the hour, the map left in sight.
  card.open = !folded.has(card.id) && !(card.id === 'sun-card' && onPhone());
  card.addEventListener('toggle', () => {
    if (!card.open && madeWay.has(card)) return;
    madeWay.delete(card);
    if (card.open) folded.delete(card.id);
    else folded.add(card.id);
    writeStored(FOLDED, [...folded]);
  });
}

$('#stop-flight').addEventListener('click', () => catalog.stopFlight());

/** A page is open in the panel: the only views that go full screen. */
function reading(): boolean {
  return view === 'detail' || view === 'place';
}
// The results need the room, and the keyboard takes half of it.
searchBox.addEventListener('focus', () => panel.sheet('full'));
// On a phone the Filters button is on the map: a folded sheet comes up with them.
$('#filters-button').addEventListener('click', () => panel.expand());
// Before a letter is typed: the places opened lately.
searchBox.addEventListener('focus', () => {
  if (view === 'explore' && !searchBox.value.trim() && places.showRecent()) navigate('search');
});

// ---- Start ----

// The panel does not wait for the map (tiles can be slow): chips, lists and stats come up at once.
tapTips();
document.body.dataset.season = prefs.season;
$$('[data-season]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.season === prefs.season)));
renderLines();
catalog.refreshExplore();
api<CatalogStats>('/api/stats')
  .then((s) => {
    $('#catalog-stats').textContent =
      `${s.routes.toLocaleString('fr-FR')} itinéraires et ${s.outings.toLocaleString('fr-FR')} sorties de ${new Intl.ListFormat('fr-FR').format(Object.entries(s.sources ?? { c2c: 1 }).flatMap(([src, n]) => (n ? [siteName(src)] : [])))}, dont ${s.lines.toLocaleString('fr-FR')} avec leur ligne pour l’instant.`;
  })
  .catch(
    () =>
      ($('#catalog-stats').textContent =
        'Le catalogue d’itinéraires n’est pas encore branché ici. La carte, ses calques, Préparer et le parapente marchent sans lui.'),
  );

const start = (): void => {
  document.body.dataset.ready = 'true';
  dock.start();
  setSeason(prefs.season, { initial: true });
  if (prefs.season !== seasonBefore)
    toast(
      prefs.season === 'winter'
        ? 'C’est l’hiver\u00a0: la carte passe en Hiver.'
        : 'C’est l’été\u00a0: la carte passe en Été.',
      { label: 'Annuler', run: () => setSeason(seasonBefore) },
    );
  fly.start();
  catalog.refreshMap();
  const doc = linked.get('doc');
  // A shared link carries the camera in its #hash; a bare ?doc= link flies to the itinerary.
  if (doc) {
    const [source, kind, id] = doc.split('/');
    if (source && kind) catalog.open({ source, kind, id: Number(id) }, { fly: !initialHash });
  }
  // An itinerary someone planned and shared: the line travels in the link itself.
  const plan = linked.get('plan');
  if (plan) {
    setUrlParams({ plan: null, name: null }); // read once: a reload or a later Share must not bring it back
    navigate('plan');
    planner.openShared(plan, linked.get('name'));
  }
  const place = linked.get('place');
  if (place && !doc) {
    const [source, id] = place.split('/');
    if (source) places.open({ source, id: Number(id) }, { fly: !initialHash });
  }
  // Someone who already let Versant see where they are opens around it, unless the link says where to look.
  if (!initialHash && !linked.toString())
    navigator.permissions
      ?.query({ name: 'geolocation' })
      .then(({ state }) => {
        if (state === 'granted') nearMe('Ta position n’est pas disponible\u00a0: voici le mont Blanc.');
      })
      .catch(() => {});
};
// The style is enough: 'load' would also wait for every visible tile, and slow servers hold it back.
map.once('style.load', start);

window.versant = { map, catalog, planner, prefs };
