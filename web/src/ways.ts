// Plan: say where the day starts, where it goes, or both, and see the lines Camptocamp and Skitour hold for it,
// found and put in order by the server (/api/plan). Both ends: the ways from one to the other. A mountain
// alone: the car parks it is climbed from. A car park alone: where its lines go. A way opens with its car park,
// its arrival and its latest trip reports, and turns into a trip: the drive, the line, and what Versant draws
// where the line stops (planner.ts). Where nobody wrote the line, Versant draws its own.
import { driveLinks, haversine, formatDuration } from './geo.ts';
import { heightOf } from './units.ts';
import type { Discipline, LngLat, ProfileSample } from './geo.ts';
import { facts } from './difficulty.ts';
import { placeSearch } from './place-search.ts';
import { legFigures } from './profile.ts';
import type { LegFigures } from './profile.ts';
import { DISCIPLINES } from './routing.ts';
import { driveBetween } from './sites/osrm.ts';
import type { OsrmRoute } from './sites/osrm.ts';
import { trackParts } from './track.ts';
import { api, findWays } from './sites/versant.ts';
import {
  $,
  activityColor,
  activityLabel,
  closest,
  CONDITIONS,
  escapeHtml,
  fitPadding,
  fmtDate,
  fmtKm,
  fmtM,
  ICON,
  parkingRow,
  relDays,
  renderText,
  sourceBadge,
  tapBox,
  toast,
} from './ui.ts';
import type { GeoJSONSource, Map as MapLibreMap, MapGeoJSONFeature, Marker, Point } from 'maplibre-gl';
import type { Planner, PlanPoint } from './planner.ts';
import type { Profile, ProfileStats } from './profile.ts';
import type { DocDetail, DocGeometry, DocRef, Place, RecentOuting, Source, Way, Ways } from './types.ts';

/** What Plan needs from the rest of the app. */
export interface WaysOptions {
  planner: Planner;
  profile: Profile;
  /** Opens a document on its own page. */
  open: (doc: DocRef) => void;
  /** Keeps these itineraries bright among the map's own lines while the others step back; null brings them back. */
  spotlight: (docs: readonly DocRef[] | null) => void;
  /** The itinerary marker under this point of the screen, as an end of the day: where it stands and its name. */
  markAt: (pt: Point) => PlanPoint | null;
  /** Folds the phone's sheet, so what is framed next has the map to itself. */
  showMap: () => void;
}

/** Plan, as the app drives it. */
export interface WaysPlan {
  /** Plan on or off: a tap on the map gives an end only while it is on. */
  setActive(on: boolean): void;
  /** What a tap on the map does in Plan, as a map tip ends ("Click to start here"); null when Plan leaves the tap
   *  to what is under it. */
  tapHint(): string | null;
  /** Where the day goes: a place's "Plan a route". */
  goTo(place: Pick<Place, 'name' | 'lon' | 'lat'>): void;
  /** A trip asked from elsewhere: both ends at once (either may be null), then the ways for them. */
  trip(from: PlanPoint | null, to: PlanPoint | null): void;
  /** The planner took a line to edit. */
  edit(): void;
  /** Where the line in the editor starts and ends now; null without two points. */
  drawn(from: PlanPoint | null, to: PlanPoint | null): void;
  /** Another activity: the ways are asked for again. */
  refresh(): void;
  /** One step back, from a way to the list; false when there is no step to take. */
  back(): boolean;
}

/** A car park and the ways that start from it. `at` is null when nothing says where they start. */
export interface Start {
  parking: Place | null;
  at: LngLat | null;
  ways: Way[];
  reports: number;
}

/** A gap worth telling: closer than this, the line starts where the person said. */
const TOLD_FROM_M = 150;
/** Each way found with a line, in the order listed: its card's swatch and its line on the map. Away from the
 *  orange of the lines Versant draws, and dark enough to read on snow. */
export const WAY_COLORS = ['#3b82f6', '#d946ef', '#14b8a6', '#8b5cf6', '#f43f5e', '#0891b2', '#65a30d', '#ca8a04'];
/** How near its place an end has to be to take its name, and to be said near it. */
const AT_M = 200;
const NEAR_M = 500;
/** Farther than this from every car park of the ways to the goal, the start is a drive away: a home, a town. */
const DRIVE_M = 2000;

const plural = (n: number, one: string): string => `${n} ${one}${n < 2 ? '' : 's'}`;
const SITES: Record<string, string | undefined> = { c2c: 'Camptocamp', skitour: 'Skitour' };
const site = (source: string): string => SITES[source] ?? source;

/** What put a way where it is in its list, and how well it fits what was asked: said under its name. */
export function wayNotes(way: Way): string[] {
  const sites = [...new Set(way.docs.map((d) => site(d.source)))];
  const last = relDays(way.last_report);
  // A day further back is a date: "the last on 12 Mar".
  const when = last && (last === fmtDate(way.last_report) ? `le ${last}` : last.toLowerCase());
  return [
    sites.length > 1 && `Sur ${sites.join(' et ')}`,
    way.reports > 0
      ? `${plural(way.reports, 'sortie')}${when ? `, la dernière ${when}` : ''}`
      : 'Aucune sortie racontée',
    way.line && way.line_from && 'Tracée d’après une seule trace GPS',
    (way.from_gap ?? 0) > TOLD_FROM_M && `Commence à ${fmtM(way.from_gap ?? 0)} de ton départ`,
    (way.to_gap ?? 0) > TOLD_FROM_M && `Passe à ${fmtM(way.to_gap ?? 0)} de ton arrivée`,
    way.passing && 'Passe par là en route vers un autre sommet',
  ].filter((note): note is string => !!note);
}

/** What a way without a line says on its card: a fact about the data, not an error. */
export function noGpx(way: Way): string | null {
  if (way.line) return null;
  const sites = [...new Set(way.docs.map((d) => site(d.source)))].join(' ou ');
  return `Pas de GPX pour celui-ci\u00a0: personne n’a encore tracé sa ligne sur ${sites}.`;
}

/** The ways up a mountain by where they start, the start with the most trip reports first and the ways
 *  nothing places last. Two ways start together from one trailhead, or within some 500 m without one. */
export function byStart(ways: readonly Way[]): Start[] {
  const starts = new Map<string, Start>();
  for (const way of ways) {
    const at: LngLat | null = way.parking ? [way.parking.lon, way.parking.lat] : way.starts_at;
    const key = way.parking ? `p${way.parking.id}` : at ? at.map((v) => Math.round(v * 200)).join() : '';
    const start = starts.get(key) ?? { parking: way.parking, at, ways: [], reports: 0 };
    start.ways.push(way);
    start.reports += way.reports;
    starts.set(key, start);
  }
  return [...starts.values()].sort((a, b) => Number(!a.at) - Number(!b.at) || b.reports - a.reports);
}

/** Whether the day begins with a drive: no way joins `from` to the goal and every way there starts more than
 *  2 km from it. Its car parks are then the starts, and `from` is where the car leaves. */
export function drivesFirst(from: LngLat, found: Pick<Ways, 'joins' | 'to_goal'>): boolean {
  const starts = byStart(found.to_goal).flatMap((start) => (start.at ? [start.at] : []));
  return !found.joins.length && starts.length > 0 && starts.every((at) => haversine(from, at) > DRIVE_M);
}

/** What a line Rimaye drew is told when every line to its end starts a drive from its start: how many there
 *  are, from how many car parks. Null while the guess is the answer. */
export function driveAway(from: LngLat, found: Pick<Ways, 'joins' | 'to_goal'>, sport: string): string | null {
  if (!drivesFirst(from, found)) return null;
  const starts = byStart(found.to_goal).filter((start) => start.at);
  const lines = starts.reduce((n, start) => n + start.ways.length, 0);
  return `Aucune ligne de ${sport} ne part près de ton départ\u00a0: ${lines === 1 ? 'une y mène' : `${lines} y mènent`} depuis ${plural(starts.length, 'parking')}, à rejoindre en voiture.`;
}

/** A start in one line: how many lines leave it, how much they climb, how many people wrote about them. */
export function startNotes(start: Start): string {
  const climbs = start.ways.flatMap((w) => w.docs[0]?.height_diff_up ?? []);
  const [low, high] = [Math.min(...climbs), Math.max(...climbs)];
  return [
    plural(start.ways.length, 'ligne'),
    climbs.length &&
      `↑ ${low === high ? fmtM(low) : `${Math.round(heightOf(low)).toLocaleString('fr-FR')}–${fmtM(high)}`}`,
    start.reports > 0 && plural(start.reports, 'sortie'),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What an end is called once the server said which place stands there: its name on the spot, "near" it
 *  a little way off, else where it is. It reads after "from" and "to". */
export function endName(at: LngLat, place: Place | null): string {
  const d = place ? haversine(at, [place.lon, place.lat]) : Infinity;
  if (place && d <= AT_M) return place.name;
  if (place && d <= NEAR_M) return `${place.name} (tout près)`;
  return `${at[1].toFixed(4)}, ${at[0].toFixed(4)}`;
}

/** The end a tap on the map gives: the one Plan asks for next, else the one still empty; null with both given. */
export function waitingEnd(ends: Record<EndName, unknown>, next: EndName): EndName | null {
  return !ends[next] ? next : !ends.from ? 'from' : !ends.to ? 'to' : null;
}

/** A trip report in a way's list: an outing and the site it is on. */
export interface Report extends RecentOuting {
  source: Source;
}

/** The latest reports of the pages telling one way, the newest first, each knowing which site it is on. */
export function latestReports(way: Way, pages: readonly (DocDetail | null)[], keep = 8): Report[] {
  return pages
    .flatMap((page, i) =>
      (page?.recent_outings ?? []).map((o) => ({ ...o, source: o.source ?? way.docs[i]?.source ?? 'c2c' })),
    )
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
    .slice(0, keep);
}

/** A line's parts turned to begin at the end nearer `start` (its car park), so its profile reads from there. */
export function fromStart(parts: LngLat[][], start: LngLat | null): LngLat[][] {
  const first = parts[0]?.[0];
  const last = parts.at(-1)?.at(-1);
  if (!start || !first || !last || haversine(start, first) <= haversine(start, last)) return parts;
  return parts.map((part) => [...part].reverse()).reverse();
}

/** A line's day, read off its profile from the car park: up to its highest point, then the rest of it, which is
 *  null when the line stops at the top. `top` is the highest point's elevation. */
export interface DayLegs {
  up: LegFigures;
  down: LegFigures | null;
  top: number;
}

export function dayLegs(samples: readonly ProfileSample[], distance: number, activity: Discipline): DayLegs | null {
  const top = samples.reduce<ProfileSample | null>((high, s) => (high && high.e >= s.e ? high : s), null);
  if (!top) return null;
  const [up, down] = legFigures(samples, [top.d, distance - top.d], activity);
  return up ? { up, down: down && down.distance > TOLD_FROM_M ? down : null, top: top.e } : null;
}

type EndName = 'from' | 'to';
type ListName = 'joins' | 'to_goal' | 'from_start';

/** The way whose sheet is open: its pages come a moment after it, its figures once its profile is read. `drive`
 *  is the road from a start a drive away to its car park: null without one, then 'finding', then the road or
 *  'none'. */
interface Opened {
  key: string;
  way: Way;
  pages: (DocDetail | null)[] | null;
  stats: ProfileStats | null;
  legs: DayLegs | null;
  drive: OsrmRoute | 'finding' | 'none' | null;
}

/** Where a way starts: its car park, else the first point of its line. */
const startOf = (way: Way): LngLat | null => (way.parking ? [way.parking.lon, way.parking.lat] : way.starts_at);

/** How the time out is spent, after the drive. */
const OUT: Partial<Record<Discipline, string>> = { skitour: 'à ski', snowshoe: 'en raquettes', mtb: 'à vélo' };

export function createWays(
  map: MapLibreMap,
  { planner, profile, open, spotlight, markAt, showMap }: WaysOptions,
): WaysPlan {
  const ends: Record<EndName, PlanPoint | null> = { from: null, to: null };
  /** The end a tap on the map gives. */
  let next: EndName = 'from';
  /** The start the browser's position gave: where the person is now, so never kept as a home. */
  let here: PlanPoint | null = null;
  let found: Ways | null = null;
  let failed = '';
  let asking: AbortController | undefined;
  let opened: Opened | null = null;
  let hover = '';
  let active = false;
  /** The planner has the panel: with Versant's own line (`guessing`), a trip on a documented line
   *  (`following`), or a line the person brought. */
  let editing = false;
  let guessing = false;
  let following = false;
  /** The ends of the line in the editor and, while it is a guess, what `driveAway` says of them. */
  let drawn: { from: PlanPoint; to: PlanPoint } | null = null;
  let away: string | null = null;
  let checked = '';
  let pins: Marker[] = [];
  /** Roads asked of OSRM, by their two ends: its terms want no repeated requests. */
  const roads = new Map<string, OsrmRoute | 'none'>();
  /** The open way's road is on the map's drive source, which Explore and the planner also draw on. */
  let roadShown = false;
  /** The car parks the ways listed start from, on the map: each lights up while one of its ways is hovered or open. */
  let parks: { el: HTMLElement; keys: string[] }[] = [];
  /** The map's own lines are stepping back for the ways found. */
  let lit = false;
  const body = $('#ways-body');
  const hereButton = $<HTMLButtonElement>('.ways-end [data-here]');
  const tap = (): string => (matchMedia('(hover: none)').matches ? 'Appuie' : 'Clique');

  // ---- What was found ----

  /** The lists on screen for the ends given, the main one first. */
  function lists(): ListName[] {
    if (ends.from && ends.to) return driveFrom() ? ['to_goal'] : ['joins', 'to_goal', 'from_start'];
    return ends.to ? ['to_goal'] : ends.from ? ['from_start'] : [];
  }
  function wayAt(key: string): Way | undefined {
    const [list, i] = key.split('.');
    return found?.[list as ListName]?.[Number(i)];
  }
  /** The start, when the day begins with a drive from it (drivesFirst). */
  const driveFrom = (): PlanPoint | null =>
    ends.from && ends.to && found && drivesFirst(ends.from.at, found) ? ends.from : null;
  const keyOf = (list: ListName, way: Way): string => `${list}.${found?.[list].indexOf(way)}`;
  /** Every way listed, by key, in the order of the lists. */
  const shown = (): [string, Way][] =>
    lists().flatMap((list) => (found?.[list] ?? []).map((way, i): [string, Way] => [`${list}.${i}`, way]));
  /** A way's colour: its place among the ways listed that have a line. */
  function colorOf(key: string): string {
    const i = shown()
      .filter(([, way]) => way.line)
      .findIndex(([k]) => k === key);
    return i < 0 ? '' : (WAY_COLORS[i % WAY_COLORS.length] ?? '');
  }
  /** A route without a stored line may get one as its page loads (the track of an outing on it). */
  const lineOf = (way: Way): DocGeometry | null =>
    way.line ?? (opened?.way === way ? (opened.pages?.[0]?.line ?? null) : null);

  async function ask(): Promise<void> {
    asking?.abort();
    asking = undefined;
    opened = null;
    found = null;
    failed = '';
    profile.hide();
    if (!ends.from && !ends.to) return render();
    const mine = (asking = new AbortController());
    render();
    try {
      const act = DISCIPLINES[planner.discipline()].known;
      const answer = await findWays({ from: ends.from?.at, to: ends.to?.at, act }, mine.signal);
      if (asking !== mine) return;
      found = answer;
      // An end tapped on the map is called after the place the server found there.
      if (ends.from) ends.from.name ??= endName(ends.from.at, answer.start);
      if (ends.to) ends.to.name ??= endName(ends.to.at, answer.goal);
    } catch (err) {
      if (asking !== mine) return;
      failed = err instanceof Error ? err.message : String(err);
    }
    asking = undefined;
    render();
    frame();
  }

  // A guess dragged to a home, or kept for another sport, is asked of the catalogue again: it was only
  // offered because a line started nearby. A loop back to its start has no place to drive to.
  async function check(): Promise<void> {
    const mine = guessing && drawn && haversine(drawn.from.at, drawn.to.at) > NEAR_M ? drawn : null;
    const sport = DISCIPLINES[planner.discipline()];
    const key = mine ? [mine.from.at, mine.to.at, sport.known].join() : '';
    if (key === checked) return;
    checked = key;
    away = null;
    const answer = mine && (await findWays({ from: mine.from.at, to: mine.to.at, act: sport.known }).catch(() => null));
    if (key !== checked) return;
    away = mine && answer ? driveAway(mine.from.at, answer, sport.label.toLowerCase().replace('vtt', 'VTT')) : null;
    renderHead();
  }

  function trip(from: PlanPoint | null, to: PlanPoint | null): void {
    if (editing) $('#plan-editor-back').click();
    ends.from = from;
    ends.to = to;
    next = from ? 'to' : 'from';
    void ask();
  }

  function setEnd(which: EndName, point: PlanPoint | null): void {
    ends[which] = point;
    next = point ? (which === 'from' ? 'to' : 'from') : which;
    void ask();
  }

  // ---- The panel ----

  const title = (text: string, small = ''): string =>
    `<h3 class="section-title">${escapeHtml(text)}${small ? `<small>${escapeHtml(small)}</small>` : ''}</h3>`;

  function wayCard(way: Way, key: string, { first = false, from = false } = {}): string {
    const [doc, ...others] = way.docs;
    if (!doc) return '';
    const sites = [...new Set(way.docs.map((d) => d.source))];
    const start = from && (way.parking?.name ?? (way.starts_at ? '' : 'un départ inconnu'));
    const none = noGpx(way);
    const color = colorOf(key);
    return `<button type="button" class="card way" data-way="${key}">
      <span class="card-bar way-swatch"${color ? ` style="background:${color}"` : ''}></span>
      <span class="card-body">
        ${first ? '<em class="way-first">À regarder en premier</em>' : ''}
        <b>${escapeHtml(doc.title)}</b>
        ${others.map((d) => `<small>${escapeHtml(site(d.source))} l’appelle «\u00a0${escapeHtml(d.title)}\u00a0»</small>`).join('')}
        ${start ? `<small>Depuis ${escapeHtml(start)}</small>` : ''}
        <span class="facts">${facts(doc)}</span>
        <small class="way-notes">${wayNotes(way).map(escapeHtml).join(' · ')}</small>
        ${none ? `<small class="way-no-gpx">${escapeHtml(none)}</small>` : ''}
      </span>
      <span class="way-sites">${sites.map((s) => sourceBadge(s)).join('')}</span>
    </button>`;
  }

  const GUESS = `<button type="button" class="card way guess" data-guess>
      <span class="card-bar way-swatch"></span>
      <span class="card-body">
        <b>La ligne Rimaye</b>
        <small class="way-notes">Personne ne l’a écrite. Un ordinateur la trace d’après les sentiers de la carte et l’angle des pentes, et il n’a jamais mis les pieds là-haut.</small>
      </span>
    </button>`;
  const ORDER =
    '<p class="plan-note">Dans cet ordre\u00a0: les lignes où des sorties ont été racontées récemment, celles dont on parle le plus, celles que les deux sites décrivent, celles qui collent le mieux à tes deux points. La difficulté d’une ligne ne compte pas\u00a0: lis sa cotation.</p>';

  function listHtml(): string {
    const { from, to } = ends;
    const sport = DISCIPLINES[planner.discipline()].label.toLowerCase().replace('vtt', 'VTT');
    if (!from && !to)
      return `<p class="hint">Écris un lieu ou ${tap().toLowerCase()} sur la carte. <b>Départ et arrivée</b>\u00a0: les lignes qui les relient. <b>Un sommet seul</b>\u00a0: les parkings d’où on le gravit. <b>Un parking seul</b>\u00a0: où vont ses lignes. <b>Chez toi, ou là où tu es, et un sommet</b>\u00a0: la route jusqu’à ses parkings, puis leurs lignes.</p>`;
    // Without the catalogue (the static preview, a phone offline) Versant can still draw its own line.
    if (failed)
      return `<p class="empty">Impossible de lire les lignes de Camptocamp et de Skitour\u00a0: ${escapeHtml(failed)}.</p>${from && to ? GUESS : ''}`;
    if (!found) return '<div class="skeleton"></div><div class="skeleton short"></div><div class="skeleton"></div>';
    const cards = (list: ListName, opts: { first?: boolean; from?: boolean } = {}): string =>
      found?.[list].map((w, i) => wayCard(w, `${list}.${i}`, { ...opts, first: !!opts.first && i === 0 })).join('') ??
      '';
    const a = from?.name ?? 'ton départ';
    const b = to?.name ?? 'ton arrivée';
    if (from && to) {
      const { joins, to_goal, from_start } = found;
      const home = driveFrom();
      if (home)
        return `${title(`${a} → ${b}`)}
          <p class="plan-note">Aucune ligne ne part près de ${escapeHtml(a)}\u00a0: la journée commence par la route. Ouvre une ligne pour voir ta journée\u00a0: la route jusqu’à son parking, la montée, le temps de chaque étape.</p>
          ${startsHtml(byStart(to_goal), home)}`;
      return `${title(`${a} → ${b}`)}
        ${joins.length ? cards('joins', { first: joins.length > 1 }) : `<p class="empty">Aucune ligne de ${sport} sur Camptocamp ou Skitour ne relie ces deux points.</p>`}
        ${GUESS}
        ${joins.length > 1 ? ORDER : ''}
        ${to_goal.length ? title(`${b}, depuis un autre départ`) + cards('to_goal', { from: true }) : ''}
        ${from_start.length ? title(`Aussi depuis ${a}`) + cards('from_start') : ''}`;
    }
    if (to) {
      const starts = byStart(found.to_goal);
      if (!starts.length)
        return `<p class="empty">Aucune ligne de ${sport} sur Camptocamp ou Skitour n’arrive ici. Essaie une autre activité, ou donne un départ et laisse Rimaye tracer la sienne.</p>`;
      return `${title(`${b}\u00a0: d’où partir`, plural(starts.length, 'départ'))}${startsHtml(starts, null)}`;
    }
    return found.from_start.length
      ? `${title(`Depuis ${a}`, plural(found.from_start.length, 'ligne'))}${cards('from_start')}
         <p class="plan-note">Les plus racontées d’abord. Dis où tu vas pour ne voir que les lignes qui y mènent.</p>`
      : `<p class="empty">Aucune ligne de ${sport} sur Camptocamp ou Skitour ne part d’ici. Dis où tu vas\u00a0: depuis chez toi ou une ville, Rimaye trouve les parkings et la route jusqu’à chacun\u202f; en montagne, elle trace sa propre ligne.</p>`;
  }

  /** The ways to the goal under their car parks: each one a start to take, unless the day begins with a drive
   *  from `home`; then a way opens on the whole day, the road included. */
  function startsHtml(starts: readonly Start[], home: PlanPoint | null): string {
    return starts
      .map(
        (start, i) => `<section class="way-start">
          <header>
            <i class="plan-wp start">P</i>
            <span><b>${escapeHtml(start.parking?.name ?? (start.at ? 'Là où commence la ligne' : 'Départ inconnu'))}</b>
              <small>${[start.parking?.elevation && fmtM(start.parking.elevation), startNotes(start)].filter(Boolean).join(' · ')}</small></span>
            ${start.at && !home ? `<button type="button" class="pill" data-start="${i}">Partir d’ici</button>` : ''}
          </header>
          ${start.ways.map((w) => wayCard(w, keyOf('to_goal', w))).join('')}
        </section>`,
      )
      .join('');
  }

  function reportRow(o: Report): string {
    const cond = CONDITIONS[o.condition ?? ''];
    return `<details class="way-report" data-report="${escapeHtml(`${o.source}/${o.id}`)}">
      <summary>
        <span><b>${cond ? `<i class="dot" style="background:${cond.color}" title="Conditions ${cond.label.toLowerCase()}, selon l’auteur"></i>` : ''}${escapeHtml(relDays(o.date) || 'Sans date')}</b>
          <small>${escapeHtml([o.title, o.author && `par ${o.author}`].filter(Boolean).join(' · '))}</small></span>
        ${sourceBadge(o.source)}
      </summary>
      <div class="way-report-body"><div class="skeleton"></div><div class="skeleton short"></div></div>
    </details>`;
  }

  /** A trip report as its author wrote it, with whose it is: the licences ask for the name and the link. */
  function reportHtml(d: DocDetail): string {
    const live = d.live;
    const cond = CONDITIONS[d.condition ?? ''];
    const told = [
      ['Conditions', live?.conditions],
      ['Avalanches', live?.avalanches],
      ['Météo', live?.weather],
      ['Récit', live?.description ?? live?.summary ?? d.summary],
      ['Horaire', live?.timing],
    ]
      .map(([head, text]) => [head, renderText(text)])
      .filter(([, html]) => html)
      .map(([head, html]) => `<h4>${head}</h4>${html}`)
      .join('');
    return `${cond ? `<p class="note">${escapeHtml(d.author ?? 'L’auteur')} a jugé les conditions <b>${cond.label.toLowerCase()}</b>\u00a0: l’avis d’une personne, un jour donné.</p>` : ''}
      <div class="text">${told || '<p>Cette sortie n’a pas de texte.</p>'}</div>
      <p class="credit">${d.author ? `${escapeHtml(d.author)} sur ` : ''}<a href="${escapeHtml(d.url)}" target="_blank" rel="noopener">${escapeHtml(site(d.source))}</a> · ${escapeHtml(d.license)}
        · <button type="button" class="park-show" data-page="${escapeHtml(`${d.source}/outing/${d.id}`)}">Sa page et sa trace</button></p>`;
  }

  // What the line adds up to as it is drawn: a track there and back counts both ways.
  const statsHtml = (stats: ProfileStats | null): string =>
    stats
      ? [
          ['Distance', fmtKm(stats.distance)],
          ['Dénivelé', fmtM(stats.gain)],
          ['Horaire', `≈ ${formatDuration(stats.hours)}`],
        ]
          .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
          .join('')
      : '';

  /** A way's day, step by step, before the planner draws it: the drive from a start a drive away, the car
   *  park, up the line to the top, the rest of the line, and where Rimaye draws on at either end. Its figures
   *  come in as the road and the profile are read. */
  function dayHtml({ key, way, pages, stats, legs, drive }: Opened): string {
    const [doc] = way.docs;
    if (!doc) return '';
    const head = (way.from_gap ?? 0) > TOLD_FROM_M ? (way.from_gap ?? 0) : 0;
    const tail = (way.to_gap ?? 0) > TOLD_FROM_M ? (way.to_gap ?? 0) : 0;
    const on = site(doc.source);
    const goal = way.to_gap != null ? ends.to?.name : null;
    const home = driveFrom();
    const park = pages?.[0]?.parking?.[0] ?? way.parking;
    const parkAt = park ? ([park.lon, park.lat] as LngLat) : way.starts_at;
    const parkName = park?.name ?? 'là où commence la ligne';
    const road = typeof drive === 'object' ? drive : null;
    const color = colorOf(key);
    const line = '<span class="trip-line"></span>';
    const step = (kind: string, mark: string, what: string, how: string, time = '', more = ''): string =>
      `<li class="trip-leg ${kind}"${kind === 'doc' && color ? ` style="--leg:${color}"` : ''}>${mark}<span><b>${escapeHtml(what)}</b>${how ? `<small>${escapeHtml(how)}</small>` : ''}${more}</span>${time ? `<em class="trip-time">${escapeHtml(time)}</em>` : ''}</li>`;
    const stop = (end: boolean, name: string, sub: string): string =>
      `<li class="trip-stop"><i class="plan-wp ${end ? 'end' : 'start'}">${end ? '▲' : 'P'}</i><span><b>${escapeHtml(name)}</b>${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</span></li>`;
    const about = (hours: number): string => `≈ ${formatDuration(hours)}`;

    let driveStep = '';
    // A start given by the car park needs no drive; a mountain alone has not said where the car leaves from.
    if (parkAt && !home && !ends.from)
      driveStep = step(
        'drive',
        ICON.car,
        `Route jusqu’à ${parkName}`,
        'Dis d’où tu pars, de chez toi ou de là où tu es, pour voir combien de temps prend la route.',
      );
    else if (parkAt && home) {
      const { google, waze } = driveLinks(parkAt, home.at);
      const links = `<span class="trip-links">${road ? '<button type="button" data-road>Voir la route</button>' : ''}<a href="${escapeHtml(google)}" target="_blank" rel="noopener">Google Maps</a><a href="${escapeHtml(waze)}" target="_blank" rel="noopener">Waze</a></span>`;
      const from = home.name ?? 'ton départ';
      driveStep = step(
        'drive',
        ICON.car,
        `Route jusqu’à ${parkName}`,
        road
          ? `${fmtKm(road.distance)} depuis ${from}, par les routes d’OpenStreetMap, sans trafic`
          : drive === 'none'
            ? `Aucune route trouvée depuis ${from}\u00a0: Google Maps ou Waze en connaissent peut-être une.`
            : `Recherche de la route depuis ${from}…`,
        road ? formatDuration(road.duration / 3600) : '',
        links,
      );
    }
    const top = legs && legs.up.distance > TOLD_FROM_M ? legs : null;
    const height = doc.elevation_max ?? legs?.top;
    const out = OUT[planner.discipline()] ?? 'à pied';
    return `<h3>Ta journée</h3>
      <ol class="trip-legs">
        ${driveStep}
        ${parkAt ? stop(false, park?.name ?? 'Là où commence la ligne', park?.elevation ? fmtM(park.elevation) : '') : ''}
        ${head ? step('guess', line, `Rimaye trace les premiers ${fmtM(head)}`, `Depuis ${ends.from?.name ?? 'ton départ'} jusqu’au début de la ligne. Cette partie est une estimation.`) : ''}
        ${
          top
            ? step(
                'doc',
                line,
                'Monte par la ligne jusqu’au sommet',
                `${fmtKm(top.up.distance)} · ↑ ${fmtM(top.up.gain)}, telle qu’elle est tracée sur ${on}`,
                about(top.up.hours),
              )
            : step(
                'doc',
                line,
                'Suis cette ligne',
                stats
                  ? `${fmtKm(stats.distance)} · ↑ ${fmtM(stats.gain)}, telle qu’elle est tracée sur ${on}`
                  : goal
                    ? `Telle qu’elle est tracée sur ${on}, arrivée\u00a0: ${goal}.`
                    : `Telle qu’elle est tracée sur ${on}, jusqu’au bout.`,
                stats ? about(stats.hours) : '',
              )
        }
        ${top ? stop(true, arrival(way), height ? fmtM(height) : '') : ''}
        ${top?.down ? step('doc', line, 'Descends par la suite de la ligne', `${fmtKm(top.down.distance)} · ↓ ${fmtM(top.down.loss)}`, about(top.down.hours)) : ''}
        ${tail ? step('guess', line, `Rimaye trace les derniers ${fmtM(tail)}`, `Depuis la fin de la ligne, vers ${goal ?? 'ton arrivée'}. Cette partie est une estimation.`) : ''}
      </ol>
      ${
        road && stats
          ? `<p class="trip-total">Porte à porte ${about(road.duration / 3600 + stats.hours)}\u00a0: ${formatDuration(road.duration / 3600)} de route, puis ${formatDuration(stats.hours)} ${out}${top && !top.down ? ' à la montée\u202f; la descente n’est pas sur la ligne' : ''}. Le retour en voiture n’est pas compté.</p>`
          : ''
      }
      <button type="button" class="pill primary" data-trip>Préparer cette sortie</button>
      <p class="plan-note">Les horaires sont estimés d’après la distance et le dénivelé, une aide à la lecture\u00a0: la neige, la météo et tes jambes décident. Prépare cette sortie pour ajouter des étapes, laisser Rimaye tracer la partie que tu veux, et la garder\u00a0: son profil, un GPX, le tout enregistré sur cet appareil.</p>`;
  }

  /** The open way's day, drawn again in place: a report open below it stays open. */
  function renderDay(): void {
    const day = body.querySelector('#way-day');
    if (day && opened) day.innerHTML = dayHtml(opened);
  }

  function sheetHtml(sheet: Opened): string {
    const { way, pages, stats } = sheet;
    const [doc] = way.docs;
    if (!doc) return '';
    const act = doc.activities[0];
    const park = pages?.[0]?.parking?.[0] ?? way.parking;
    const reports = pages && latestReports(way, pages);
    const line = lineOf(way);
    const gaps = wayNotes(way).filter((note) => /^(Commence|Passe)/.test(note));
    return `<article class="detail way-sheet">
      <div class="view-bar"><button type="button" class="back" data-back><span>${ICON.back}</span>Toutes les voies</button></div>
      <header class="detail-head">
        <p class="eyebrow" style="color:${activityColor(act)}">${escapeHtml(activityLabel(act ?? ''))}</p>
        <h2 tabindex="-1">${escapeHtml(doc.title)}</h2>
        <span class="facts big">${facts(doc)}</span>
      </header>
      <dl class="stat-grid" id="way-stats">${statsHtml(stats)}</dl>
      ${!line && pages ? `<p class="note">${escapeHtml(noGpx(way) ?? '')} Sa page dit par où elle passe.</p>` : ''}
      ${gaps.length ? `<p class="note">${gaps.map(escapeHtml).join(' · ')}.</p>` : ''}
      ${line ? `<section class="trip-preview" id="way-day">${dayHtml(sheet)}</section>` : ''}
      <section>
        <h3>Parking et arrivée</h3>
        ${
          park
            ? parkingRow(
                `P · ${park.name}`,
                park.elevation ? fmtM(park.elevation) : '',
                [park.lon, park.lat],
                park.name,
              )
            : way.starts_at
              ? parkingRow('P · Là où commence la ligne', 'Aucun départ connu ici', way.starts_at, doc.title)
              : ''
        }
        <div class="park"><span><b>▲ ${escapeHtml(arrival(way))}</b>${doc.elevation_max ? `<small>${fmtM(doc.elevation_max)} en haut de la ligne</small>` : ''}</span></div>
      </section>
      <section>
        <h3>Sorties</h3>
        ${
          !reports
            ? '<div class="skeleton"></div><div class="skeleton short"></div>'
            : reports.length
              ? reports.map(reportRow).join('')
              : '<p class="empty">Personne n’a encore raconté de sortie sur cette ligne, ni sur Camptocamp ni sur Skitour.</p>'
        }
      </section>
      <section>
        <h3>La page complète</h3>
        ${way.docs
          .map(
            (d) =>
              `<button type="button" class="way-page" data-page="${escapeHtml(`${d.source}/route/${d.id}`)}">${sourceBadge(d.source)}<span>${escapeHtml(d.title)}<small>Description, photos, GPX, survol, la route pour y aller</small></span></button>`,
          )
          .join('')}
      </section>
      ${way.line_from ? `<p class="credit">La ligne tracée est la trace GPS de la sortie <a href="${escapeHtml(way.line_from.url)}" target="_blank" rel="noopener">${escapeHtml(way.line_from.title)}</a>${way.line_from.author ? ` par ${escapeHtml(way.line_from.author)}` : ''} (${escapeHtml(way.line_from.license)}).</p>` : ''}
    </article>`;
  }

  /** What stands at the top of a way: where the person is going, when the way goes there. */
  const arrival = (way: Way): string => (way.to_gap != null && ends.to?.name) || 'Le haut de la ligne';

  function renderEnds(): void {
    for (const which of ['from', 'to'] as const) {
      const row = $(`.ways-end[data-end="${which}"]`);
      const end = ends[which];
      $('input', row).hidden = !!end;
      $('b', row).hidden = !end;
      $('b', row).textContent = end ? (end.name ?? '…') : '';
      $('[data-clear]', row).hidden = !end;
      row.classList.toggle('next', !end && next === which);
    }
    hereButton.hidden = !!ends.from;
  }

  function renderHead(): void {
    $('#plan-editor-head').innerHTML = guessing
      ? `<h3 class="section-title">La ligne Rimaye</h3><p class="plan-note">Personne ne l’a écrite\u00a0: un ordinateur l’a tracée d’après les sentiers de la carte et l’angle des pentes, et il n’a jamais mis les pieds là-haut. Fais glisser un point pour le déplacer, ${tap().toLowerCase()} sur la ligne pour la plier.</p>
        ${away ? `<p class="plan-note plan-away">${escapeHtml(away)}<button type="button" class="pill primary" data-parks>Voir les parkings et leurs lignes</button></p>` : ''}`
      : following
        ? `<h3 class="section-title">Ta sortie</h3><p class="plan-note">La ligne décrite garde la couleur de sa fiche. Les parties orange sont l’estimation de Rimaye, tracées d’après les sentiers de la carte et l’angle des pentes. ${tap()} sur la ligne là où tu veux la quitter, puis laisse Rimaye tracer la suite.</p>`
        : '<h3 class="section-title">Ta ligne</h3>';
  }

  function render(): void {
    $('#ways').hidden = editing;
    $('#plan-editor').hidden = !editing;
    renderHead();
    renderEnds();
    body.innerHTML = opened ? sheetHtml(opened) : listHtml();
    draw();
  }

  // ---- The map ----

  function banner(): void {
    if (active && editing) return; // the editor says its own
    const el = $('#plan-banner');
    el.classList.remove('busy');
    const missing = waitingEnd(ends, next);
    el.textContent =
      !active || opened || !missing
        ? ''
        : `${tap()} là où tu ${missing === 'from' ? 'pars' : 'vas'}${ends.from || ends.to ? ', ou choisis une ligne' : ''}`;
    map.getCanvas().style.cursor = active && !opened && missing ? 'crosshair' : '';
  }

  function pin(kind: 'start' | 'end', at: LngLat, label: string): Marker {
    const el = document.createElement('div');
    el.className = `place-pin way-pin ${kind}`;
    el.innerHTML = `<b>${escapeHtml(label)}</b><i></i>`;
    return new maplibregl.Marker({ element: el, anchor: 'bottom', opacityWhenCovered: '1' }).setLngLat(at).addTo(map);
  }

  /** How a way is drawn among the others: open, hovered, faint beside one of those, or the one to look at first. */
  function stateOf(key: string): string {
    const picked = opened?.key ?? hover;
    if (picked) return key === picked ? (opened ? 'open' : 'hover') : 'faint';
    return ends.from && ends.to && (found?.joins.length ?? 0) > 1 && key === 'joins.0' ? 'first' : '';
  }

  function drawLines(): void {
    // Absent until the map's style is in: Plan is drawn once before that.
    map.getSource<GeoJSONSource>('plan-found')?.setData({
      type: 'FeatureCollection',
      features: (active && !editing ? shown() : []).flatMap(([key, way]) => {
        const coordinates = trackParts(lineOf(way));
        const properties = { key, state: stateOf(key), color: colorOf(key) || WAY_COLORS[0] };
        return coordinates.length
          ? [{ type: 'Feature' as const, properties, geometry: { type: 'MultiLineString' as const, coordinates } }]
          : [];
      }),
    });
    light();
  }

  /** The car park and the arrival of the way hovered or open stand out; its card too, when the line was hovered. */
  let arrivalPin: Marker | null = null;
  function light(): void {
    const picked = opened?.key ?? hover;
    for (const { el, keys } of parks) el.classList.toggle('lit', keys.includes(picked));
    for (const card of body.querySelectorAll<HTMLElement>('[data-way]'))
      card.classList.toggle('lit', card.dataset.way === hover);
    arrivalPin?.remove();
    arrivalPin = null;
    const way = active && !editing && !opened && hover ? wayAt(hover) : undefined;
    if (way && !(ends.to && haversine(way.ends_at, ends.to.at) < AT_M))
      arrivalPin = pin('end', way.ends_at, `▲ ${arrival(way)}`);
  }

  /** A P where each way listed starts, named after its car park: a click starts the trip there. */
  function drawParks(): void {
    const from = ends.from?.at;
    const listed = shown();
    for (const start of byStart(listed.map(([, way]) => way))) {
      const at = start.at;
      if (!at || (from && haversine(from, at) < AT_M)) continue;
      const name = start.parking?.name;
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'way-park';
      el.innerHTML = `<i>P</i>${name ? `<b>${escapeHtml(name)}</b>` : ''}`;
      el.title = `Partir depuis ${name ?? 'le début de la ligne'}\u00a0: ${startNotes(start)}`;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        startFrom(start);
      });
      parks.push({ el, keys: listed.filter(([, way]) => start.ways.includes(way)).map(([key]) => key) });
      pins.push(new maplibregl.Marker({ element: el, opacityWhenCovered: '1' }).setLngLat(at).addTo(map));
    }
  }

  function draw(): void {
    for (const p of pins) p.remove();
    pins = [];
    parks = [];
    if (map.getLayer('plan-parkings'))
      map.setLayoutProperty('plan-parkings', 'visibility', active ? 'visible' : 'none');
    banner();
    // A trip keeps its line in the light and the rest of the catalogue dim, as the way sheet did.
    const told =
      !active || (editing && !following) ? [] : opened ? [opened.way] : editing ? [] : shown().map(([, way]) => way);
    if (told.length || lit) spotlight(told.length ? told.flatMap((way) => way.docs) : null);
    lit = told.length > 0;
    const road = active && !editing ? roadOf(opened) : null;
    if (road || roadShown)
      map.getSource<GeoJSONSource>('drive')?.setData(
        road
          ? {
              type: 'Feature',
              properties: {},
              geometry: { type: 'LineString', coordinates: road.geometry.coordinates },
            }
          : { type: 'FeatureCollection', features: [] },
      );
    roadShown = !!road;
    if (active && !editing) {
      if (opened) {
        const { way, pages } = opened;
        const park = pages?.[0]?.parking?.[0] ?? way.parking;
        const start: LngLat | null = park ? [park.lon, park.lat] : way.starts_at;
        const home = road && driveFrom();
        if (home) pins.push(pin('start', home.at, home.name ?? 'Départ'));
        if (start) pins.push(pin('start', start, `P · ${park?.name ?? 'Là où commence la ligne'}`));
        pins.push(pin('end', way.ends_at, `▲ ${arrival(way)}`));
      } else {
        drawParks();
        if (ends.from)
          pins.push(pin('start', ends.from.at, `${driveFrom() ? '' : 'P · '}${ends.from.name ?? 'Départ'}`));
        if (ends.to) pins.push(pin('end', ends.to.at, `▲ ${ends.to.name ?? 'Arrivée'}`));
      }
    }
    drawLines();
  }

  /** The map on what was found: the ends and the lines of the main list; with `withRoad`, the open way's road too. */
  function frame(withRoad = false): void {
    const [main] = lists();
    const shown = opened ? [opened.way] : main ? (found?.[main] ?? []) : [];
    const points: LngLat[] = [
      ...(opened ? [] : [driveFrom() ? null : ends.from?.at, ends.to?.at].filter((p) => !!p)),
      ...shown.flatMap((way) => [...trackParts(lineOf(way)).flat(), ...(way.starts_at ? [way.starts_at] : [])]),
      ...((withRoad && roadOf(opened)?.geometry.coordinates) || []),
    ];
    const [one] = points;
    if (!one) return;
    if (points.length === 1)
      return void map.flyTo({ center: one, zoom: Math.max(map.getZoom(), 12.5), duration: 1200, essential: true });
    const bounds = points.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(one, one));
    // A drive is read from above, as directions are; a tilted view of it would zoom far out on a phone.
    const pitch = withRoad ? 0 : 50;
    map.fitBounds(bounds, { padding: fitPadding(), maxZoom: 14.5, pitch, duration: 1200, essential: true });
  }

  function startFrom(start: Start): void {
    if (!start.at) return;
    // From a drive away, the car park becomes the start and the car still leaves from where it was.
    const home = driveFrom();
    if (home) planner.setDriveFrom(home, home !== here);
    setEnd('from', { at: start.at, name: start.parking?.name ?? null });
  }

  function openWay(key: string): void {
    const way = wayAt(key);
    if (!way) return;
    const mine: Opened = (opened = { key, way, pages: null, stats: null, legs: null, drive: null });
    const home = driveFrom();
    const start = startOf(way);
    if (home && start) void findRoad(mine, home.at, start);
    hover = '';
    render();
    $('.views').scrollTop = 0;
    void showLine(mine);
    frame();
    const page = (d: DocRef): Promise<DocDetail | null> =>
      api<DocDetail>(`/api/doc/${d.source}/route/${d.id}`).catch(() => null);
    void Promise.all(way.docs.map(page)).then((pages) => {
      if (opened !== mine) return;
      const lineCame = !lineOf(way) && !!pages[0]?.line;
      mine.pages = pages;
      render();
      if (lineCame) {
        void showLine(mine);
        frame();
      }
    });
  }

  /** The profile under the map, read from the car park up, and the figures it gives the sheet and its day. */
  async function showLine(mine: Opened): Promise<void> {
    const parts = fromStart(trackParts(lineOf(mine.way)), startOf(mine.way));
    if (!parts.length) return profile.hide();
    const activity = planner.discipline();
    const stats = await profile.show(parts, { activity, title: mine.way.docs[0]?.title });
    if (opened !== mine || !stats) return;
    mine.stats = stats;
    mine.legs = dayLegs(profile.samples, stats.distance, activity);
    // Only its own tiles: a report open below stays open.
    const tiles = body.querySelector('#way-stats');
    if (tiles) tiles.innerHTML = statsHtml(stats);
    renderDay();
  }

  const roadOf = (sheet: Opened | null): OsrmRoute | null =>
    sheet && typeof sheet.drive === 'object' ? sheet.drive : null;

  /** The road from a start a drive away to the open way's car park, asked of OSRM once per pair of places. */
  async function findRoad(mine: Opened, from: LngLat, to: LngLat): Promise<void> {
    const key = `${from.join()}>${to.join()}`;
    mine.drive = roads.get(key) ?? 'finding';
    if (mine.drive !== 'finding') return;
    const road = await driveBetween(from, to).catch((): 'none' => 'none');
    roads.set(key, road);
    if (opened !== mine) return;
    mine.drive = road;
    renderDay();
    draw();
  }

  // ---- What the person does ----

  for (const which of ['from', 'to'] as const) {
    const row = $(`.ways-end[data-end="${which}"]`);
    const input = $<HTMLInputElement>('input', row);
    placeSearch(
      input,
      $('.plan-suggest', row),
      () => ends.from?.at ?? ends.to?.at ?? map.getCenter().toArray(),
      (place) => setEnd(which, { at: [place.lon, place.lat], name: place.name }),
    );
    input.addEventListener('focus', () => {
      next = which;
      renderEnds();
      banner();
    });
    $('[data-clear]', row).addEventListener('click', () => setEnd(which, null));
  }
  hereButton.addEventListener('click', () => {
    hereButton.disabled = true;
    // As the planner's drive asks it: a position ten minutes old will do and comes at once.
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        hereButton.disabled = false;
        setEnd('from', (here = { at: [coords.longitude, coords.latitude], name: 'ta position' }));
      },
      () => {
        hereButton.disabled = false;
        toast('Ta position n’est pas disponible\u00a0: écris plutôt d’où tu pars.');
      },
      { timeout: 10000, maximumAge: 600000 },
    );
  });

  body.addEventListener('click', (e) => {
    const way = closest(e, '[data-way]')?.dataset.way;
    const start = closest(e, '[data-start]')?.dataset.start;
    const page = closest(e, '[data-page]')?.dataset.page;
    if (way) openWay(way);
    else if (start && found) {
      const picked = byStart(found.to_goal)[Number(start)];
      if (picked) startFrom(picked);
    } else if (page) {
      const [source, kind, id] = page.split('/');
      if (source && (kind === 'route' || kind === 'outing')) open({ source, kind, id: Number(id) });
    } else if (closest(e, '[data-back]')) back();
    else if (closest(e, '[data-road]')) {
      showMap();
      frame(true);
    } else if (closest(e, '[data-trip]')) planTrip();
    else if (closest(e, '[data-guess]') && ends.from && ends.to) {
      editing = guessing = true;
      render();
      planner.setActive(active);
      planner.guess(ends.from, ends.to);
    }
  });

  /** The open way as a trip in the planner: from the start asked for (else its car park) along its line, to
   *  where the person is going when the line goes there (else to its end). */
  function planTrip(): void {
    if (!opened) return;
    const { key, way, pages } = opened;
    const [doc] = way.docs;
    const parts = trackParts(lineOf(way));
    if (!doc || !parts.length) return;
    const park = pages?.[0]?.parking?.[0] ?? way.parking;
    const from: PlanPoint | null =
      way.from_gap != null && ends.from ? ends.from : park && { at: [park.lon, park.lat], name: park.name };
    const to = way.to_gap != null && ends.to ? ends.to : null;
    const home = driveFrom();
    if (home) planner.setDriveFrom(home, home !== here);
    editing = following = true;
    guessing = false;
    render();
    planner.setActive(active);
    planner.follow(parts, from, to, {
      source: doc.source,
      id: doc.id,
      title: doc.title,
      color: colorOf(key) || (WAY_COLORS[0] ?? ''),
    });
  }
  // A line named in the list stands out on the map.
  body.addEventListener('pointerover', (e) => {
    const key = closest(e, '[data-way]')?.dataset.way ?? '';
    if (key === hover || opened) return;
    hover = key;
    drawLines();
  });
  body.addEventListener('pointerleave', () => {
    if (!hover) return;
    hover = '';
    drawLines();
  });
  // A report opens on its text, read from its own page the first time.
  body.addEventListener(
    'toggle',
    (e) => {
      const row = e.target as HTMLDetailsElement;
      const ref = row.dataset.report;
      if (!ref || !row.open || row.dataset.read) return;
      row.dataset.read = 'yes';
      const [source, id] = ref.split('/');
      const text = $('.way-report-body', row);
      api<DocDetail>(`/api/doc/${source}/outing/${id}`)
        .then((d) => (text.innerHTML = reportHtml(d)))
        .catch(() => {
          delete row.dataset.read;
          text.innerHTML =
            '<p class="empty">Impossible de lire cette sortie. Referme-la et rouvre-la pour réessayer.</p>';
        });
    },
    true,
  );

  // Over 3D terrain a point query finds no line: look in a small box around the pointer.
  const lineAt = (point: Point, r = 8): string => {
    const [hit]: (MapGeoJSONFeature | undefined)[] = map.getLayer('plan-found')
      ? map.queryRenderedFeatures(tapBox(point, r), { layers: ['plan-found'] })
      : [];
    return hit ? String(hit.properties.key) : '';
  };
  // A line pointed at on the map lights its card, as a card pointed at lights its line.
  let pointedAt = 0;
  map.on('mousemove', (e) => {
    if (!active || editing || opened || performance.now() - pointedAt < 40) return;
    pointedAt = performance.now();
    const key = lineAt(e.point, 6);
    if (key === hover) return;
    hover = key;
    drawLines();
    if (key) body.querySelector(`[data-way="${key}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });

  map.on('click', (e) => {
    if (!active || editing || e.defaultPrevented) return;
    // An end still to place comes first: the lines drawn from the first end cover where the second one goes.
    const missing = opened ? null : waitingEnd(ends, next);
    const hit = missing ? '' : lineAt(e.point);
    if (!missing && !hit) return; // nothing of Plan's here: the itinerary under the tap opens (catalog.ts)
    e.preventDefault();
    // A marker tapped is the place meant: the end stands on it and takes its name.
    if (missing) setEnd(missing, markAt(e.point) ?? { at: e.lngLat.toArray(), name: null });
    else openWay(hit);
  });

  function back(): boolean {
    if (editing || !opened) return false;
    opened = null;
    profile.hide();
    render();
    frame();
    return true;
  }

  // Out of the editor: its line goes, the two ends and their ways are still there.
  $('#plan-editor-back').addEventListener('click', () => {
    planner.cancel();
    planner.clear();
    editing = guessing = following = false;
    planner.setActive(false);
    profile.hide();
    render();
    frame();
    if (opened) void showLine(opened);
  });

  $('#plan-editor-head').addEventListener('click', (e) => {
    if (closest(e, '[data-parks]') && drawn) trip(drawn.from, drawn.to);
  });

  render();

  return {
    setActive(on: boolean): void {
      active = on;
      planner.setActive(on && editing);
      draw();
      if (on && opened && !editing) void showLine(opened);
    },
    tapHint(): string | null {
      if (!active) return null;
      if (editing) return `${tap()} pour ajouter un point à ta ligne`;
      const end = opened ? null : waitingEnd(ends, next);
      return end && `${tap()} pour ${end === 'from' ? 'partir d’ici' : 'aller ici'}`;
    },
    goTo(place): void {
      if (editing) $('#plan-editor-back').click();
      setEnd('to', { at: [place.lon, place.lat], name: place.name });
    },
    trip,
    edit(): void {
      editing = true;
      guessing = following = false;
      opened = null;
      render();
      planner.setActive(active);
    },
    refresh(): void {
      if (editing) void check();
      else void ask();
    },
    drawn(from, to): void {
      drawn = from && to ? { from, to } : null;
      void check();
    },
    back,
  };
}
