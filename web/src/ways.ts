// Plan: say where the day starts, where it goes, or both, and see the lines Camptocamp and Skitour hold for it,
// found and put in order by the server (/api/plan). Both ends: the ways from one to the other. A mountain
// alone: the car parks it is climbed from. A car park alone: where its lines go. A way opens with its car park,
// its arrival and its latest trip reports. Where nobody wrote the line, Versant draws its own (planner.ts).
import { haversine, formatDuration, lineParts } from './geo.ts';
import type { LngLat } from './geo.ts';
import { facts } from './difficulty.ts';
import { placeSearch } from './place-search.ts';
import { DISCIPLINES } from './routing.ts';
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
} from './ui.ts';
import type { GeoJSONSource, Map as MapLibreMap, MapGeoJSONFeature, Marker } from 'maplibre-gl';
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
}

/** Plan, as the app drives it. */
export interface WaysPlan {
  /** Plan on or off: a tap on the map gives an end only while it is on. */
  setActive(on: boolean): void;
  /** Where the day goes: a place's "Plan a route". */
  goTo(place: Pick<Place, 'name' | 'lon' | 'lat'>): void;
  /** The planner took a line to edit. */
  edit(): void;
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
/** How near its place an end has to be to take its name, and to be said near it. */
const AT_M = 200;
const NEAR_M = 500;

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
const SITES: Record<string, string | undefined> = { c2c: 'Camptocamp', skitour: 'Skitour' };
const site = (source: string): string => SITES[source] ?? source;

/** What put a way where it is in its list, and how well it fits what was asked: said under its name. */
export function wayNotes(way: Way): string[] {
  const sites = [...new Set(way.docs.map((d) => site(d.source)))];
  const last = relDays(way.last_report);
  // A day further back is a date: "the last on 12 Mar".
  const when = last && (last === fmtDate(way.last_report) ? `on ${last}` : last.toLowerCase());
  return [
    sites.length > 1 && `On ${sites.join(' and ')}`,
    way.reports > 0
      ? `${plural(way.reports, 'trip report')}${when ? `, the last ${when}` : ''}`
      : 'No trip report on record',
    !way.line ? 'No track on record' : way.line_from && 'Drawn from one GPS track',
    (way.from_gap ?? 0) > TOLD_FROM_M && `Starts ${fmtM(way.from_gap ?? 0)} from your start`,
    (way.to_gap ?? 0) > TOLD_FROM_M && `Comes within ${fmtM(way.to_gap ?? 0)} of where you are going`,
    way.passing && 'Passes there on its way to another top',
  ].filter((note): note is string => !!note);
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

/** A start in one line: how many lines leave it, how much they climb, how many people wrote about them. */
export function startNotes(start: Start): string {
  const climbs = start.ways.flatMap((w) => w.docs[0]?.height_diff_up ?? []);
  const [low, high] = [Math.min(...climbs), Math.max(...climbs)];
  return [
    plural(start.ways.length, 'line'),
    climbs.length && `↑ ${low === high ? fmtM(low) : `${fmtM(low).replace(' m', '')}–${fmtM(high)}`}`,
    start.reports > 0 && plural(start.reports, 'trip report'),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What an end is called once the server said which place stands there: its name on the spot, "near" it
 *  a little way off, else where it is. It reads after "from" and "to". */
export function endName(at: LngLat, place: Place | null): string {
  const d = place ? haversine(at, [place.lon, place.lat]) : Infinity;
  if (place && d <= AT_M) return place.name;
  if (place && d <= NEAR_M) return `near ${place.name}`;
  return `${at[1].toFixed(4)}, ${at[0].toFixed(4)}`;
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

type EndName = 'from' | 'to';
type ListName = 'joins' | 'to_goal' | 'from_start';

/** The way whose sheet is open: its pages come a moment after it, its figures once its profile is read. */
interface Opened {
  key: string;
  way: Way;
  pages: (DocDetail | null)[] | null;
  stats: ProfileStats | null;
}

export function createWays(map: MapLibreMap, { planner, profile, open, spotlight }: WaysOptions): WaysPlan {
  const ends: Record<EndName, PlanPoint | null> = { from: null, to: null };
  /** The end a tap on the map gives. */
  let next: EndName = 'from';
  let found: Ways | null = null;
  let failed = '';
  let asking: AbortController | undefined;
  let opened: Opened | null = null;
  let hover = '';
  let active = false;
  /** The planner has the panel: with Versant's own line (`guessing`) or with one the person brought. */
  let editing = false;
  let guessing = false;
  let pins: Marker[] = [];
  /** The map's own lines are stepping back for the ways found. */
  let lit = false;
  const body = $('#ways-body');
  const tap = (): string => (matchMedia('(hover: none)').matches ? 'Tap' : 'Click');

  // ---- What was found ----

  /** The lists on screen for the ends given, the main one first. */
  function lists(): ListName[] {
    if (ends.from && ends.to) return ['joins', 'to_goal', 'from_start'];
    return ends.to ? ['to_goal'] : ends.from ? ['from_start'] : [];
  }
  function wayAt(key: string): Way | undefined {
    const [list, i] = key.split('.');
    return found?.[list as ListName]?.[Number(i)];
  }
  const keyOf = (list: ListName, way: Way): string => `${list}.${found?.[list].indexOf(way)}`;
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
    const start = from && (way.parking?.name ?? (way.starts_at ? '' : 'a start nothing records'));
    return `<button type="button" class="card way" data-way="${key}">
      <span class="card-bar" style="background:${activityColor(doc.activities[0])}"></span>
      <span class="card-body">
        ${first ? '<em class="way-first">Look at this one first</em>' : ''}
        <b>${escapeHtml(doc.title)}</b>
        ${others.map((d) => `<small>${escapeHtml(site(d.source))} calls it “${escapeHtml(d.title)}”</small>`).join('')}
        ${start ? `<small>From ${escapeHtml(start)}</small>` : ''}
        <span class="facts">${facts(doc)}</span>
        <small class="way-notes">${wayNotes(way).map(escapeHtml).join(' · ')}</small>
      </span>
      <span class="way-sites">${sites.map((s) => sourceBadge(s)).join('')}</span>
    </button>`;
  }

  const GUESS = `<button type="button" class="card way guess" data-guess>
      <span class="card-body">
        <b>The Versant line 🤷</b>
        <small class="way-notes">Nobody wrote this one. A computer draws it from the paths on the map and the angle of the slopes, and it has never set foot up there.</small>
      </span>
    </button>`;
  const ORDER =
    '<p class="plan-note">In this order: the lines people reported on lately, the ones most written about, those both sites tell, those that fit your two points best. How hard a line is does not count: read its grade.</p>';

  function listHtml(): string {
    const { from, to } = ends;
    const sport = DISCIPLINES[planner.discipline()].label.toLowerCase();
    if (!from && !to)
      return `<p class="hint">Type a place or ${tap().toLowerCase()} the map. <b>Both ends</b>: the lines that join them. <b>A mountain alone</b>: the car parks it is climbed from. <b>A car park alone</b>: where its lines go.</p>`;
    // Without the catalogue (the static preview, a phone offline) Versant can still draw its own line.
    if (failed)
      return `<p class="empty">The lines of Camptocamp and Skitour could not be read: ${escapeHtml(failed)}.</p>${from && to ? GUESS : ''}`;
    if (!found) return '<div class="skeleton"></div><div class="skeleton short"></div><div class="skeleton"></div>';
    const cards = (list: ListName, opts: { first?: boolean; from?: boolean } = {}): string =>
      found?.[list].map((w, i) => wayCard(w, `${list}.${i}`, { ...opts, first: !!opts.first && i === 0 })).join('') ??
      '';
    const a = from?.name ?? 'your start';
    const b = to?.name ?? 'there';
    if (from && to) {
      const { joins, to_goal, from_start } = found;
      return `${title(`From ${a} to ${b}`)}
        ${joins.length ? cards('joins', { first: joins.length > 1 }) : `<p class="empty">No ${sport} line on Camptocamp or Skitour joins these two points.</p>`}
        ${GUESS}
        ${joins.length > 1 ? ORDER : ''}
        ${to_goal.length ? title(`To ${b} from another start`) + cards('to_goal', { from: true }) : ''}
        ${from_start.length ? title(`Also from ${a}`) + cards('from_start') : ''}`;
    }
    if (to) {
      const starts = byStart(found.to_goal);
      if (!starts.length)
        return `<p class="empty">No ${sport} line on Camptocamp or Skitour reaches this place. Try another activity, or give a start and let Versant draw its own.</p>`;
      return `${title(`To ${b}: where to start`, plural(starts.length, 'start'))}
        ${starts
          .map(
            (start, i) => `<section class="way-start">
              <header>
                <i class="plan-wp start">P</i>
                <span><b>${escapeHtml(start.parking?.name ?? (start.at ? 'Where the line starts' : 'Start not on record'))}</b>
                  <small>${[start.parking?.elevation && fmtM(start.parking.elevation), startNotes(start)].filter(Boolean).join(' · ')}</small></span>
                ${start.at ? `<button type="button" class="pill" data-start="${i}">Start here</button>` : ''}
              </header>
              ${start.ways.map((w) => wayCard(w, keyOf('to_goal', w))).join('')}
            </section>`,
          )
          .join('')}`;
    }
    return found.from_start.length
      ? `${title(`From ${a}`, plural(found.from_start.length, 'line'))}${cards('from_start')}
         <p class="plan-note">Most reported first. Say where you are going to see only the lines that go there.</p>`
      : `<p class="empty">No ${sport} line on Camptocamp or Skitour starts here. Try another activity, or say where you are going and let Versant draw its own.</p>`;
  }

  function reportRow(o: Report): string {
    const cond = CONDITIONS[o.condition ?? ''];
    return `<details class="way-report" data-report="${escapeHtml(`${o.source}/${o.id}`)}">
      <summary>
        <span><b>${cond ? `<i class="dot" style="background:${cond.color}" title="${cond.label} conditions, as rated by the author"></i>` : ''}${escapeHtml(relDays(o.date) || 'No date')}</b>
          <small>${escapeHtml([o.title, o.author && `by ${o.author}`].filter(Boolean).join(' · '))}</small></span>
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
      ['Weather', live?.weather],
      ['Report', live?.description ?? live?.summary ?? d.summary],
      ['Timing', live?.timing],
    ]
      .map(([head, text]) => [head, renderText(text)])
      .filter(([, html]) => html)
      .map(([head, html]) => `<h4>${head}</h4>${html}`)
      .join('');
    return `${cond ? `<p class="note">${escapeHtml(d.author ?? 'The author')} rated the conditions <b>${cond.label.toLowerCase()}</b>: one person's view of one day.</p>` : ''}
      <div class="text">${told || '<p>This report has no text.</p>'}</div>
      <p class="credit">${d.author ? `${escapeHtml(d.author)} on ` : ''}<a href="${escapeHtml(d.url)}" target="_blank" rel="noopener">${escapeHtml(site(d.source))}</a> · ${escapeHtml(d.license)}
        · <button type="button" class="park-show" data-page="${escapeHtml(`${d.source}/outing/${d.id}`)}">Its page and track</button></p>`;
  }

  // What the line adds up to as it is drawn: a track there and back counts both ways.
  const statsHtml = (stats: ProfileStats | null): string =>
    stats
      ? [
          ['Distance', fmtKm(stats.distance)],
          ['Ascent', fmtM(stats.gain)],
          ['Time', `≈ ${formatDuration(stats.hours)}`],
        ]
          .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
          .join('')
      : '';

  function sheetHtml({ way, pages, stats }: Opened): string {
    const [doc] = way.docs;
    if (!doc) return '';
    const act = doc.activities[0];
    const park = pages?.[0]?.parking?.[0] ?? way.parking;
    const reports = pages && latestReports(way, pages);
    const line = lineOf(way);
    const gaps = wayNotes(way).filter((note) => /^(Starts|Comes|Passes)/.test(note));
    return `<article class="detail way-sheet">
      <div class="view-bar"><button type="button" class="back" data-back><span>${ICON.back}</span>All the ways</button></div>
      <header class="detail-head">
        <p class="eyebrow" style="color:${activityColor(act)}">${escapeHtml(activityLabel(act ?? ''))}</p>
        <h2 tabindex="-1">${escapeHtml(doc.title)}</h2>
        <span class="facts big">${facts(doc)}</span>
      </header>
      <dl class="stat-grid" id="way-stats">${statsHtml(stats)}</dl>
      ${!line && pages ? '<p class="note">Neither site has a track for this line: its page says where it goes.</p>' : ''}
      ${gaps.length ? `<p class="note">${gaps.map(escapeHtml).join(' · ')}.</p>` : ''}
      <section>
        <h3>Car park and arrival</h3>
        ${
          park
            ? parkingRow(
                `P · ${park.name}`,
                park.elevation ? fmtM(park.elevation) : '',
                [park.lon, park.lat],
                park.name,
              )
            : way.starts_at
              ? parkingRow('P · Where the line starts', 'No trailhead on record here', way.starts_at, doc.title)
              : ''
        }
        <div class="park"><span><b>▲ ${escapeHtml(arrival(way))}</b>${doc.elevation_max ? `<small>${fmtM(doc.elevation_max)} at the top of the line</small>` : ''}</span></div>
      </section>
      <section>
        <h3>Trip reports</h3>
        ${
          !reports
            ? '<div class="skeleton"></div><div class="skeleton short"></div>'
            : reports.length
              ? reports.map(reportRow).join('')
              : '<p class="empty">Nobody reported on this line on Camptocamp or Skitour yet.</p>'
        }
      </section>
      <section>
        <h3>The whole page</h3>
        ${way.docs
          .map(
            (d) =>
              `<button type="button" class="way-page" data-page="${escapeHtml(`${d.source}/route/${d.id}`)}">${sourceBadge(d.source)}<span>${escapeHtml(d.title)}<small>Description, photos, GPX, fly-over, the drive there</small></span></button>`,
          )
          .join('')}
      </section>
      ${way.line_from ? `<p class="credit">The line drawn is the GPS track of <a href="${escapeHtml(way.line_from.url)}" target="_blank" rel="noopener">${escapeHtml(way.line_from.title)}</a>${way.line_from.author ? ` by ${escapeHtml(way.line_from.author)}` : ''} (${escapeHtml(way.line_from.license)}).</p>` : ''}
    </article>`;
  }

  /** What stands at the top of a way: where the person is going, when the way goes there. */
  const arrival = (way: Way): string => (way.to_gap != null && ends.to?.name) || 'The top of the line';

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
  }

  function render(): void {
    $('#ways').hidden = editing;
    $('#plan-editor').hidden = !editing;
    $('#plan-editor-head').innerHTML = guessing
      ? `<h3 class="section-title">The Versant line 🤷</h3><p class="plan-note">Nobody wrote this one: a computer drew it from the paths on the map and the angle of the slopes, and it has never set foot up there. Drag a point to move it, ${tap().toLowerCase()} the line to bend it.</p>`
      : '<h3 class="section-title">Your line</h3>';
    renderEnds();
    body.innerHTML = opened ? sheetHtml(opened) : listHtml();
    draw();
  }

  // ---- The map ----

  function banner(): void {
    if (active && editing) return; // the editor says its own
    const el = $('#plan-banner');
    el.classList.remove('busy');
    const missing = !ends[next] ? next : !ends.from ? 'from' : !ends.to ? 'to' : null;
    el.textContent =
      !active || opened || !missing
        ? ''
        : `${tap()} where you ${missing === 'from' ? 'start' : 'are going'}${ends.from || ends.to ? ', or pick a line' : ''}`;
    map.getCanvas().style.cursor = active && !opened && missing ? 'crosshair' : '';
  }

  function pin(kind: 'start' | 'end', at: LngLat, label: string): Marker {
    const el = document.createElement('div');
    el.className = `place-pin way-pin ${kind}`;
    el.innerHTML = `<b>${escapeHtml(label)}</b><i></i>`;
    return new maplibregl.Marker({ element: el, anchor: 'bottom', opacityWhenCovered: '1' }).setLngLat(at).addTo(map);
  }

  /** How a way is drawn among the others: open, hovered in the list, or the one to look at first. */
  function stateOf(key: string): string {
    if (opened) return key === opened.key ? 'open' : 'faint';
    const first = ends.from && ends.to && (found?.joins.length ?? 0) > 1 ? 'joins.0' : '';
    return key === hover ? 'hover' : key === first ? 'first' : '';
  }

  function drawLines(): void {
    const shown = active && !editing ? lists() : [];
    // Absent until the map's style is in: Plan is drawn once before that.
    map.getSource<GeoJSONSource>('plan-found')?.setData({
      type: 'FeatureCollection',
      features: shown.flatMap((list) =>
        (found?.[list] ?? []).flatMap((way, i) => {
          const key = `${list}.${i}`;
          const geometry = lineOf(way);
          return geometry ? [{ type: 'Feature' as const, properties: { key, state: stateOf(key) }, geometry }] : [];
        }),
      ),
    });
  }

  function draw(): void {
    drawLines();
    for (const p of pins) p.remove();
    pins = [];
    banner();
    const told = !active || editing ? [] : opened ? [opened.way] : lists().flatMap((list) => found?.[list] ?? []);
    if (told.length || lit) spotlight(told.length ? told.flatMap((way) => way.docs) : null);
    lit = told.length > 0;
    if (!active || editing) return;
    if (opened) {
      const { way, pages } = opened;
      const park = pages?.[0]?.parking?.[0] ?? way.parking;
      const start: LngLat | null = park ? [park.lon, park.lat] : way.starts_at;
      if (start) pins.push(pin('start', start, `P · ${park?.name ?? 'Start'}`));
      pins.push(pin('end', way.ends_at, `▲ ${arrival(way)}`));
      return;
    }
    if (ends.from) pins.push(pin('start', ends.from.at, `P · ${ends.from.name ?? 'Start'}`));
    if (ends.to) pins.push(pin('end', ends.to.at, `▲ ${ends.to.name ?? 'Going there'}`));
    // A mountain alone: a P where each of its starts is, to take as the start.
    if (ends.to && !ends.from && found)
      for (const start of byStart(found.to_goal)) {
        if (!start.at) continue;
        const el = document.createElement('button');
        el.className = 'plan-wp start way-park';
        el.textContent = 'P';
        el.title = `${start.parking?.name ?? 'Where the line starts'}: ${startNotes(start)}`;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          startFrom(start);
        });
        pins.push(new maplibregl.Marker({ element: el, opacityWhenCovered: '1' }).setLngLat(start.at).addTo(map));
      }
  }

  /** The map on what was found: the ends and the lines of the main list. */
  function frame(): void {
    const [main] = lists();
    const shown = opened ? [opened.way] : main ? (found?.[main] ?? []) : [];
    const points: LngLat[] = [
      ...(opened ? [] : [ends.from?.at, ends.to?.at].filter((p) => !!p)),
      ...shown.flatMap((way) => [...lineParts(lineOf(way)).flat(), ...(way.starts_at ? [way.starts_at] : [])]),
    ];
    const [one] = points;
    if (!one) return;
    if (points.length === 1)
      return void map.flyTo({ center: one, zoom: Math.max(map.getZoom(), 12.5), duration: 1200, essential: true });
    const bounds = points.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(one, one));
    map.fitBounds(bounds, { padding: fitPadding(), maxZoom: 14.5, pitch: 50, duration: 1200, essential: true });
  }

  function startFrom(start: Start): void {
    if (start.at) setEnd('from', { at: start.at, name: start.parking?.name ?? null });
  }

  function openWay(key: string): void {
    const way = wayAt(key);
    if (!way) return;
    const mine: Opened = (opened = { key, way, pages: null, stats: null });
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

  /** The profile under the map, and the figures it gives the sheet. */
  async function showLine(mine: Opened): Promise<void> {
    const parts = lineParts(lineOf(mine.way));
    if (!parts.length) return profile.hide();
    const stats = await profile.show(parts, { activity: planner.discipline(), title: mine.way.docs[0]?.title });
    if (opened !== mine || !stats) return;
    mine.stats = stats;
    // Only its own tiles: a report open below stays open.
    const tiles = body.querySelector('#way-stats');
    if (tiles) tiles.innerHTML = statsHtml(stats);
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
    else if (closest(e, '[data-guess]') && ends.from && ends.to) {
      editing = guessing = true;
      render();
      planner.setActive(active);
      planner.guess(ends.from, ends.to);
    }
  });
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
          text.innerHTML = '<p class="empty">This report could not be read. Close it and open it again to retry.</p>';
        });
    },
    true,
  );

  map.on('click', (e) => {
    if (!active || editing || e.defaultPrevented) return;
    // Over 3D terrain a point query finds no line: look in a small box around the pointer.
    const [hit]: (MapGeoJSONFeature | undefined)[] = map.queryRenderedFeatures(
      [
        [e.point.x - 8, e.point.y - 8],
        [e.point.x + 8, e.point.y + 8],
      ],
      { layers: ['plan-found'] },
    );
    if (hit) return openWay(String(hit.properties.key));
    const missing = !ends[next] ? next : !ends.from ? 'from' : !ends.to ? 'to' : null;
    if (!opened && missing) setEnd(missing, { at: e.lngLat.toArray(), name: null });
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
    editing = guessing = false;
    planner.setActive(false);
    profile.hide();
    render();
    frame();
  });

  render();

  return {
    setActive(on: boolean): void {
      active = on;
      planner.setActive(on && editing);
      draw();
      if (on && opened && !editing) void showLine(opened);
    },
    goTo(place): void {
      if (editing) $('#plan-editor-back').click();
      setEnd('to', { at: [place.lon, place.lat], name: place.name });
    },
    edit(): void {
      editing = true;
      guessing = false;
      opened = null;
      render();
      planner.setActive(active);
    },
    refresh(): void {
      if (!editing) void ask();
    },
    back,
  };
}
