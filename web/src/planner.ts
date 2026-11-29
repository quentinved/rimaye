// Itinerary planner. Pick the activity, then give points: by clicking the map or by typing a summit, a hut
// or a village. Each leg is drawn the way that activity moves (routing.ts): along trails, across the terrain
// or straight. Points drag, the line bends where it is clicked, everything undoes. GPX in and out, saved on
// this device.
import {
  toGPX,
  parseGPX,
  formatDuration,
  formatSlope,
  haversine,
  lineLength,
  cruxes,
  steepLength,
  decodeLine,
  disciplineOf,
} from './geo.ts';
import type { Coord, Crux, Discipline, LngLat, ProfileSample } from './geo.ts';
import { bend, fixedRoute, linkText, offPathLength, pieces, reversed, routeParts, samePoint } from './route.ts';
import type { Route, Segment } from './route.ts';
import { terrainAt } from './terrain.ts';
import { flyAlong } from './flyover.ts';
import { findPlaces } from './sites/versant.ts';
import { DISCIPLINES, MODES, otherWays, routeLeg } from './routing.ts';
import type { DisciplineInfo, LegOptions, Mode } from './routing.ts';
import { showBrief, terrainOf } from './safety.ts';
import { EMPTY, geojsonSource } from './map.ts';
import { analyse } from './profile.ts';
import type { Profile, ProfileStats } from './profile.ts';
import type { Place } from './types.ts';
import {
  $,
  closest,
  toast,
  escapeHtml,
  fitPadding,
  fmtKm,
  fmtM,
  ICON,
  onPhone,
  placeKind,
  readStored,
  share,
  writeStored,
} from './ui.ts';
import type { GeoJSONSource, Map as MapLibreMap, MapGeoJSONFeature, Marker } from 'maplibre-gl';
import { shareable } from './sites/phone.ts';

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
 *  the steepest terrain allowed (degrees) and the hardest path on foot (Swiss hiking scale). */
interface PlanPrefs {
  discipline: Discipline;
  modes: Partial<Record<Discipline, Mode>>;
  limit: number;
  sac: number;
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
}

/** The itinerary planner, as the rest of the app drives it. */
export interface Planner {
  /** Plan mode on or off: map clicks add points only while it is on. */
  setActive(on: boolean): void;
  /** Gives up the search in flight; true when there was one. */
  cancel(): boolean;
  /** An itinerary from a file or from the catalogue, to edit. */
  load(parts: readonly (readonly Coord[])[], title?: string | null, activity?: string): void;
  /** The `plan` parameter of a shared link. */
  openShared(param: string, title?: string | null): void;
  /** A named point after the others. `toward`: it is where the itinerary goes, so on an empty plan it is
   *  B and the next point is the start. */
  addPlace(place: Pick<Place, 'name' | 'lon' | 'lat'>, toward?: boolean): void;
  exportGpx(parts: readonly (readonly Coord[])[], title: string): Promise<void>;
  renderSaved(): void;
}

const STORE = 'versant.itineraries';
const PREFS = 'versant.plan';
const LIMITS = [30, 35, 40];
// The Swiss hiking scale, what each grade asks: the hardest path a hike or a run may take.
const SAC: Record<number, string> = {
  2: 'T2, mountain hiking: a marked path, steep in places',
  3: 'T3, demanding: exposed passages, sometimes a chain or a hand on the rock',
  4: 'T4, alpine hiking: the path is not always there, hands needed, exposed',
  5: 'T5, demanding alpine hiking: easy climbing, often no path',
  6: 'T6, difficult alpine hiking: climbing to grade II, very exposed',
};
const TAP = matchMedia('(hover: none)').matches ? 'Tap' : 'Click';
/** True for an activity the planner draws for: what a link, a file or the catalogue names may be another. */
const isDiscipline = (id: string | undefined): id is Discipline => id != null && Object.hasOwn(DISCIPLINES, id);

export function createPlanner(
  map: MapLibreMap,
  profile: Profile,
  { defaultDiscipline, onOpenSaved }: PlannerOptions,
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
  // The same leg again after one of its ends moved: drawn as it was first drawn, for today's activity.
  const again = (seg: Segment, a: LngLat, b: LngLat): Promise<Segment> =>
    leg(a, b, { ...drawing(), mode: seg.mode ?? mode() });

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
                      properties: { way: i, hover: i === hovered },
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
      el.innerHTML = '<p class="plan-note">Looking for other ways…</p>';
      return;
    }
    const n = route.waypoints.length;
    const quickest = Math.min(...ways.map((w) => w.stats.hours));
    const between = n > 2 ? ` from ${escapeHtml(pointName(at, n))} to ${escapeHtml(pointName(at + 1, n))}` : '';
    // On snow the line across the terrain and the summer paths are not the same kind of way: say which is which.
    const mixed = ways.some((w) => w.seg.mode !== ways[0]?.seg.mode);
    const kind = (w: Way): string =>
      !mixed ? '' : w.seg.mode === 'terrain' ? ', across the terrain' : ', along paths';
    el.innerHTML = `<h4>${ways.length} ways${between}</h4>${ways
      .map(
        (w, i) => `<button type="button" data-way="${i}" aria-pressed="${i === chosen}">
        <b>Way ${i + 1}${kind(w)}${w.stats.hours === quickest ? ' <em>quickest</em>' : ''}</b>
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
      if (at >= 0) route.segments[at] = structuredClone(w.seg);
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
    route.names[i] ?? { start: 'Start', end: 'End', '': `Point ${i + 1}` }[role(i, n)];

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
      el.title = `${pointName(i, n)}: drag to move`;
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
  // A live region: only its text changes, empty out of Plan (style.css).
  function banner(): void {
    const el = $('#plan-banner');
    const n = route.waypoints.length;
    el.classList.toggle('busy', active && busy > 0);
    el.textContent = !active
      ? ''
      : busy > 0
        ? `Finding the way… ${TAP === 'Tap' ? 'tap here' : 'Esc'} to stop`
        : n === 0
          ? `${TAP} the map to set your start`
          : n === 1
            ? `${TAP} where you ${route.toward ? 'start from' : 'are going'}`
            : `${TAP} to go further · drag a point to move it · ${TAP.toLowerCase()} the line to bend it`;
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
    if (!$('#plan-sac-row').hidden) $('#plan-mode-hint').textContent += ` Paths up to ${SAC[prefs.sac] ?? SAC[3]}.`;
  }

  function renderPoints(samples?: readonly ProfileSample[]): void {
    const n = route.waypoints.length;
    const along = (i: number): number => lineLength(route.segments.slice(0, i).flatMap((s) => s.coords));
    $('#plan-points').innerHTML =
      n === 0
        ? `<li class="plan-empty"><b>${TAP} the map</b> to set your start, or type a place just below. Then the next point, and the next: the line follows.</li>`
        : route.waypoints
            .map((p, i) => {
              const e = samples && nearestElevation(samples, p);
              const facts = [e != null && Number.isFinite(e) && fmtM(e), i > 0 && `${fmtKm(along(i))} from the start`]
                .filter(Boolean)
                .join(' · ');
              return `<li><i class="plan-wp ${role(i, n)}">${label(i, n)}</i>
          <span><b>${escapeHtml(pointName(i, n))}</b><small>${facts}</small></span>
          <button type="button" class="icon-btn" data-remove="${i}" aria-label="Remove this point">${ICON.close}</button></li>`;
            })
            .join('');
    $<HTMLInputElement>('#plan-search').placeholder =
      n === 0 || route.toward ? 'Start from a summit, hut, village…' : 'Add a summit, hut, village…';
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
        properties: { seg, off },
        geometry: { type: 'LineString', coordinates: coords },
      })),
    });
    renderMarkers();
    renderWays();
    banner();
    $('#plan-result').hidden = !p.length;
    if (!p.length) {
      renderPoints();
      if (active) profile.hide();
      return;
    }
    const hadProfile = document.body.classList.contains('has-profile');
    const stats = await profile.show(p, { activity: prefs.discipline, title: name.value.trim() || 'Your itinerary' });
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
        ['Ascent', fmtM(stats.gain)],
        ['Time', `≈ ${formatDuration(stats.hours)}`],
      ]);
      $('#plan-more-stats').innerHTML = rows([
        ['Descent', fmtM(stats.loss)],
        ['Highest', fmtM(stats.max)],
        ['Steepest slope', formatSlope(stats.steepest)],
        offTrail > 50 && ['Off any path', fmtKm(offTrail)],
      ]);
      // On snow, what matters is how much of the line crosses terrain steeper than the limit chosen.
      const s = profile.samples;
      const over = sport().limit ? steepLength(s, prefs.limit) : 0;
      $('#plan-warning').hidden = over < 30;
      $('#plan-warning').textContent =
        `${fmtKm(over)} of this line crosses slopes steeper than ${prefs.limit}°: they are coloured on the profile, and on the map with the Slope button.`;
      // And where: the steepest stretches, in the order they come, each a click away.
      steep = sport().limit ? cruxes(s, prefs.limit).sort((a, b) => a.from - b.from) : [];
      $('#plan-cruxes').hidden = !steep.length;
      $('#plan-cruxes').innerHTML = `<h4>Steepest passages</h4>${steep
        .map(
          (c, i) => `<button type="button" data-crux="${i}">
        <b>${Math.round(c.slope)}°</b>
        <span>${fmtKm(c.to - c.from)} at ${fmtM(c.e)}${c.aspect ? `, facing ${c.aspect}` : ''}<small>${fmtKm(c.from)} from the start · see it</small></span>
      </button>`,
        )
        .join('')}`;
      showBrief(
        $('#plan-safety'),
        { activities: [prefs.discipline], lat: s[0]?.lat, lon: s[0]?.lng },
        terrainOf(s, stats),
        'Safety on this line',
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
        route.names[i] = d < 120 ? place.name : `Near ${place.name}`;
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
    // Over 3D terrain a point query finds no line: look in a small box around the pointer.
    const near = (layer: string): MapGeoJSONFeature | undefined =>
      map.getLayer(layer)
        ? map.queryRenderedFeatures(
            [
              [e.point.x - 8, e.point.y - 8],
              [e.point.x + 8, e.point.y + 8],
            ],
            { layers: [layer] },
          )[0]
        : undefined;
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
  $('#clear').addEventListener('click', () =>
    change(() => {
      route = { waypoints: [], names: [], segments: [] };
      name.value = '';
    }),
  );
  $('#fit').addEventListener('click', fit);
  // The drone view of your own line, drawn or imported: the same fly-over as an itinerary of the catalogue.
  $('#fly-plan').addEventListener('click', () => {
    const line = parts().flat();
    if (line.length < 2) return toast('Draw an itinerary first.');
    document.body.classList.add('flying');
    flyAlong(map, line, {
      onEnd: (finished) => {
        flightEndedAt = performance.now();
        document.body.classList.remove('flying');
        if (finished) fit(); // the flight ends on the whole line
      },
    });
  });
  $('#plan-points').addEventListener('click', (e) => {
    const i = closest(e, '[data-remove]')?.dataset.remove;
    if (i != null) change(() => remove(Number(i)));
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

  // ---- A point by its name: the whole plan can be made without touching the map ----
  const search = $<HTMLInputElement>('#plan-search');
  const suggest = $('#plan-suggest');
  let found: Place[] = [];
  let foundFor = ''; // what `found` answers: Enter takes its first only while the box still says that
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let searchAbort: AbortController | undefined;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchAbort?.abort();
    const q = search.value.trim();
    if (q.length < 2) {
      suggest.hidden = true;
      return;
    }
    searchTimer = setTimeout(async () => {
      const abort = (searchAbort = new AbortController());
      const { lng, lat } = map.getCenter();
      try {
        // Near the last point of the itinerary (or the middle of the map) counts for a lot here.
        const [lon, lat0] = route.waypoints[route.waypoints.length - 1] ?? [lng, lat];
        found = await findPlaces({ q, lon: lon.toFixed(4), lat: lat0.toFixed(4), bias: 12, limit: 6 }, abort.signal);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        found = [];
      }
      foundFor = q;
      suggest.hidden = false;
      suggest.innerHTML = found.length
        ? found
            .map(
              (p, i) =>
                `<button type="button" data-found="${i}"><b>${escapeHtml(p.name)}</b><small>${[placeKind(p.kind), p.elevation && fmtM(p.elevation), p.areas?.[0]].filter(Boolean).map(escapeHtml).join(' · ')}</small></button>`,
            )
            .join('')
        : '<p class="empty">No summit, hut or village by that name. Click the map instead.</p>';
    }, 180);
  });
  function pick(place: Place | undefined): void {
    if (!place) return;
    search.value = '';
    suggest.hidden = true;
    addPlace(place);
  }
  suggest.addEventListener('click', (e) => pick(found[Number(closest(e, '[data-found]')?.dataset.found)]));
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && foundFor === search.value.trim()) pick(found[0]);
    if (e.key === 'Escape') suggest.hidden = true;
  });

  function addPlace(place: Pick<Place, 'name' | 'lon' | 'lat'>, toward = false): void {
    change(async () => {
      // A place to go is the end, even after another one picked the same way.
      if (toward) route.toward = false;
      await add([place.lon, place.lat], place.name);
      if (toward) route.toward = route.waypoints.length === 1;
    }).then(() => {
      if (route.waypoints.length > 1) fit();
      else map.flyTo({ center: [place.lon, place.lat], zoom: Math.max(map.getZoom(), 13), pitch: 60, duration: 1800 });
    });
  }

  // ---- GPX ----

  function download(filename: string, text: string): void {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/gpx+xml' }));
    Object.assign(document.createElement('a'), { href: url, download: filename }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportGpx(p: readonly (readonly Coord[])[], title: string): Promise<void> {
    if (!p.length) return toast('Draw an itinerary first.');
    const withEle = await Promise.all(
      p.map(async (part) => {
        const t = await terrainAt(part);
        return part.map((c, i): Coord => [c[0], c[1], t[i]!.e]);
      }),
    );
    download(`${title.replace(/[^\p{L}\p{N}-]+/gu, '_')}.gpx`, toGPX(title, withEle));
  }

  // ---- A link that carries the line: opens in anyone's browser, no account ----
  $('#share-plan').addEventListener('click', () => {
    if (!parts().length) return;
    const text = linkText(parts());
    if (!text) return toast('This itinerary is too long for a link: export it as GPX instead.');
    const url = new URL(shareable(location.origin + location.pathname));
    url.searchParams.set('plan', `${prefs.discipline}.${text}`);
    if (name.value.trim()) url.searchParams.set('name', name.value.trim());
    share(routeName(), url.href, 'Link copied: it opens this itinerary in any browser');
  });
  function openShared(param: string, title?: string | null): void {
    const dot = param.indexOf('.');
    const shared = decodeLine(param.slice(dot + 1));
    if (!shared?.some((p) => p.length > 1)) return toast('This link does not hold an itinerary.');
    load(shared, title ?? '', param.slice(0, dot));
  }

  const routeName = (): string => name.value.trim() || `Itinerary ${new Date().toLocaleDateString()}`;
  $('#export').addEventListener('click', () => exportGpx(parts(), routeName()));
  $('#import-button').addEventListener('click', () => $('#import').click());
  $('#import').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const gpx = parseGPX(await file.text());
    load([gpx.coords], gpx.name);
  });

  // ---- Saved itineraries (this device) ----
  const readSaved = (): SavedRoute[] => readStored<SavedRoute[]>(STORE, []);
  const writeSaved = (list: SavedRoute[]): boolean => writeStored(STORE, list);

  $('#save').addEventListener('click', () => {
    const stats = profile.stats;
    if (!parts().length || !stats) return toast('Draw an itinerary first.');
    const item: SavedRoute = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: routeName(),
      activity: prefs.discipline,
      route,
      distance: stats.distance,
      gain: stats.gain,
      savedAt: Date.now(),
    };
    if (!writeSaved([item, ...readSaved()])) return toast('Could not save: browser storage is full or blocked.');
    toast(`Saved “${item.name}”`);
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
              <small>${[DISCIPLINES[it.activity]?.label, fmtKm(it.distance), `↑ ${fmtM(it.gain)}`, new Date(it.savedAt).toLocaleDateString()].filter(Boolean).join(' · ')}</small></span>
          </button>
          <button type="button" class="icon-btn" data-delete="${escapeHtml(it.id)}" aria-label="Delete ${escapeHtml(it.name)}">${ICON.trash}</button>
        </li>`,
          )
          .join('')
      : '<li class="empty">Itineraries you save appear here. They stay on this device.</li>';
  }

  $('#saved-list').addEventListener('click', (e) => {
    const del = closest(e, '[data-delete]')?.dataset.delete;
    if (del) {
      writeSaved(readSaved().filter((it) => it.id !== del));
      return renderSaved();
    }
    const it = readSaved().find((x) => x.id === closest(e, '[data-open]')?.dataset.open);
    if (!it) return;
    if (DISCIPLINES[it.activity]) prefs.discipline = it.activity;
    renderControls();
    name.value = it.name;
    onOpenSaved();
    change(() => {
      // A route kept without `names` has unnamed points.
      route = { names: it.route.waypoints.map(() => null), ...it.route };
    }).then(fit);
  });

  // `activity`: what the catalogue says the itinerary is (as Camptocamp names activities) or the discipline a
  // shared link carries, so times and warnings are that sport's.
  function load(p: readonly (readonly Coord[])[], title?: string | null, activity?: string): void {
    const clean = p.map((part) => part.map(([lng, lat]): LngLat => [lng, lat])).filter((part) => part.length > 1);
    if (!clean.length) return toast('This itinerary has no usable line.');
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
    setActive(on: boolean): void {
      active = on;
      map.getCanvas().style.cursor = on ? 'crosshair' : '';
      if (!on) ghost(null);
      renderMarkers();
      drawWays();
      banner();
      if (on && parts().length) render();
    },
    cancel,
    load,
    openShared,
    addPlace,
    exportGpx,
    renderSaved,
  };
}
