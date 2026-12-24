// The line editor behind Plan (ways.ts opens it): Versant's own line between two places when nobody wrote
// one, a trip along a documented line with Versant drawing on where it stops, or a line from a file, a link or
// the catalogue. Points are added by clicking the map or by typing a summit, a hut or a village; each leg is
// drawn the way the activity moves (routing.ts): along trails, across the terrain or straight. The trip reads
// as its legs, from the drive to the last stop. Points drag, stops reorder, the line bends where it is
// clicked, everything undoes. GPX in and out, saved on this device.
import {
  aspectLabel,
  toGPX,
  parseTrace,
  formatDuration,
  formatSlope,
  haversine,
  lineLength,
  cruxes,
  steepLength,
  decodeLine,
  disciplineOf,
  driveLinks,
} from './geo.ts';
import type { Coord, Crux, Discipline, LngLat, ProfileSample, TracePoint } from './geo.ts';
import {
  addStop,
  bend,
  fixedRoute,
  followAgain,
  followLine,
  leaveLine,
  linkText,
  offPathLength,
  pieces,
  reorder,
  reversed,
  routeParts,
  samePoint,
  stretch,
} from './route.ts';
import type { Drive, Followed, Route, Segment } from './route.ts';
import { terrainAt } from './terrain.ts';
import { tidyTrack } from './track.ts';
import { flyAlong } from './flyover.ts';
import { findPlaces } from './sites/versant.ts';
import { driveBetween } from './sites/osrm.ts';
import { placeSearch } from './place-search.ts';
import { DISCIPLINES, MODES, otherWays, routeLeg } from './routing.ts';
import type { DisciplineInfo, LegOptions, Mode } from './routing.ts';
import { showBrief, terrainOf } from './safety.ts';
import { EMPTY, geojsonSource } from './map.ts';
import { analyse, legFigures } from './profile.ts';
import type { LegFigures, Profile, ProfileStats } from './profile.ts';
import type { Place } from './types.ts';
import { WAY_COLORS } from './ways.ts';
import {
  $,
  $$,
  closest,
  toast,
  escapeHtml,
  fitPadding,
  fmtKm,
  fmtM,
  ICON,
  onPhone,
  readStored,
  share,
  sourceBadge,
  tapBox,
  writeStored,
} from './ui.ts';
import type { GeoJSONSource, Map as MapLibreMap, MapGeoJSONFeature, Marker } from 'maplibre-gl';
import { followInApp, shareable } from './sites/phone.ts';
import { createPrint } from './print.ts';
import type { ProjectLine } from './project.ts';

/** A route saved on this device (localStorage). */
interface SavedRoute {
  id: string;
  name: string;
  activity: Discipline;
  /** Absent on some routes kept on this device: their points have no names. */
  route: Omit<Route, 'names'> & { names?: Route['names'] };
  distance: number;
  gain: number;
  /** Milliseconds since 1970. */
  savedAt: number;
}

/** What the planner remembers between visits (localStorage): the activity, how each one draws its legs,
 *  the steepest terrain allowed (degrees), the hardest path on foot (Swiss hiking scale) and where the car
 *  leaves from. */
interface PlanPrefs {
  discipline: Discipline;
  modes: Partial<Record<Discipline, Mode>>;
  limit: number;
  sac: number;
  driveFrom?: PlanPoint;
}

/** One of the ways found between the two ends of a leg, with what it adds up to on its own. */
interface Way {
  seg: Segment;
  stats: ProfileStats;
}

/** What the app gives the planner: the activity to start with when none is remembered, and what to do
 *  when a saved itinerary is opened. */
export interface PlannerOptions {
  defaultDiscipline: () => Discipline;
  onOpenSaved: () => void;
  /** A line was opened to be edited: from a file, a shared link, the catalogue or the saved ones. */
  onEdit: () => void;
  /** Another activity was picked. */
  onSport: () => void;
  /** Where the line starts and ends, each time it is drawn again; null without two points. */
  onEnds: (from: PlanPoint | null, to: PlanPoint | null) => void;
  /** A saved line is put in the project of the Saved tab. */
  toProject: (line: ProjectLine) => void;
  /** An imported file was recorded, not drawn: it can be an outing (outings.ts). */
  toOuting: (name: string, segments: TracePoint[][]) => void;
}

/** A point of a plan by where it is and what it is called, when it has a name. */
export interface PlanPoint {
  at: LngLat;
  name: string | null;
}

/** The itinerary planner, as the rest of the app drives it. */
export interface Planner {
  /** Editing on or off: map clicks add points only while it is on. */
  setActive(on: boolean): void;
  /** The activity the plan is for. */
  discipline(): Discipline;
  /** Its own line from one place to the other, drawn the way the activity moves. */
  guess(from: PlanPoint, to: PlanPoint): void;
  /** A trip along a documented line between two ends (a null end is the line's own), the way to an end it
   *  stops short of drawn by Versant. */
  follow(parts: readonly LngLat[][], from: PlanPoint | null, to: PlanPoint | null, line: Followed): void;
  /** Forgets the line. */
  clear(): void;
  /** The line as it is drawn now, in parts. */
  line(): LngLat[][];
  /** Where the car leaves from, from now on: kept between visits, like a start typed in the drive box, unless
   *  it is where the person is now (`keep` false). */
  setDriveFrom(point: PlanPoint, keep?: boolean): void;
  /** Gives up the search in flight; true when there was one. */
  cancel(): boolean;
  /** An itinerary from a file or from the catalogue, to edit. */
  load(parts: readonly (readonly Coord[])[], title?: string | null, activity?: string): void;
  /** The `plan` parameter of a shared link. */
  openShared(param: string, title?: string | null): void;
  exportGpx(parts: readonly (readonly Coord[])[], title: string): Promise<void>;
  /** Hands the line to the iPhone app's Record tab, ready to start; nothing outside the app. `ref` as in
   *  `followInApp`. */
  goThere(parts: readonly (readonly Coord[])[], title: string, ref: string): Promise<void>;
  /** A map of the line at 1:25 000 or 1:50 000 on A4, to print. */
  print(parts: readonly (readonly Coord[])[], title: string, activity?: string): void;
  renderSaved(): void;
}

const STORE = 'versant.itineraries';
const PREFS = 'versant.plan';
const LIMITS = [30, 35, 40];
// The Swiss hiking scale, what each grade asks: the hardest path a hike or a run may take.
const SAC: Record<number, string> = {
  2: 'T2, randonnée en montagne\u00a0: un sentier balisé, raide par endroits',
  3: 'T3, randonnée en montagne exigeante\u00a0: des passages exposés, parfois une chaîne ou une main sur le rocher',
  4: 'T4, randonnée alpine\u00a0: le sentier n’est pas toujours là, il faut les mains, exposé',
  5: 'T5, randonnée alpine exigeante\u00a0: de l’escalade facile, souvent sans sentier',
  6: 'T6, randonnée alpine difficile\u00a0: de l’escalade jusqu’au II, très exposé',
};
const TAP = matchMedia('(hover: none)').matches ? 'Appuie' : 'Clique';
const GRIP =
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>';
/** True for an activity the planner draws for: what a link, a file or the catalogue names may be another. */
const isDiscipline = (id: string | undefined): id is Discipline => id != null && Object.hasOwn(DISCIPLINES, id);

export function createPlanner(
  map: MapLibreMap,
  profile: Profile,
  { defaultDiscipline, onOpenSaved, onEdit, onSport, onEnds, toProject, toOuting }: PlannerOptions,
): Planner {
  let route: Route = { waypoints: [], names: [], segments: [] };
  let active = false;
  let markers: Marker[] = [];
  let busy = 0;
  let queue: Promise<void> = Promise.resolve();
  const past: Route[] = [];
  const future: Route[] = [];
  const name = $<HTMLInputElement>('#route-name');

  const stored = readStored<Partial<PlanPrefs>>(PREFS, {});
  const prefs: PlanPrefs = {
    limit: 30,
    sac: 3,
    ...stored,
    // Straight is for one stretch, not a habit: kept, it would turn every later line into a ruler line.
    modes: Object.fromEntries(Object.entries(stored.modes ?? {}).filter(([, m]) => m !== 'straight')),
    // None is kept on a first visit, and a kept one may name an activity the planner does not draw.
    discipline: isDiscipline(stored.discipline) ? stored.discipline : defaultDiscipline(),
  };
  const savePrefs = (): void => {
    writeStored(PREFS, prefs);
  };
  const sport = (): DisciplineInfo => DISCIPLINES[prefs.discipline];
  const mode = (): Mode => {
    const m = prefs.modes[prefs.discipline];
    return m && sport().modes.includes(m) ? m : sport().modes[0]!;
  };
  const onFoot = (): boolean => prefs.discipline === 'hike' || prefs.discipline === 'run';
  const drawing = (): LegOptions => ({
    discipline: prefs.discipline,
    mode: mode(),
    limit: sport().limit ? prefs.limit : undefined,
    sac: onFoot() ? prefs.sac : undefined,
  });

  // One change at a time, in the order asked: a leg may take seconds to find.
  const enqueue = (fn: () => void | Promise<void>): Promise<void> => {
    busy++;
    banner();
    queue = queue
      .then(fn)
      .catch((err: unknown) => toast(err instanceof Error ? err.message : String(err)))
      .finally(() => {
        busy--;
        banner();
      });
    return queue;
  };
  // Escape, or a tap on the banner, while a leg is being found: that search and the changes waiting behind
  // it are given up, and the route stays as it was. True when there was something to give up.
  const STOPPED = new Error('stopped');
  let epoch = 0;
  let giveUp = (): void => {};
  function cancel(): boolean {
    if (!busy) return false;
    epoch++;
    giveUp();
    return true;
  }
  // A change that can be undone: the route as it was goes on the pile first.
  const change = (fn: () => void | Promise<void>): Promise<void> => {
    const asked = epoch;
    return enqueue(async () => {
      if (asked !== epoch) return; // asked before the search ahead of it was given up
      past.push(structuredClone(route));
      if (past.length > 60) past.shift();
      let failed: unknown;
      try {
        await fn();
        future.length = 0;
      } catch (err) {
        route = past.pop()!; // half a change is no change (pushed just above)
        failed = err;
      }
      await render();
      if (failed && failed !== STOPPED) throw failed;
    });
  };

  async function leg(a: LngLat, b: LngLat, how: LegOptions = drawing()): Promise<Segment> {
    // shortcut: a search given up still runs to its end unseen (request, worker), only its answer is dropped; pass an AbortSignal down routeLeg if those ever pile up.
    const r = await Promise.race([
      routeLeg(a, b, how),
      new Promise<never>((_, no) => {
        giveUp = () => no(STOPPED);
      }),
    ]);
    if (r.note) toast(r.note);
    const seg: Segment = { coords: r.coords, off: r.off, fixed: false, mode: how.mode };
    lookForWays(seg, a, b, how);
    return seg;
  }
  // The same leg again after one of its ends moved: drawn as it was first drawn, for today's activity. A
  // documented line it followed stays with it, to follow again.
  async function again(seg: Segment, a: LngLat, b: LngLat): Promise<Segment> {
    const was = seg.line ? { coords: seg.coords, line: seg.line } : seg.was;
    const drawn = await leg(a, b, { ...drawing(), mode: seg.mode ?? mode() });
    return { ...drawn, ...(seg.gap && { gap: true }), ...(was && { was }) };
  }
  /** The legs a change left for Versant, drawn in turn. */
  async function drawLegs(legs: readonly number[]): Promise<void> {
    for (const k of legs) {
      const [seg, a, b] = [route.segments[k], route.waypoints[k], route.waypoints[k + 1]];
      if (seg && a && b) route.segments[k] = await again(seg, a, b);
    }
  }

  // ---- Other ways for the leg drawn last ----

  // The leg is on the map first; its other ways come a few seconds later, each measured like the route.
  let ways: Way[] = [];
  let lookingFor: Segment | null = null;
  let hovered = -1;
  function lookForWays(seg: Segment, a: LngLat, b: LngLat, how: LegOptions): void {
    ways = [];
    hovered = -1;
    lookingFor = how.mode === 'straight' ? null : seg;
    if (!lookingFor) return;
    otherWays(a, b, how)
      .then((legs) =>
        legs.length
          ? Promise.all(
              [seg, ...legs.map((l): Segment => ({ coords: l.coords, off: l.off, fixed: false, mode: 'trail' }))].map(
                async (s) => ({ seg: s, stats: (await analyse([s.coords], how.discipline))?.stats }),
              ),
            )
          : [],
      )
      .then((found) => {
        if (lookingFor !== seg) return; // a newer leg asked since
        ways = found.filter((w): w is Way => !!w.stats);
        lookingFor = null;
        renderWays();
      })
      .catch(() => {
        if (lookingFor === seg) lookingFor = null;
        renderWays();
      });
  }

  const sameLine = (a: Segment, b: Segment): boolean =>
    a.coords.length === b.coords.length &&
    a.coords.every((p, i) => {
      const q = b.coords[i];
      return !!q && samePoint(p, q);
    });
  // Where the leg the ways are for sits in the route now, and which way it follows: an undo or another
  // change may have taken it out (-1).
  function wayLeg(): { at: number; chosen: number } {
    for (const [at, s] of route.segments.entries()) {
      const chosen = ways.findIndex((w) => sameLine(w.seg, s));
      if (chosen >= 0) return { at, chosen };
    }
    return { at: -1, chosen: -1 };
  }

  // The way drawn is in the route's own colour; each other one has its own, on its button and on the map.
  const wayColor = (i: number): string => WAY_COLORS[i % WAY_COLORS.length] ?? '';
  function drawWays(): void {
    const { at, chosen } = wayLeg();
    geojsonSource(map, 'route-ways').setData({
      type: 'FeatureCollection',
      features:
        active && at >= 0
          ? ways.flatMap((w, i) =>
              i === chosen
                ? []
                : [
                    {
                      type: 'Feature',
                      properties: { way: i, hover: i === hovered, color: wayColor(i) },
                      geometry: { type: 'LineString', coordinates: w.seg.coords },
                    },
                  ],
            )
          : [],
    });
  }

  function renderWays(): void {
    drawWays();
    const { at, chosen } = wayLeg();
    const el = $('#plan-ways');
    const asked = lookingFor;
    const looking = !!asked && route.segments.some((s) => sameLine(s, asked));
    el.hidden = !looking && (at < 0 || ways.length < 2);
    if (el.hidden) return;
    if (looking) {
      el.innerHTML = '<p class="plan-note">Recherche d’autres options…</p>';
      return;
    }
    const n = route.waypoints.length;
    const quickest = Math.min(...ways.map((w) => w.stats.hours));
    const between = n > 2 ? `\u00a0: ${escapeHtml(pointName(at, n))} → ${escapeHtml(pointName(at + 1, n))}` : '';
    // On snow the line across the terrain and the summer paths are not the same kind of way: say which is which.
    const mixed = ways.some((w) => w.seg.mode !== ways[0]?.seg.mode);
    const kind = (w: Way): string =>
      !mixed ? '' : w.seg.mode === 'terrain' ? ', à travers le terrain' : ', par les sentiers';
    el.innerHTML = `<h4>${ways.length} options${between}</h4>${ways
      .map(
        (
          w,
          i,
        ) => `<button type="button" data-way="${i}" aria-pressed="${i === chosen}"${i === chosen ? '' : ` style="--way:${wayColor(i)}"`}>
        <b>Option ${i + 1}${kind(w)}${w.stats.hours === quickest ? ' <em>la plus rapide</em>' : ''}</b>
        <span>${fmtKm(w.stats.distance)} · ↑ ${fmtM(w.stats.gain)} · ≈ ${formatDuration(w.stats.hours)}</span>
      </button>`,
      )
      .join('')}`;
  }

  function chooseWay(i: number): void {
    const w = ways[i];
    if (!w) return;
    change(() => {
      const { at } = wayLeg();
      const was = route.segments[at]?.was;
      if (at >= 0) route.segments[at] = { ...structuredClone(w.seg), ...(was && { was }) };
    });
  }
  $('#plan-ways').addEventListener('click', (e) => chooseWay(Number(closest(e, '[data-way]')?.dataset.way)));
  // A way named in the list stands out on the map.
  $('#plan-ways').addEventListener('pointerover', (e) => {
    const i = Number(closest(e, '[data-way]')?.dataset.way ?? -1);
    if (i !== hovered) {
      hovered = i;
      drawWays();
    }
  });
  $('#plan-ways').addEventListener('pointerleave', () => {
    hovered = -1;
    drawWays();
  });

  const parts = (): LngLat[][] => routeParts(route);

  // ---- The map ----

  // A lone point is the start, unless it was picked as the place to go.
  const role = (i: number, n: number): 'start' | 'end' | '' =>
    i === n - 1 && (n > 1 || route.toward) ? 'end' : i === 0 ? 'start' : '';
  const label = (i: number, n: number): string => ({ start: 'A', end: 'B', '': String(i + 1) })[role(i, n)];
  const pointName = (i: number, n: number): string =>
    route.names[i] ??
    (route.segments[i - 1]?.line
      ? 'Là où s’arrête la ligne'
      : route.segments[i]?.line
        ? 'Là où commence la ligne'
        : { start: 'Départ', end: 'Arrivée', '': `Point ${i + 1}` }[role(i, n)]);

  function renderMarkers(): void {
    markers.forEach((m) => m.remove());
    if (!active) {
      markers = [];
      return;
    }
    const n = route.waypoints.length;
    markers = route.waypoints.map((p, i) => {
      const el = document.createElement('div');
      el.className = `plan-wp ${role(i, n)}`;
      el.textContent = label(i, n);
      el.title = `${pointName(i, n)}\u00a0: fais glisser pour déplacer`;
      el.addEventListener('click', (e) => e.stopPropagation());
      // Handles stay plain to see: MapLibre would fade one it believes is behind a ridge, and it is often wrong.
      const marker = new maplibregl.Marker({ element: el, draggable: true, opacityWhenCovered: '1' })
        .setLngLat(p)
        .addTo(map);
      marker.on('dragstart', () => ghost(null));
      marker.on('dragend', () => change(() => move(i, marker.getLngLat().toArray())));
      return marker;
    });
  }

  // What to do next, said on the map itself: nobody reads a paragraph in a side panel.
  // A live region: only its text changes. Out of editing the words are Plan's own (ways.ts).
  function banner(): void {
    if (!active) return;
    const el = $('#plan-banner');
    const n = route.waypoints.length;
    el.classList.toggle('busy', busy > 0);
    el.textContent =
      busy > 0
        ? `Calcul du tracé… ${TAP === 'Appuie' ? 'appuie ici' : 'Échap'} pour arrêter`
        : n === 0
          ? `${TAP} sur la carte pour placer ton départ`
          : n === 1
            ? `${TAP} là où tu ${route.toward ? 'pars' : 'vas'}`
            : `${TAP} pour aller plus loin · fais glisser un point pour le déplacer · ${TAP.toLowerCase()} sur la ligne pour la plier`;
  }
  $('#plan-banner').addEventListener('click', cancel); // clickable only while busy (plan.css)

  // A thin line from the last point to the pointer: where the next click would take the itinerary.
  function ghost(to: LngLat | null): void {
    const last = route.waypoints[route.waypoints.length - 1];
    map
      .getSource<GeoJSONSource>('route-ghost')
      ?.setData(
        to && last && active
          ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [last, to] } }
          : EMPTY,
      );
  }
  let ghostAt = 0;
  map.on('mousemove', (e) => {
    if (!active || performance.now() - ghostAt < 30) return;
    ghostAt = performance.now();
    ghost(e.lngLat.toArray());
  });
  map.on('mouseout', () => ghost(null));

  // ---- The panel ----

  function renderControls(): void {
    $('#plan-sport').innerHTML = Object.entries(DISCIPLINES)
      .map(
        ([id, d]) =>
          `<button type="button" data-sport="${id}" aria-pressed="${id === prefs.discipline}"><i class="dot" style="background:${d.color}"></i>${d.label}</button>`,
      )
      .join('');
    // On a phone the row scrolls: the activity in use must not be the one out of sight.
    $('#plan-sport [aria-pressed="true"]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
    $('#plan-mode').innerHTML = sport()
      .modes.map(
        (m) => `<button type="button" data-mode="${m}" aria-pressed="${m === mode()}">${MODES[m].label}</button>`,
      )
      .join('');
    $('#plan-mode-hint').textContent = MODES[mode()].hint(prefs.discipline);
    $('#plan-limit-row').hidden = !sport().limit || mode() === 'straight';
    $('#plan-limit').innerHTML = LIMITS.map(
      (l) => `<button type="button" data-limit="${l}" aria-pressed="${l === prefs.limit}">${l}°</button>`,
    ).join('');
    $('#plan-sac-row').hidden = !onFoot() || mode() !== 'trail';
    $('#plan-sac').innerHTML = Object.entries(SAC)
      .map(
        ([t, what]) =>
          `<button type="button" data-sac="${t}" aria-pressed="${Number(t) === prefs.sac}" title="${escapeHtml(what)}">T${t}</button>`,
      )
      .join('');
    if (!$('#plan-sac-row').hidden)
      $('#plan-mode-hint').textContent += ` Sentiers jusqu’à ${SAC[prefs.sac] ?? SAC[3]}.`;
  }

  const figuresText = (f: LegFigures): string =>
    `${fmtKm(f.distance)} · ↑ ${fmtM(f.gain)} · ≈ ${formatDuration(f.hours)}`;

  /** A leg as the trip tells it: what draws it, its figures, and what it can be turned into. */
  function legRow(seg: Segment, i: number, figures: LegFigures | undefined): string {
    const numbers = figures ? `<span class="plan-leg-figures">${figuresText(figures)}</span>` : '';
    if (seg.line)
      return `<li class="plan-leg line" style="--leg:${seg.line.color}"><span class="plan-leg-line"></span>
        <span class="plan-leg-body"><b>${escapeHtml(`Suis ${seg.line.title}`)}</b>
          <small>${sourceBadge(seg.line.source, true)} La ligne tracée par ses auteurs.</small>${numbers}
          <button type="button" class="pill" data-leave="${i}">Laisser Rimaye la tracer</button></span></li>`;
    if (seg.fixed)
      return `<li class="plan-leg kept"><span class="plan-leg-line"></span>
        <span class="plan-leg-body"><b>Comme sur ta ligne</b><small>Gardée telle quelle, depuis un fichier, un lien ou le catalogue.</small>${numbers}</span></li>`;
    const how =
      seg.mode === 'straight'
        ? 'Une ligne droite, là où tu l’as posée.'
        : seg.mode === 'terrain'
          ? 'Une estimation à travers le terrain\u00a0: personne n’a écrit cette partie.'
          : 'Une estimation le long des sentiers de la carte\u00a0: personne n’a écrit cette partie.';
    return `<li class="plan-leg guess"><span class="plan-leg-line"></span>
      <span class="plan-leg-body"><b>Rimaye trace cette partie</b><small>${how}</small>${numbers}
        ${seg.was ? `<button type="button" class="pill" data-follow="${i}">Revenir sur la ligne décrite</button>` : ''}</span></li>`;
  }

  /** The drive to the first stop, or the button that adds one. */
  function driveRow(): string {
    const d = route.drive;
    const from = d ? { at: d.from, name: d.name } : (here ?? prefs.driveFrom);
    const start = route.waypoints[0];
    if (!start || route.toward) return '';
    if (!from || driveFailed === driveKey(from.at, start))
      return `<li class="plan-leg drive add"><button type="button" data-drive-add>${ICON.car}<span>${from ? `Aucune route trouvée depuis ${escapeHtml(from.name ?? 'cet endroit')}\u00a0: choisis un autre point de départ` : 'Ajouter la route pour y aller'}</span></button></li>`;
    const place = escapeHtml(from.name ?? 'ta position');
    if (!d)
      return `<li class="plan-leg drive"><span class="plan-leg-icon">${ICON.car}</span><span class="plan-leg-body"><b>Recherche de la route depuis ${place}…</b></span></li>`;
    const { google, apple, waze } = driveLinks(start, d.from);
    return `<li class="plan-leg drive"><span class="plan-leg-icon">${ICON.car}</span>
      <span class="plan-leg-body"><b>En voiture depuis ${place}</b>
        <small>Routes d’OpenStreetMap, sans le trafic.</small>
        <span class="plan-leg-figures">${fmtKm(d.distance)} · ≈ ${formatDuration(d.duration / 3600)} en voiture</span>
        <span class="plan-leg-links"><a href="${escapeHtml(google)}" target="_blank" rel="noopener">Google Maps</a><a href="${escapeHtml(waze)}" target="_blank" rel="noopener">Waze</a><a href="${escapeHtml(apple)}" target="_blank" rel="noopener">Plans</a><button type="button" data-drive-add>Autre départ</button></span></span>
      <button type="button" class="icon-btn" data-drive-off aria-label="Retirer la route">${ICON.close}</button></li>`;
  }

  function renderPoints(samples?: readonly ProfileSample[]): void {
    const n = route.waypoints.length;
    const along = (i: number): number => lineLength(route.segments.slice(0, i).flatMap((s) => s.coords));
    const legs = samples?.length
      ? legFigures(
          samples,
          route.segments.map((s) => lineLength(s.coords)),
          prefs.discipline,
        )
      : [];
    const stop = (p: LngLat, i: number): string => {
      const e = samples && nearestElevation(samples, p);
      const facts = [e != null && Number.isFinite(e) && fmtM(e), i > 0 && `à ${fmtKm(along(i))} du départ`]
        .filter(Boolean)
        .join(' · ');
      const called = escapeHtml(pointName(i, n));
      return `<li class="plan-stop">${n > 1 ? `<button type="button" class="plan-drag" data-drag="${i}" aria-label="Déplacer ${called}\u00a0: fais glisser, ou utilise les flèches du clavier">${GRIP}</button>` : ''}
          <i class="plan-wp ${role(i, n)}">${label(i, n)}</i>
          <span><b>${called}</b><small>${facts}</small></span>
          <button type="button" class="icon-btn" data-remove="${i}" aria-label="Retirer ${called}">${ICON.close}</button></li>`;
    };
    const walk = profile.stats;
    const drive = route.drive;
    const total =
      drive && walk && n > 1
        ? `<li class="plan-total">Porte à porte ≈ ${formatDuration(walk.hours + drive.duration / 3600)}\u00a0: ${formatDuration(drive.duration / 3600)} de route, puis ${formatDuration(walk.hours)} sur la ligne.</li>`
        : '';
    $('#plan-points').innerHTML =
      n === 0
        ? `<li class="plan-empty"><b>${TAP} sur la carte</b> pour placer ton départ, ou écris un lieu juste en dessous. Puis le point suivant, et le suivant\u00a0: la ligne suit.</li>`
        : driveRow() +
          route.waypoints
            .map((p, i) => stop(p, i) + (route.segments[i] ? legRow(route.segments[i], i, legs[i]) : ''))
            .join('') +
          total;
    $<HTMLInputElement>('#plan-search').placeholder =
      n === 0 || route.toward
        ? 'Départ\u00a0: un sommet, un refuge, un village…'
        : n === 1
          ? 'Ajoute un sommet, un refuge, un village…'
          : 'Ajoute une étape\u00a0: un refuge, un col, un sommet…';
    // A tool shows once it can act: an empty plan is the map and one search box.
    $('#undo').hidden = !past.length;
    $('#redo').hidden = !future.length;
    $('#reverse').hidden = n === 0;
    $('#clear').hidden = n === 0;
    $('#back').hidden = n < 2;
    $('#fly-plan').hidden = n < 2;
  }

  function nearestElevation(samples: readonly ProfileSample[], p: Coord): number | undefined {
    let best: ProfileSample | null = null;
    let bestD = Infinity;
    for (const s of samples) {
      const d = (s.lng - p[0]) ** 2 + (s.lat - p[1]) ** 2;
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best?.e;
  }

  async function render(): Promise<void> {
    const p = parts();
    geojsonSource(map, 'route').setData({
      type: 'FeatureCollection',
      // `seg` is what a click on the line reads back, to bend that leg.
      features: pieces(route).map(({ seg, off, coords }) => ({
        type: 'Feature',
        properties: { seg, off, color: route.segments[seg]?.line?.color },
        geometry: { type: 'LineString', coordinates: coords },
      })),
    });
    renderMarkers();
    renderWays();
    banner();
    const [a, b] = [route.waypoints[0], route.waypoints.at(-1)];
    const two = a && b && a !== b;
    onEnds(
      two ? { at: a, name: route.names[0] ?? null } : null,
      two ? { at: b, name: route.names.at(-1) ?? null } : null,
    );
    void findDrive();
    $('#plan-result').hidden = !p.length;
    if (!p.length) {
      renderPoints();
      if (active) profile.hide();
      return;
    }
    const hadProfile = document.body.classList.contains('has-profile');
    const stats = await profile.show(p, { activity: prefs.discipline, title: name.value.trim() || 'Ton itinéraire' });
    renderPoints(profile.samples);
    // The profile comes up over the bottom of the map: slide the points it would cover back into view.
    if (active && !hadProfile && !onPhone()) {
      const lowest = Math.max(...route.waypoints.map((w) => map.project(w).y));
      const free = map.getCanvas().clientHeight - 250;
      if (lowest > free) map.panBy([0, Math.min(220, lowest - free + 40)], { duration: 500 });
    }
    if (stats) {
      const offTrail = offPathLength(route);
      const rows = (list: readonly (readonly [string, string] | false)[]): string =>
        list
          .filter((row) => !!row)
          .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
          .join('');
      // The three numbers a day is planned on; the rest is one tap away.
      $('#plan-stats').innerHTML = rows([
        ['Distance', fmtKm(stats.distance)],
        ['Dénivelé', fmtM(stats.gain)],
        ['Horaire', `≈ ${formatDuration(stats.hours)}`],
      ]);
      $('#plan-more-stats').innerHTML = rows([
        ['Dénivelé négatif', fmtM(stats.loss)],
        ['Altitude max', fmtM(stats.max)],
        ['Pente la plus raide', formatSlope(stats.steepest)],
        offTrail > 50 && ['Hors sentier', fmtKm(offTrail)],
      ]);
      // On snow, what matters is how much of the line crosses terrain steeper than the limit chosen.
      const s = profile.samples;
      const over = sport().limit ? steepLength(s, prefs.limit) : 0;
      $('#plan-warning').hidden = over < 30;
      $('#plan-warning').textContent =
        `Sur ${fmtKm(over)}, cette ligne traverse des pentes à plus de ${prefs.limit}°\u00a0: elles sont colorées sur le profil, et sur la carte avec le bouton Pente.`;
      // And where: the steepest stretches, in the order they come, each a click away.
      steep = sport().limit ? cruxes(s, prefs.limit).sort((a, b) => a.from - b.from) : [];
      $('#plan-cruxes').hidden = !steep.length;
      $('#plan-cruxes').innerHTML = `<h4>Passages les plus raides</h4>${steep
        .map(
          (c, i) => `<button type="button" data-crux="${i}">
        <b>${Math.round(c.slope)}°</b>
        <span>${fmtKm(c.to - c.from)} à ${fmtM(c.e)} d’altitude${c.aspect ? `, orientation ${aspectLabel(c.aspect)}` : ''}<small>à ${fmtKm(c.from)} du départ · voir</small></span>
      </button>`,
        )
        .join('')}`;
      showBrief(
        $('#plan-safety'),
        { activities: [prefs.discipline], lat: s[0]?.lat, lon: s[0]?.lng },
        terrainOf(s, stats),
        'Sécurité sur cette ligne',
      );
    }
  }

  // The brief opens on its verdict and what to watch out for; weather, kit and the rest wait for this.
  $('#plan-safety-more').addEventListener('click', (e) => {
    const open = !$('#plan-safety').classList.toggle('folded');
    (e.currentTarget as HTMLElement).setAttribute('aria-expanded', String(open));
  });

  // A steep passage, seen from close and from the side; a dot marks it for a few seconds.
  let steep: Crux[] = [];
  let cruxDot: Marker | null = null;
  $('#plan-cruxes').addEventListener('click', (e) => {
    const c = steep[Number(closest(e, '[data-crux]')?.dataset.crux)];
    if (!c) return;
    map.flyTo({ center: [c.lng, c.lat], zoom: 15.3, pitch: 68, duration: 1800 });
    cruxDot?.remove();
    const el = document.createElement('div');
    el.className = 'hover-dot';
    const dot = (cruxDot = new maplibregl.Marker({ element: el, opacityWhenCovered: '1' })
      .setLngLat([c.lng, c.lat])
      .addTo(map));
    setTimeout(() => dot.remove(), 9000);
  });

  // ---- Changes ----

  async function add(p: LngLat, title?: string): Promise<void> {
    const w = route.waypoints;
    const goal = route.toward ? w[0] : undefined;
    if (goal) {
      // The place to go was picked first: it stays the end, and this point is where the way starts.
      route.segments.unshift(await leg(p, goal));
      w.unshift(p);
      route.names.unshift(title ?? null);
    } else {
      const last = w.at(-1);
      if (last) route.segments.push(await leg(last, p));
      w.push(p);
      route.names.push(title ?? null);
    }
    route.toward = false;
    if (!title) nameAfterPlace(p);
  }

  // A clicked point takes the name of the summit, hut or car park it is on, when the index knows one.
  function nameAfterPlace(p: LngLat): void {
    findPlaces({ lon: p[0], lat: p[1], limit: 1 })
      .then(([place]) => {
        const i = route.waypoints.findIndex((w) => samePoint(w, p));
        if (!place || i < 0 || route.names[i]) return;
        const d = haversine(p, [place.lon, place.lat]);
        if (d > 400) return;
        route.names[i] = d < 120 ? place.name : `${place.name} (tout près)`;
        renderPoints(profile.samples);
      })
      .catch(() => {});
  }

  async function move(i: number, p: LngLat): Promise<void> {
    const { waypoints: w, segments: s } = route;
    w[i] = p;
    route.names[i] = null;
    const prev = s[i - 1];
    const next = s[i];
    if (prev)
      s[i - 1] = prev.fixed ? { ...prev, coords: [...prev.coords.slice(0, -1), p] } : await again(prev, w[i - 1]!, p);
    // A part after a gap starts where its own data starts, so moving the previous part's end leaves it alone.
    if (next && !next.gap)
      s[i] = next.fixed ? { ...next, coords: [p, ...next.coords.slice(1)] } : await again(next, p, w[i + 1]!);
    nameAfterPlace(p);
  }

  async function remove(i: number): Promise<void> {
    const { waypoints: w, segments: s } = route;
    const before = w[i - 1];
    const after = w[i + 1];
    const joined = s[i - 1];
    if (before && after && joined) s.splice(i - 1, 2, await again(joined, before, after));
    else s.splice(i === 0 ? 0 : i - 1, 1);
    if (s[0]) s[0].gap = false;
    w.splice(i, 1);
    route.names.splice(i, 1);
  }

  function fit(): void {
    const coords = parts().flat();
    if (coords.length < 2) return;
    const b = coords.reduce((acc, c) => acc.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
    map.fitBounds(b, { padding: fitPadding(), duration: 1400, pitch: 55 });
  }

  let flightEndedAt = 0;
  map.on('click', (e) => {
    if (!active || e.defaultPrevented) return;
    if (performance.now() - flightEndedAt < 600) return; // this click only stopped the fly-over
    const near = (layer: string): MapGeoJSONFeature | undefined =>
      map.getLayer(layer) ? map.queryRenderedFeatures(tapBox(e.point, 8), { layers: [layer] })[0] : undefined;
    const p = e.lngLat.toArray();
    const hit = near('route-casing');
    const way = !hit && near('route-ways');
    if (hit) change(() => bend(route, Number(hit.properties.seg), p));
    else if (way) chooseWay(Number(way.properties.way));
    else change(() => add(p));
  });

  const step = (from: Route[], to: Route[]): Promise<void> =>
    enqueue(() => {
      const back = from.pop();
      if (!back) return;
      to.push(structuredClone(route));
      route = back;
      return render();
    });
  $('#undo').addEventListener('click', () => step(past, future));
  $('#redo').addEventListener('click', () => step(future, past));
  $('#reverse').addEventListener('click', () =>
    change(() => {
      route = reversed(route);
    }),
  );
  // Back the way you came: the same legs, the other way, after the last point.
  $('#back').addEventListener('click', () =>
    change(() => {
      const home = reversed(structuredClone(route));
      route.waypoints.push(...home.waypoints.slice(1));
      route.names.push(...home.names.slice(1));
      route.segments.push(...home.segments.map((s, k) => (k === 0 ? { ...s, gap: false } : s)));
    }),
  );
  const clear = (): void =>
    void change(() => {
      route = { waypoints: [], names: [], segments: [] };
      name.value = '';
    });
  $('#clear').addEventListener('click', clear);
  function guess(from: PlanPoint, to: PlanPoint): void {
    change(async () => {
      route = { waypoints: [], names: [], segments: [] };
      name.value = '';
      await add(from.at, from.name ?? undefined);
      await add(to.at, to.name ?? undefined);
    }).then(fit);
  }
  function follow(p: readonly LngLat[][], from: PlanPoint | null, to: PlanPoint | null, line: Followed): void {
    change(async () => {
      const coords = stretch(p, from?.at ?? null, to?.at ?? null);
      if (coords.length < 2)
        throw new Error('Cette ligne ne passe pas entre ces deux points\u00a0: choisis-en une autre.');
      const draft = followLine(coords, line, from, to);
      route = draft.route;
      name.value = line.title;
      await drawLegs(draft.draw);
    }).then(fit);
  }
  $('#fit').addEventListener('click', fit);
  // The drone view of your own line, drawn or imported: the same fly-over as an itinerary of the catalogue.
  $('#fly-plan').addEventListener('click', () => {
    const line = parts().flat();
    if (line.length < 2) return toast('Trace d’abord un itinéraire.');
    document.body.classList.add('flying');
    flyAlong(map, line, {
      activity: prefs.discipline,
      title: name.value.trim(),
      onEnd: (finished) => {
        flightEndedAt = performance.now();
        document.body.classList.remove('flying');
        if (finished) fit(); // the flight ends on the whole line
      },
    });
  });
  const points = $('#plan-points');
  points.addEventListener('click', (e) => {
    const i = closest(e, '[data-remove]')?.dataset.remove;
    const leave = closest(e, '[data-leave]')?.dataset.leave;
    const back = closest(e, '[data-follow]')?.dataset.follow;
    if (i != null) change(() => remove(Number(i)));
    else if (leave != null)
      change(async () => {
        const k = leaveLine(route, Number(leave));
        if (k != null) await drawLegs([k]);
      });
    else if (back != null) change(() => drawLegs(followAgain(route, Number(back))));
    else if (closest(e, '[data-drive-add]')) {
      $('#plan-drive').hidden = false;
      $<HTMLInputElement>('#plan-drive-from').focus();
    } else if (closest(e, '[data-drive-off]')) {
      here = null;
      prefs.driveFrom = undefined;
      savePrefs();
      route.drive = lastDrive = undefined;
      void findDrive();
      renderPoints(profile.samples);
    }
  });

  // A stop is dragged by its handle to another place in the trip; the arrow keys move it one place.
  const moveStop = (from: number, to: number): Promise<void> =>
    change(() => drawLegs(reorder(route, from, to))).then(() =>
      document.querySelector<HTMLElement>(`[data-drag="${to}"]`)?.focus(),
    );
  let dragged: { from: number; to: number; el: HTMLElement; y: number } | null = null;
  points.addEventListener('pointerdown', (e) => {
    const handle = closest(e, '[data-drag]');
    const el = handle?.closest<HTMLElement>('.plan-stop');
    if (!handle || !el) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const from = Number(handle.dataset.drag);
    dragged = { from, to: from, el, y: e.clientY };
    el.classList.add('dragging');
  });
  points.addEventListener('pointermove', (e) => {
    if (!dragged) return;
    const { el, from, y } = dragged;
    el.style.transform = `translateY(${e.clientY - y}px)`;
    const others = $$('.plan-stop', points).filter((s) => s !== el);
    const middle = (s: HTMLElement): number => s.getBoundingClientRect().top + s.offsetHeight / 2;
    const to = (dragged.to = others.filter((s) => middle(s) < e.clientY).length);
    // A line where it would land: above the stop it goes before, or under the last one.
    others.forEach((s, k) => s.classList.toggle('drop', k === to && to !== from));
    others.at(-1)?.classList.toggle('drop-after', to === others.length && to !== from);
  });
  const drop = (): void => {
    if (!dragged) return;
    const { from, to } = dragged;
    dragged = null;
    for (const s of $$('.plan-stop', points)) {
      s.classList.remove('dragging', 'drop', 'drop-after');
      s.style.transform = '';
    }
    if (to !== from) void moveStop(from, to);
  };
  points.addEventListener('pointerup', drop);
  points.addEventListener('pointercancel', drop);
  points.addEventListener('keydown', (e) => {
    const at = closest(e, '[data-drag]')?.dataset.drag;
    const to = Number(at) + (e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0);
    if (at == null || to === Number(at) || to < 0 || to >= route.waypoints.length) return;
    e.preventDefault();
    void moveStop(Number(at), to);
  });
  name.addEventListener('change', () => parts().length && render());
  document.addEventListener('keydown', (e) => {
    if (
      !active ||
      e.key.toLowerCase() !== 'z' ||
      !(e.metaKey || e.ctrlKey) ||
      /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '')
    )
      return;
    e.preventDefault();
    (e.shiftKey ? $('#redo') : $('#undo')).click();
  });

  // Activity, how the line is drawn, how steep it may go: they shape the legs drawn from now on. The line
  // already there stays as it is (its time and warnings follow the activity).
  $('#plan-sport').addEventListener('click', (e) => {
    const id = closest(e, '[data-sport]')?.dataset.sport;
    if (!isDiscipline(id)) return;
    prefs.discipline = id;
    savePrefs();
    renderControls();
    if (parts().length) enqueue(render);
    onSport();
  });
  $('#plan-mode').addEventListener('click', (e) => {
    const m = closest(e, '[data-mode]')?.dataset.mode as Mode | undefined;
    if (!m) return;
    prefs.modes[prefs.discipline] = m;
    savePrefs();
    renderControls();
  });
  $('#plan-sac').addEventListener('click', (e) => {
    const t = Number(closest(e, '[data-sac]')?.dataset.sac);
    if (!t) return;
    prefs.sac = t;
    savePrefs();
    renderControls();
  });
  $('#plan-limit').addEventListener('click', (e) => {
    const l = Number(closest(e, '[data-limit]')?.dataset.limit);
    if (!l) return;
    prefs.limit = l;
    savePrefs();
    renderControls();
    if (parts().length) enqueue(render);
  });

  // A point by its name, near the last one of the itinerary (or the middle of the map).
  placeSearch(
    $<HTMLInputElement>('#plan-search'),
    $('#plan-suggest'),
    () => route.waypoints.at(-1) ?? map.getCenter().toArray(),
    (place) => addPlace(place),
  );

  // A place typed once the trip has two ends is a stop on the way; before that, or beside a line kept as it was
  // imported, the next end.
  function addPlace(place: Pick<Place, 'name' | 'lon' | 'lat'>): void {
    const at: LngLat = [place.lon, place.lat];
    change(() => {
      const legs = route.segments.length ? addStop(route, at, place.name) : [];
      return legs.length ? drawLegs(legs) : add(at, place.name);
    }).then(() => {
      if (route.waypoints.length > 1) fit();
      else map.flyTo({ center: at, zoom: Math.max(map.getZoom(), 13), pitch: 60, duration: 1800 });
    });
  }

  // ---- The drive there ----

  const driveKey = (from: LngLat, to: LngLat): string => [...from, ...to].map((v) => v.toFixed(5)).join();
  /** The drive found last: an undo brings back a route without it, and the road is the same. */
  let lastDrive: Drive | undefined;
  /** Where the car leaves from when it is where the person is now: not kept between visits. */
  let here: PlanPoint | null = null;
  let driveAsked = '';
  let driveFailed = '';
  let driveShown = false;

  // The car goes to the first stop. Asked of OSRM once per pair of places, and set on the route outside the
  // undo history: it follows the start, it is not a change of its own.
  async function findDrive(): Promise<void> {
    const start = route.waypoints[0];
    const from = route.drive ? { at: route.drive.from, name: route.drive.name } : (here ?? prefs.driveFrom ?? null);
    const key = start && from && !route.toward ? driveKey(from.at, start) : '';
    if (route.drive && driveKey(route.drive.from, route.drive.to) !== key) route.drive = undefined;
    if (key && lastDrive && driveKey(lastDrive.from, lastDrive.to) === key) route.drive = lastDrive;
    drawDrive();
    if (!start || !from || !key || route.drive || key === driveAsked || key === driveFailed) return;
    driveAsked = key;
    try {
      const road = await driveBetween(from.at, start);
      const { distance, duration, geometry } = road;
      lastDrive = { from: from.at, name: from.name, to: start, coords: geometry.coordinates, distance, duration };
    } catch {
      driveFailed = key;
    }
    driveAsked = '';
    void findDrive();
    renderPoints(profile.samples);
  }

  function drawDrive(): void {
    const road = active ? route.drive?.coords : undefined;
    // While Plan is away the drive source is the catalogue's: left alone unless the trip's drive is on it.
    if (!road && !driveShown) return;
    driveShown = !!road;
    geojsonSource(map, 'drive').setData(
      road ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: road } } : EMPTY,
    );
  }

  const driveFrom = (point: PlanPoint | null): void => {
    $('#plan-drive').hidden = true;
    driveFailed = '';
    route.drive = undefined;
    void findDrive();
    renderPoints(profile.samples);
    if (point) toast(`Désormais, la route part depuis ${point.name ?? 'ta position'}.`);
  };
  function setDriveFrom(point: PlanPoint, keep = true): void {
    const same = (here ?? prefs.driveFrom)?.at.join() === point.at.join();
    here = keep ? null : point;
    if (keep) {
      prefs.driveFrom = point;
      savePrefs();
    }
    driveFrom(same ? null : point); // told only when the start changes
  }
  placeSearch(
    $<HTMLInputElement>('#plan-drive-from'),
    $('#plan-drive .plan-suggest'),
    () => route.waypoints[0] ?? map.getCenter().toArray(),
    (place) => setDriveFrom({ at: [place.lon, place.lat], name: place.name }),
  );
  $('#plan-drive-here').addEventListener('click', () =>
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        here = { at: [coords.longitude, coords.latitude], name: null };
        driveFrom(null);
      },
      () => toast('Ta position n’est pas disponible\u00a0: écris plutôt d’où tu pars en voiture.'),
      { timeout: 10000, maximumAge: 600000 },
    ),
  );

  // ---- GPX ----

  function download(filename: string, text: string): void {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/gpx+xml' }));
    Object.assign(document.createElement('a'), { href: url, download: filename }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // The line with the terrain's altitudes, which the app's remaining climb and profile are read from.
  async function gpxOf(p: readonly (readonly Coord[])[], title: string): Promise<string> {
    const withEle = await Promise.all(
      p.map(async (part) => {
        const t = await terrainAt(part);
        return part.map((c, i): Coord => [c[0], c[1], t[i]!.e]);
      }),
    );
    return toGPX(title, withEle);
  }

  async function exportGpx(p: readonly (readonly Coord[])[], title: string): Promise<void> {
    if (!p.length) return toast('Trace d’abord un itinéraire.');
    download(`${title.replace(/[^\p{L}\p{N}-]+/gu, '_')}.gpx`, await gpxOf(p, title));
  }

  async function goThere(p: readonly (readonly Coord[])[], title: string, ref: string): Promise<void> {
    if (!p.length) return toast('Trace d’abord un itinéraire.');
    followInApp?.(await gpxOf(p, title), title, ref);
  }

  // ---- A link that carries the line: opens in anyone's browser, no account ----
  $('#share-plan').addEventListener('click', () => {
    if (!parts().length) return;
    const text = linkText(parts());
    if (!text) return toast('Cet itinéraire est trop long pour un lien\u00a0: exporte-le plutôt en GPX.');
    const url = new URL(shareable(location.origin + location.pathname));
    url.searchParams.set('plan', `${prefs.discipline}.${text}`);
    if (name.value.trim()) url.searchParams.set('name', name.value.trim());
    share(routeName(), url.href, 'Lien copié\u00a0: il ouvre cet itinéraire dans n’importe quel navigateur');
  });
  function openShared(param: string, title?: string | null): void {
    const dot = param.indexOf('.');
    const shared = decodeLine(param.slice(dot + 1));
    if (!shared?.some((p) => p.length > 1)) return toast('Ce lien ne contient pas d’itinéraire.');
    load(shared, title ?? '', param.slice(0, dot));
  }

  const routeName = (): string => name.value.trim() || `Itinéraire ${new Date().toLocaleDateString('fr-FR')}`;
  $('#export').addEventListener('click', () => exportGpx(parts(), routeName()));

  // ---- On paper ----
  const printer = createPrint(map);
  const print = (p: readonly (readonly Coord[])[], title: string, activity?: string): void =>
    printer.open(p, title, disciplineOf(activity) ?? (isDiscipline(activity) ? activity : prefs.discipline));
  $('#export').insertAdjacentHTML(
    'afterend',
    '<button type="button" id="print-plan" class="pill">Imprimer une carte</button>',
  );
  $('#print-plan').addEventListener('click', () => print(parts(), routeName(), prefs.discipline));
  // In the iPhone app, the line drawn goes to the Record tab, ready to start.
  if (followInApp) {
    $('#save').insertAdjacentHTML(
      'beforebegin',
      `<button type="button" id="go-plan" class="pill primary go-line">${ICON.go}Y aller</button>`,
    );
    $('#go-plan').addEventListener('click', () => goThere(parts(), routeName(), 'line'));
  }
  $('#import-button').addEventListener('click', () => $('#import').click());
  $('#import').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const { name: title, segments } = parseTrace(await file.text());
    load(tidyTrack([segments.flat().map(([lon, lat]): LngLat => [lon, lat])]), title);
    // The app has its own way there, and a line proposed for a route is only its line.
    if (!followInApp && $('#plan-propose').hidden && segments.flat().some((p) => p[3] !== null))
      toast('Cette trace a été enregistrée en marchant.', {
        label: 'En faire une sortie',
        run: () => toOuting(title, segments),
      });
  });

  // ---- Saved itineraries (this device) ----
  const readSaved = (): SavedRoute[] => readStored<SavedRoute[]>(STORE, []);
  const writeSaved = (list: SavedRoute[]): boolean => writeStored(STORE, list);

  $('#save').addEventListener('click', () => {
    const stats = profile.stats;
    if (!parts().length || !stats) return toast('Trace d’abord un itinéraire.');
    const item: SavedRoute = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: routeName(),
      activity: prefs.discipline,
      route,
      distance: stats.distance,
      gain: stats.gain,
      savedAt: Date.now(),
    };
    if (!writeSaved([item, ...readSaved()]))
      return toast('Impossible d’enregistrer\u00a0: le stockage du navigateur est plein ou bloqué.');
    toast(`«\u00a0${item.name}\u00a0» enregistré`);
    renderSaved();
  });

  function renderSaved(): void {
    const list = readSaved();
    $('#saved-list').innerHTML = list.length
      ? list
          .map(
            (it) => `<li class="card-row">
          <button type="button" class="card" data-open="${escapeHtml(it.id)}">
            <span class="card-bar" style="background:${DISCIPLINES[it.activity]?.color ?? '#ff6a3d'}"></span>
            <span class="card-body"><b>${escapeHtml(it.name)}</b>
              <small>${[DISCIPLINES[it.activity]?.label, fmtKm(it.distance), `↑ ${fmtM(it.gain)}`, new Date(it.savedAt).toLocaleDateString('fr-FR')].filter(Boolean).join(' · ')}</small></span>
          </button>
          <button type="button" class="icon-btn" data-project="${escapeHtml(it.id)}" aria-label="Ajouter ${escapeHtml(it.name)} à ton projet" title="Ajouter à ton projet">+</button>
          <button type="button" class="icon-btn" data-delete="${escapeHtml(it.id)}" aria-label="Supprimer ${escapeHtml(it.name)}">${ICON.trash}</button>
        </li>`,
          )
          .join('')
      : '<li class="empty">Trace un itinéraire dans Préparer et appuie sur Enregistrer\u00a0: il apparaît ici. Il reste sur cet appareil.</li>';
  }

  $('#saved-list').addEventListener('click', (e) => {
    const del = closest(e, '[data-delete]')?.dataset.delete;
    if (del) {
      writeSaved(readSaved().filter((it) => it.id !== del));
      return renderSaved();
    }
    const added = readSaved().find((x) => x.id === closest(e, '[data-project]')?.dataset.project);
    if (added)
      return toProject({
        name: added.name,
        activity: added.activity,
        parts: routeParts({ names: [], ...added.route }),
        gain: added.gain,
      });
    const it = readSaved().find((x) => x.id === closest(e, '[data-open]')?.dataset.open);
    if (!it) return;
    if (DISCIPLINES[it.activity]) prefs.discipline = it.activity;
    renderControls();
    name.value = it.name;
    onOpenSaved();
    onEdit();
    change(() => {
      // A route kept without `names` has unnamed points.
      route = { names: it.route.waypoints.map(() => null), ...it.route };
    }).then(fit);
  });

  // `activity`: what the catalogue says the itinerary is (as Camptocamp names activities) or the discipline a
  // shared link carries, so times and warnings are that sport's.
  function load(p: readonly (readonly Coord[])[], title?: string | null, activity?: string): void {
    const clean = p.map((part) => part.map(([lng, lat]): LngLat => [lng, lat])).filter((part) => part.length > 1);
    if (!clean.length) return toast('Cet itinéraire n’a pas de ligne utilisable.');
    onEdit();
    name.value = title ?? '';
    const sportOf = disciplineOf(activity) ?? (isDiscipline(activity) && activity);
    if (sportOf) {
      prefs.discipline = sportOf;
      renderControls();
    }
    change(() => {
      route = fixedRoute(clean);
      const [start] = route.waypoints;
      const end = route.waypoints.at(-1);
      if (start && end) {
        nameAfterPlace(start);
        nameAfterPlace(end);
      }
    }).then(fit);
  }

  renderControls();
  renderPoints();

  return {
    line: parts,
    setActive(on: boolean): void {
      active = on;
      map.getCanvas().style.cursor = on ? 'crosshair' : '';
      if (!on) ghost(null);
      renderMarkers();
      drawWays();
      drawDrive();
      banner();
      if (on && parts().length) render();
    },
    discipline: () => prefs.discipline,
    guess,
    follow,
    clear,
    setDriveFrom,
    cancel,
    load,
    openShared,
    exportGpx,
    goThere,
    print,
    renderSaved,
  };
}
