/** The admin page (/admin/): what each source brought, whether the sync keeps it fresh, and the database. */
import { LANES } from './roadmap.ts';
import { api, owner } from './sites/versant.ts';
import type { DocCard } from './types.ts';
import { activityLabel, closest, escapeHtml, fmtDate, placeKind } from './ui.ts';

/** The documents of one source and kind (`admin_docs` in store.rs). */
export interface DocCount {
  source: string;
  kind: 'route' | 'outing';
  docs: number;
  /** With a line of their own; `borrowed`: routes drawn with one of their outings' track. */
  lines: number;
  borrowed: number;
  /** Lines the source has that are not fetched yet. */
  lines_todo: number;
  photos: number;
  /** Stored in the last 24 hours, and in the last 7 days. */
  day: number;
  week: number;
  /** When one was last stored, and the newest outing's day. */
  stored: string | null;
  newest: string | null;
}

/** How many documents of a source fall on one day (YYYY-MM-DD). */
export interface DayCount {
  day: string;
  source: string;
  n: number;
}

export interface Latest {
  stored: string;
  card: DocCard;
}

export interface PlaceCount {
  source: string;
  kind: string;
  places: number;
  /** Crags whose own page was read for their count and grades. */
  read: number;
  /** Places that are another source's place too, shown as that one. */
  twins: number;
  stored: string | null;
}

/** One step of the hourly job. */
export interface Step {
  step: string;
  seconds: number;
  error: string | null;
}

/** The last run of a sync job (`run.<job>` in sync_state, written by `sync` in main.rs). */
export interface Run {
  job: string;
  started: string;
  finished: string;
  error: string | null;
  steps: Step[];
}

export interface Database {
  version: string;
  bytes: number;
  started: string;
  connections: number;
  migration: { version: number; description: string; at: string } | null;
  tables: { name: string; rows: number; bytes: number }[];
  runs: Run[];
  state: { key: string; value: string; at: string }[];
  /** The sync holding the lock now: `since` is when its connection opened. */
  running: { since: string; state: string | null; query: string | null; query_since: string | null } | null;
  feedback: { total: number; inbox: number; week: number; last: string | null };
  cards: Partial<Record<string, number>>;
}

/** What /api/board/admin answers. */
export interface Admin {
  at: string;
  server: { version: string; started: string };
  docs: { kinds: DocCount[]; stored: DayCount[] };
  latest: { days: DayCount[]; outings: Latest[]; routes: Latest[] };
  places: PlaceCount[];
  database: Database;
}

/** An access code to the features that read with the model, as /api/board/codes lists it. */
export interface AccessCode {
  id: number;
  who: string;
  made_at: string;
  used_at: string | null;
  revoked_at: string | null;
  month_micros: number;
}

export type Status = 'ok' | 'late' | 'failed' | 'unknown';

/** One line of "Is it working?": what was checked, the verdict, and what the verdict was read from. */
export interface Check {
  name: string;
  status: Status;
  detail: string;
}

const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// The hourly run takes about 50 minutes (40 of lines, then crags, ClimbingAway and Skitour): two hours without
// one ending means the timer stopped, unless a longer sync holds the lock.
const CRON_LATE = 2 * HOUR;
// Camptocamp is edited day and night; Skitour gets fewer outings, and almost none in summer.
const C2C_LATE = 6 * HOUR;
const SKITOUR_LATE = 3 * DAY;
// The mountain index and ClimbingAway's list are read again once a week.
const WEEKLY_LATE = 8 * DAY;

/** How long ago `iso` was: "just now", "14 min ago", "5 h ago", "3 days ago". */
export function ago(iso: string, now: number): string {
  const ms = now - Date.parse(iso);
  if (ms < MIN) return 'just now';
  if (ms < HOUR) return `${Math.floor(ms / MIN)} min ago`;
  if (ms < 2 * DAY) return `${Math.floor(ms / HOUR)} h ago`;
  return `${Math.floor(ms / DAY)} days ago`;
}

/** A duration given in seconds: "42 s", "12 min", "1 h 05". */
export function took(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const min = Math.round(seconds / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
}

/** A size in bytes: "64 KB", "38 MB", "1.1 GB". */
export function size(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  return `${u && v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u] ?? ''}`;
}

const seconds = (r: Run): number => (Date.parse(r.finished) - Date.parse(r.started)) / 1000;

const newest = (dates: readonly (string | null)[]): string | null =>
  dates.reduce<string | null>((a, d) => (d && (!a || Date.parse(d) > Date.parse(a)) ? d : a), null);

function hourly(cron: Run | undefined, running: Database['running'], now: number): Check {
  const name = 'Hourly sync';
  const busy = running ? ` · a sync is running, started ${ago(running.since, now)}` : '';
  if (!cron) return { name, status: 'unknown', detail: `No run recorded yet${busy}` };
  const ended = `Last run ended ${ago(cron.finished, now)}, after ${took(seconds(cron))}`;
  if (cron.error) return { name, status: 'failed', detail: `${ended}: ${cron.error}${busy}` };
  const late = !running && now - Date.parse(cron.finished) > CRON_LATE;
  return { name, status: late ? 'late' : 'ok', detail: ended + busy };
}

/** A source the hourly run reads in `step`: that step's outcome when the run has one, else how fresh its data is. */
function source(
  name: string,
  step: string,
  cron: Run | undefined,
  stored: string | null,
  lateAfter: number,
  now: number,
): Check {
  const fresh = stored ? `last document stored ${ago(stored, now)}` : 'nothing stored yet';
  const s = cron?.steps.find((x) => x.step === step);
  if (s?.error) return { name, status: 'failed', detail: `The hourly ${step} step failed: ${s.error} · ${fresh}` };
  if (s) return { name, status: 'ok', detail: `Read by the last hourly run in ${took(s.seconds)} · ${fresh}` };
  if (cron) return { name, status: 'unknown', detail: `Left out of the last hourly run · ${fresh}` };
  if (!stored) return { name, status: 'unknown', detail: 'Nothing stored yet' };
  const late = now - Date.parse(stored) > lateAfter;
  return { name, status: late ? 'late' : 'ok', detail: `No run recorded yet · ${fresh}` };
}

/** A list read again weekly: its `step` in the hourly run failing, or its last reading (`at`) over a week old. */
function weekly(
  name: string,
  step: string,
  cron: Run | undefined,
  at: string | undefined,
  now: number,
  late = WEEKLY_LATE,
): Check {
  const s = cron?.steps.find((x) => x.step === step);
  if (s?.error) return { name, status: 'failed', detail: `The hourly ${step} step failed: ${s.error}` };
  if (!at) return { name, status: 'unknown', detail: 'Not read yet' };
  return { name, status: now - Date.parse(at) > late ? 'late' : 'ok', detail: `Last read ${ago(at, now)}` };
}

/** Whether the sync keeps each source fresh, from the last runs it recorded and the newest documents stored. */
export function checks(a: Admin, now: number): Check[] {
  const db = a.database;
  const cron = db.runs.find((r) => r.job === 'cron');
  const stored = (src: string): string | null =>
    newest(a.docs.kinds.filter((d) => d.source === src).map((d) => d.stored));
  const at = (key: string): string | undefined => db.state.find((s) => s.key === key)?.at;
  const migration = db.migration ? ` · migration ${db.migration.version} (${db.migration.description})` : '';
  return [
    hourly(cron, db.running, now),
    source('Camptocamp', 'changes', cron, stored('c2c'), C2C_LATE, now),
    source('Skitour', 'skitour', cron, stored('skitour'), SKITOUR_LATE, now),
    weekly('Mountain index', 'waypoints', cron, at('c2c.waypoint.list_done'), now),
    weekly('ClimbingAway list', 'climbingaway', cron, at('climbingaway.index'), now),
    weekly('Skitourenguru routes', 'skitourenguru', cron, at('skitourenguru.done'), now),
    weekly('Parks’ routes (Geotrek)', 'geotrek', cron, at('geotrek.done'), now),
    weekly('OpenStreetMap routes', 'osm', cron, at('osm.done'), now),
    weekly('Ski resorts (OpenSkiMap)', 'openskimap', cron, at('openskimap.done'), now),
    weekly('swisstopo × SAC routes', 'swisstopo', cron, at('swisstopo.done'), now, 32 * DAY),
    weekly('SwitzerlandMobility routes', 'schweizmobil', cron, at('schweizmobil.done'), now, 32 * DAY),
    {
      name: 'Database',
      status: 'ok',
      detail: `PostgreSQL ${db.version} · ${size(db.bytes)} · ${db.connections} connections${migration}`,
    },
  ];
}

/** The `days` days up to `today` (YYYY-MM-DD), oldest first, with each source's count, 0 where it has none. */
export function perDay(
  rows: readonly DayCount[],
  days: number,
  today: string,
): { day: string; n: Map<string, number> }[] {
  const end = Date.parse(`${today}T00:00:00Z`);
  const bars = Array.from({ length: days }, (_, i) => ({
    day: new Date(end - (days - 1 - i) * DAY).toISOString().slice(0, 10),
    n: new Map<string, number>(),
  }));
  const byDay = new Map(bars.map((b) => [b.day, b.n]));
  for (const r of rows) byDay.get(r.day)?.set(r.source, (byDay.get(r.day)?.get(r.source) ?? 0) + r.n);
  return bars;
}

/** The top of a chart's axis: the smallest 1, 2 or 5 × 10ⁿ at or above `max`. */
export function axisTop(max: number): number {
  if (max <= 1) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 5, 10].map((m) => m * p).find((t) => t >= max) ?? 10 * p;
}

// ---- The page ----

const SOURCES: Record<string, string | undefined> = {
  c2c: 'Camptocamp',
  skitour: 'Skitour',
  climbingaway: 'ClimbingAway',
  swisstopo: 'swisstopo × SAC',
  skitourenguru: 'Skitourenguru',
  geotrek: 'Parks (Geotrek)',
  schweizmobil: 'SwitzerlandMobility',
  osm: 'OpenStreetMap',
  rimaye: 'Sent to Rimaye',
};
const sourceName = (s: string): string => SOURCES[s] ?? s;
// The two sources of documents, in the order of the categorical palette (admin.css): colour follows the source.
const SERIES = ['c2c', 'skitour'] as const;
const STATUS: Record<Status, [label: string, mark: string]> = {
  ok: ['OK', '✓'],
  late: ['Late', '!'],
  failed: ['Failed', '✕'],
  unknown: ['Unknown', '?'],
};
const REFRESH = 60e3; // the server keeps its answer a minute
const num = (v: number): string => v.toLocaleString('fr-FR');
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const time = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const when = (iso: string | null, now: number): string =>
  iso
    ? `<time datetime="${escapeHtml(iso)}" title="${escapeHtml(time(iso))}">${escapeHtml(ago(iso, now))}</time>`
    : '–';
const docName = (d: DocCount): string =>
  `${sourceName(d.source)} ${d.kind === 'route' ? (d.source === 'skitour' ? 'topos' : 'itineraries') : 'outings'}`;
const sum = (list: readonly DocCount[], pick: (d: DocCount) => number): number => list.reduce((s, d) => s + pick(d), 0);

function tile(label: string, value: string, sub: string): string {
  return `<div class="tile"><span class="tile-label">${escapeHtml(label)}</span><b>${escapeHtml(value)}</b><small>${sub}</small></div>`;
}

function tiles(a: Admin): string {
  const of = (kind: DocCount['kind']): DocCount[] => a.docs.kinds.filter((d) => d.kind === kind);
  const bySource = (list: readonly DocCount[]): string =>
    list.map((d) => `${escapeHtml(sourceName(d.source))} ${num(d.docs)}`).join(' · ');
  // A twin is shown as the place it is the twin of: it is not one more crag on the map.
  const crags = a.places.filter((p) => p.kind === 'climbing_outdoor').reduce((s, p) => s + p.places - p.twins, 0);
  const f = a.database.feedback;
  return `<section class="tiles" aria-label="In the database">
    ${tile('Itineraries', num(sum(of('route'), (d) => d.docs)), bySource(of('route')))}
    ${tile('Outings', num(sum(of('outing'), (d) => d.docs)), bySource(of('outing')))}
    ${tile('With a line', num(sum(a.docs.kinds, (d) => d.lines)), `+ ${num(sum(a.docs.kinds, (d) => d.borrowed))} routes drawn with an outing's track`)}
    ${tile('Places', num(a.places.reduce((s, p) => s + p.places, 0)), `${num(crags)} crags on the map`)}
    ${tile('Stored in 24 h', num(sum(a.docs.kinds, (d) => d.day)), `${num(sum(a.docs.kinds, (d) => d.week))} in 7 days`)}
    ${tile('Feedback to read', num(f.inbox), `${num(f.total)} in all · ${num(f.week)} this week · <a href="/?roadmap">Open the inbox</a>`)}
  </section>`;
}

function checkList(list: readonly Check[]): string {
  return `<ul class="checks">${list
    .map((c) => {
      const [label, mark] = STATUS[c.status];
      return `<li class="check is-${c.status}">
        <span class="mark" aria-hidden="true">${mark}</span>
        <span class="check-name">${escapeHtml(c.name)}</span>
        <span class="status">${label}</span>
        <span class="check-detail">${escapeHtml(c.detail)}</span>
      </li>`;
    })
    .join('')}</ul>`;
}

function running(r: Database['running'], now: number): string {
  if (!r) return '';
  const doing = r.query ? `: <code>${escapeHtml(r.query.replace(/\s+/g, ' ').slice(0, 160))}</code>` : '';
  return `<p class="running"><span class="pulse" aria-hidden="true"></span>A sync is running, started ${when(r.since, now)}, now ${escapeHtml(r.state ?? 'idle')}${doing}</p>`;
}

function runs(list: readonly Run[], now: number): string {
  if (!list.length)
    return '<p class="empty">No run recorded yet. Each <code>versant sync</code> job records its last run when it ends.</p>';
  const rows = list
    .map((r) => {
      const status: Status = r.error ? 'failed' : 'ok';
      const steps = r.steps
        .map(
          (s) =>
            `<span class="chip is-${s.error ? 'failed' : 'ok'}"${s.error ? ` title="${escapeHtml(s.error)}"` : ''}>${escapeHtml(s.step)} ${escapeHtml(took(s.seconds))}</span>`,
        )
        .join('');
      return `<tr>
        <td><code>${escapeHtml(r.job)}</code></td>
        <td>${when(r.finished, now)}</td>
        <td class="num">${escapeHtml(took(seconds(r)))}</td>
        <td><span class="badge is-${status}">${STATUS[status][0]}</span></td>
        <td>${steps}${r.error ? `<div class="error">${escapeHtml(r.error)}</div>` : ''}</td>
      </tr>`;
    })
    .join('');
  return `<div class="scroll"><table><thead><tr><th>Job</th><th>Ended</th><th class="num">Took</th><th>Result</th><th>Steps</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function sources(docs: readonly DocCount[], now: number): string {
  const rows = docs
    .map(
      (d) => `<tr>
        <th scope="row"><span class="key s-${escapeHtml(d.source)}" aria-hidden="true"></span>${escapeHtml(docName(d))}</th>
        <td class="num">${num(d.docs)}</td>
        <td class="num">${num(d.lines)}${d.borrowed ? ` <small>+ ${num(d.borrowed)}</small>` : ''}</td>
        <td class="num">${d.lines_todo ? num(d.lines_todo) : '–'}</td>
        <td class="num">${num(d.photos)}</td>
        <td class="num">${num(d.day)}</td>
        <td class="num">${num(d.week)}</td>
        <td>${when(d.stored, now)}</td>
        <td>${d.newest ? escapeHtml(fmtDate(d.newest, { year: 'always' })) : '–'}</td>
      </tr>`,
    )
    .join('');
  return `<div class="scroll"><table>
    <thead><tr><th></th><th class="num">Documents</th><th class="num">With a line <small>+ an outing's</small></th><th class="num">Lines to fetch</th>
      <th class="num">With a photo</th><th class="num">Stored 24 h</th><th class="num">7 days</th><th>Last stored</th><th>Newest outing</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function chart(id: string, rows: readonly DayCount[], days: number, today: string): string {
  const bars = perDay(rows, days, today);
  const total = (b: (typeof bars)[number]): number => SERIES.reduce((s, k) => s + (b.n.get(k) ?? 0), 0);
  const W = 720;
  const H = 200;
  const left = 40;
  const top = 8;
  const foot = 22;
  const max = axisTop(Math.max(...bars.map(total)));
  const y = (v: number): number => top + (H - top - foot) * (1 - v / max);
  const step = (W - left) / days;
  const width = Math.max(2, step - 3);
  const grid = [0, max / 2, max]
    .map(
      (v) =>
        `<line class="grid" x1="${left}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${left - 6}" y="${y(v) + 4}" text-anchor="end">${compact.format(v)}</text>`,
    )
    .join('');
  const marks = bars
    .map((b, i) => {
      const x = left + i * step + (step - width) / 2;
      let stacked = 0;
      let floor = y(0);
      const segments = SERIES.map((k) => {
        const v = b.n.get(k) ?? 0;
        if (!v) return '';
        stacked += v;
        // A 2 px gap of the surface between stacked segments; the topmost one ends rounded, away from the baseline.
        const base = floor === y(0) ? floor : floor - 2;
        const yTop = Math.min(y(stacked), base - 1);
        floor = yTop;
        const h = base - yTop;
        const r = stacked === total(b) ? Math.min(4, h, width / 2) : 0;
        const d = `M${x},${base}V${yTop + r}Q${x},${yTop} ${x + r},${yTop}H${x + width - r}Q${x + width},${yTop} ${x + width},${yTop + r}V${base}Z`;
        return `<path class="s-${k}" d="${d}"/>`;
      }).join('');
      const tip = `<b>${escapeHtml(fmtDate(b.day, { year: 'always' }))}</b>${SERIES.map((k) => `<span><i class="key s-${k}"></i>${sourceName(k)} ${num(b.n.get(k) ?? 0)}</span>`).join('')}`;
      const label =
        (days - 1 - i) % 7 === 0
          ? `<text class="axis" x="${x + width / 2}" y="${H - 6}" text-anchor="middle">${escapeHtml(fmtDate(b.day))}</text>`
          : '';
      return `${segments}${label}<rect class="hit" x="${left + i * step}" y="${top}" width="${step}" height="${H - top - foot}" data-tip="${escapeHtml(tip)}"/>`;
    })
    .join('');
  const totals = SERIES.map((k) => [k, bars.reduce((s, b) => s + (b.n.get(k) ?? 0), 0)] as const);
  const legend = totals
    .map(([k, v]) => `<span><i class="key s-${k}" aria-hidden="true"></i>${sourceName(k)} <b>${num(v)}</b></span>`)
    .join('');
  const table = bars
    .map(
      (b) =>
        `<tr><td>${escapeHtml(fmtDate(b.day, { year: 'always' }))}</td>${SERIES.map((k) => `<td class="num">${num(b.n.get(k) ?? 0)}</td>`).join('')}</tr>`,
    )
    .join('');
  const summary = totals.map(([k, v]) => `${sourceName(k)} ${num(v)}`).join(', ');
  return `<div class="chart" id="${id}">
    <div class="legend">${legend}</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(`${days} days: ${summary}`)}">${grid}${marks}</svg>
    <div class="tip" hidden></div>
    <details><summary>As a table</summary><div class="scroll"><table><thead><tr><th>Day</th>${SERIES.map((k) => `<th class="num">${sourceName(k)}</th>`).join('')}</tr></thead><tbody>${table}</tbody></table></div></details>
  </div>`;
}

function latest(list: readonly Latest[], now: number, by: 'day' | 'stored'): string {
  if (!list.length) return '<p class="empty">Nothing yet.</p>';
  return `<ol class="latest">${list
    .map(({ stored, card: c }) => {
      const what = [
        c.activities[0] ? activityLabel(c.activities[0]) : '',
        by === 'day' && c.date ? fmtDate(c.date) : '',
        c.areas?.[0] ?? '',
      ].filter(Boolean);
      return `<li>
        <span class="key s-${escapeHtml(c.source)}" aria-hidden="true"></span>
        <span class="latest-main">
          <a href="/?doc=${escapeHtml(`${c.source}/${c.kind}/${c.id}`)}" target="_blank" rel="noopener">${escapeHtml(c.title)}</a>
          <small>${escapeHtml(what.join(' · '))}${what.length ? ' · ' : ''}stored ${when(stored, now)}</small>
        </span>
        <a class="out" href="${escapeHtml(c.url)}" target="_blank" rel="noopener">${escapeHtml(sourceName(c.source))}</a>
      </li>`;
    })
    .join('')}</ol>`;
}

function places(list: readonly PlaceCount[], now: number): string {
  const rows = list
    .map(
      (p) => `<tr>
        <td>${escapeHtml(sourceName(p.source))}</td>
        <td>${escapeHtml(placeKind(p.kind))} <small><code>${escapeHtml(p.kind)}</code></small></td>
        <td class="num">${num(p.places)}</td>
        <td class="num">${p.kind === 'climbing_outdoor' ? num(p.read) : '–'}</td>
        <td class="num">${p.twins ? num(p.twins) : '–'}</td>
        <td>${when(p.stored, now)}</td>
      </tr>`,
    )
    .join('');
  return `<div class="scroll tall"><table><thead><tr><th>Source</th><th>Kind</th><th class="num">Places</th><th class="num">Pages read</th><th class="num">Twins</th><th>Last stored</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function database(a: Admin, now: number): string {
  const db = a.database;
  const facts: [string, string][] = [
    ['Server', `Versant ${escapeHtml(a.server.version)}, started ${when(a.server.started, now)}`],
    ['PostgreSQL', `${escapeHtml(db.version)}, started ${when(db.started, now)}`],
    ['Size', escapeHtml(size(db.bytes))],
    ['Connections', num(db.connections)],
    [
      'Last migration',
      db.migration
        ? `${db.migration.version}: ${escapeHtml(db.migration.description)}, applied ${when(db.migration.at, now)}`
        : '–',
    ],
    [
      'Roadmap',
      `${LANES.map((l) => `${l.title} ${num(db.cards[l.id] ?? 0)}`).join(' · ')} · <a href="/?roadmap">Open</a>`,
    ],
  ];
  const tables = db.tables
    .map(
      (t) =>
        `<tr><td><code>${escapeHtml(t.name)}</code></td><td class="num">${num(t.rows)}</td><td class="num">${escapeHtml(size(t.bytes))}</td></tr>`,
    )
    .join('');
  return `<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    <div class="scroll"><table><thead><tr><th>Table</th><th class="num">Rows <small>(estimate)</small></th><th class="num">Size</th></tr></thead><tbody>${tables}</tbody></table></div>`;
}

function state(list: Database['state'], now: number): string {
  if (!list.length) return '<p class="empty">Empty.</p>';
  const rows = list
    .map(
      (s) =>
        `<tr><td><code>${escapeHtml(s.key)}</code></td><td class="value"><code>${escapeHtml(s.value)}</code></td><td>${when(s.at, now)}</td></tr>`,
    )
    .join('');
  return `<div class="scroll"><table><thead><tr><th>Key</th><th>Value</th><th>Written</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

const section = (title: string, body: string, wide = false, note = ''): string =>
  `<section class="panel${wide ? ' wide' : ''}"><h2>${title}</h2>${note ? `<p class="note">${note}</p>` : ''}${body}</section>`;

/** The access codes given: for whom, made, last used, what the model cost under it this month, and a button to
 *  take it back. */
export function codesTable(list: readonly AccessCode[], now: number): string {
  if (!list.length) return '<p class="empty">No code given yet.</p>';
  const rows = list
    .map(
      (c) => `<tr${c.revoked_at ? ' class="revoked"' : ''}><th>${escapeHtml(c.who)}</th>
        <td>${when(c.made_at, now)}</td><td>${when(c.used_at, now)}</td>
        <td class="num">$${(c.month_micros / 1e6).toFixed(2)}</td>
        <td>${c.revoked_at ? `taken back ${when(c.revoked_at, now)}` : `<button type="button" class="refresh" data-revoke="${c.id}">Take back</button>`}</td></tr>`,
    )
    .join('');
  return `<div class="scroll"><table><thead><tr><th>For</th><th>Made</th><th>Last used</th><th class="num">This month</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function page(a: Admin, now: number): string {
  const list = checks(a, now);
  const bad = list.filter((c) => c.status === 'late' || c.status === 'failed').length;
  // The server's day may be ahead of UTC (Postgres in local time): the charts end on the later of the two.
  const today = (rows: readonly DayCount[]): string =>
    rows.reduce((t, r) => (r.day > t ? r.day : t), a.at.slice(0, 10));
  return `
    <p class="verdict is-${bad ? 'failed' : 'ok'}" role="status">${bad ? `${bad} ${bad === 1 ? 'check needs' : 'checks need'} a look` : 'Everything checked is working'}</p>
    ${running(a.database.running, now)}
    ${tiles(a)}
    <div class="grid">
      ${section('Is it working?', checkList(list), false, 'Read from the runs the sync records and the newest documents stored.')}
      ${section('Last sync runs', runs(a.database.runs, now))}
      ${section('Sources', sources(a.docs.kinds, now), true)}
      ${section('Outings by day', chart('chart-outings', a.latest.days, 30, today(a.latest.days)), false, 'The last 30 days, by the day people were out.')}
      ${section('Written by the sync', chart('chart-stored', a.docs.stored, 14, today(a.docs.stored)), false, 'The last 14 days; a document counts on the day it was last stored.')}
      ${section('Latest outings', latest(a.latest.outings, now, 'day'))}
      ${section('New itineraries', latest(a.latest.routes, now, 'stored'), false, 'The newest of each source, by their number there.')}
      ${section('Places', places(a.places, now))}
      ${section('Database', database(a, now))}
      ${section('Sync state', state(a.database.state, now), true, 'What the sync jobs keep between runs, as stored (long values cut).')}
    </div>`;
}

/** Fills `root` with the admin page, and keeps it fresh while it is in sight. */
export function createAdmin(root: HTMLElement): void {
  root.innerHTML = `<header class="top">
      <h1><a href="/">Rimaye</a> admin</h1>
      <span class="updated" aria-live="polite"></span>
      <button type="button" class="refresh">Refresh</button>
    </header>
    <p class="problem" role="alert" hidden></p>
    <div class="body"><p class="empty">Reading the database…</p></div>
    <section class="panel wide codes" hidden>
      <h2>AI access codes</h2>
      <p class="note">A code opens the confidence reading, the sentence search and the assistant to the browser that opens its link. It is shown once: the server keeps only its hash.</p>
      <form class="code-form"><input name="who" required maxlength="80" placeholder="For whom" aria-label="For whom" autocomplete="off"> <button class="refresh">Make a code</button></form>
      <p class="made" role="status" hidden></p>
      <div class="code-list"></div>
    </section>
    <footer class="foot">Only the owner sees this page. It reads, counts the feedback without showing it, and writes only the access codes.</footer>`;
  const body = root.querySelector<HTMLElement>('.body');
  const updated = root.querySelector<HTMLElement>('.updated');
  const problem = root.querySelector<HTMLElement>('.problem');
  const button = root.querySelector<HTMLButtonElement>('.refresh');
  if (!body || !updated || !problem || !button) return;

  let loading = false;
  const load = async (): Promise<void> => {
    if (loading) return;
    loading = true;
    button.disabled = true;
    root.setAttribute('aria-busy', 'true');
    try {
      // Asked first: a stranger is told where the owner signs in, not that the server is down.
      const { owner } = await api<{ owner: boolean }>('/api/board/session');
      problem.hidden = true;
      if (!owner) {
        body.innerHTML =
          '<p class="empty">Only the owner reads this page: <a href="/?roadmap=owner">sign in</a>, then come back.</p>';
        return;
      }
      const a = await api<Admin>('/api/board/admin');
      body.innerHTML = page(a, Date.now());
      await showCodes();
      updated.textContent = `Read at ${new Date(a.at).toLocaleTimeString()}`;
      problem.hidden = true;
    } catch (e) {
      problem.textContent = `The server did not answer: ${e instanceof Error ? e.message : String(e)}. Trying again in a minute.`;
      problem.hidden = false;
    } finally {
      loading = false;
      button.disabled = false;
      root.removeAttribute('aria-busy');
    }
  };

  const codes = root.querySelector<HTMLElement>('.codes');
  const codeList = root.querySelector<HTMLElement>('.code-list');
  const made = root.querySelector<HTMLElement>('.made');
  const showCodes = async (): Promise<void> => {
    if (!codes || !codeList) return;
    codeList.innerHTML = codesTable(await api<AccessCode[]>('/api/board/codes'), Date.now());
    codes.hidden = false;
  };
  root.querySelector<HTMLFormElement>('.code-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const who = String(new FormData(form).get('who') ?? '').trim();
    if (!who || !made) return;
    owner<{ who: string; code: string }>('POST', '/api/board/codes', { who })
      .then(async (c) => {
        const link = `${location.origin}/#acces=${c.code}`;
        made.innerHTML = `Link for ${escapeHtml(c.who)}, shown this once: <code>${escapeHtml(link)}</code> <button type="button" class="refresh" data-copy="${escapeHtml(link)}">Copy</button>`;
        made.hidden = false;
        form.reset();
        await showCodes();
      })
      .catch((err: unknown) => {
        made.textContent = `No code made: ${err instanceof Error ? err.message : String(err)}`;
        made.hidden = false;
      });
  });
  root.addEventListener('click', (e) => {
    const copy = closest<HTMLButtonElement>(e, '[data-copy]');
    if (copy) void navigator.clipboard.writeText(copy.dataset.copy ?? '').then(() => (copy.textContent = 'Copied'));
    const revoke = closest<HTMLButtonElement>(e, '[data-revoke]');
    if (revoke) {
      revoke.disabled = true;
      void owner('DELETE', `/api/board/codes/${revoke.dataset.revoke}`).then(
        showCodes,
        () => (revoke.disabled = false),
      );
    }
  });

  button.addEventListener('click', () => void load());
  setInterval(() => {
    if (document.visibilityState === 'visible') void load();
  }, REFRESH);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void load();
  });

  // One tooltip per chart, following the day under the pointer.
  root.addEventListener('pointermove', (e) => {
    const hit = closest<SVGRectElement>(e, '.hit');
    const chartEl = (e.target as Element | null)?.closest<HTMLElement>('.chart');
    const tip = chartEl?.querySelector<HTMLElement>('.tip');
    for (const t of root.querySelectorAll<HTMLElement>('.tip')) if (t !== tip || !hit) t.hidden = true;
    if (!hit || !chartEl || !tip) return;
    tip.innerHTML = hit.dataset.tip ?? '';
    tip.hidden = false;
    const box = chartEl.getBoundingClientRect();
    const x = e.clientX - box.left;
    tip.style.left = `${Math.min(Math.max(x, 70), box.width - 70)}px`;
    tip.style.top = `${e.clientY - box.top - 12}px`;
  });
  root.addEventListener('pointerleave', () => {
    for (const t of root.querySelectorAll<HTMLElement>('.tip')) t.hidden = true;
  });

  void load();
}
