import test from 'node:test';
import assert from 'node:assert/strict';
import { ago, axisTop, checks, codesTable, perDay, size, took } from '../web/src/admin.ts';
import type { AccessCode, Admin, Check, DocCount, Run } from '../web/src/admin.ts';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const before = (ms: number): string => new Date(NOW - ms).toISOString();
const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const docs = (source: string, stored: string | null): DocCount => ({
  source,
  kind: 'outing',
  docs: 10,
  lines: 2,
  borrowed: 0,
  lines_todo: 0,
  photos: 0,
  day: 1,
  week: 3,
  stored,
  newest: null,
});

const cron = (over: Partial<Run> = {}): Run => ({
  job: 'cron',
  started: before(HOUR),
  finished: before(10 * MIN),
  error: null,
  steps: [
    { step: 'changes', seconds: 12, error: null },
    { step: 'lines', seconds: 2400, error: null },
    { step: 'climbingaway', seconds: 300, error: null },
    { step: 'skitour', seconds: 40, error: null },
  ],
  ...over,
});

const admin = (
  runs: Run[],
  over: Partial<Admin['database']> = {},
  docsList = [docs('c2c', before(HOUR)), docs('skitour', before(DAY))],
): Admin => ({
  at: new Date(NOW).toISOString(),
  server: { version: '0.2.0', started: before(DAY) },
  docs: { kinds: docsList, stored: [] },
  latest: { days: [], outings: [], routes: [] },
  places: [],
  database: {
    version: '17.2',
    bytes: 1.2e9,
    started: before(DAY),
    connections: 4,
    migration: { version: 14, description: 'crag facts', at: before(DAY) },
    tables: [],
    runs,
    state: [
      { key: 'c2c.waypoint.list_done', value: '', at: before(2 * DAY) },
      { key: 'climbingaway.index', value: '{}', at: before(3 * DAY) },
      { key: 'skitourenguru.done', value: '', at: before(DAY) },
      { key: 'swisstopo.done', value: '', at: before(20 * DAY) },
      { key: 'geotrek.done', value: '', at: before(2 * DAY) },
      { key: 'schweizmobil.done', value: '', at: before(20 * DAY) },
      { key: 'osm.done', value: '', at: before(HOUR) },
      { key: 'openskimap.done', value: '', at: before(2 * DAY) },
    ],
    running: null,
    feedback: { total: 0, inbox: 0, week: 0, last: null },
    cards: {},
    ...over,
  },
});

const verdict = (list: Check[], name: string): Check => {
  const c = list.find((x) => x.name === name);
  assert.ok(c, `no check named ${name}`);
  return c;
};

test('a recent hourly run without errors says everything is working', () => {
  const list = checks(admin([cron()]), NOW);
  assert.deepEqual(
    list.map((c) => c.status),
    ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok'],
  );
  assert.match(verdict(list, 'Hourly sync').detail, /ended 10 min ago, after 50 min/);
});

test('an hourly run that ended over two hours ago is late, unless a sync holds the lock', () => {
  const old = cron({ started: before(4 * HOUR), finished: before(3 * HOUR) });
  assert.equal(verdict(checks(admin([old]), NOW), 'Hourly sync').status, 'late');
  const busy = admin([old], { running: { since: before(2 * HOUR), state: 'active', query: null, query_since: null } });
  assert.equal(verdict(checks(busy, NOW), 'Hourly sync').status, 'ok');
});

test('a failed step fails its source and the run, and says why', () => {
  const run = cron({
    error: 'the skitour step failed: daily Skitour quota reached',
    steps: [
      { step: 'changes', seconds: 12, error: null },
      { step: 'skitour', seconds: 3, error: 'daily Skitour quota reached' },
    ],
  });
  const list = checks(admin([run]), NOW);
  assert.equal(verdict(list, 'Hourly sync').status, 'failed');
  assert.equal(verdict(list, 'Skitour').status, 'failed');
  assert.match(verdict(list, 'Skitour').detail, /quota reached/);
  assert.equal(verdict(list, 'Camptocamp').status, 'ok');
});

test('a source the hourly run leaves out is unknown, not late', () => {
  const run = cron({ steps: [{ step: 'changes', seconds: 12, error: null }] });
  assert.equal(verdict(checks(admin([run]), NOW), 'Skitour').status, 'unknown');
});

test('without a recorded run, a source is judged by its newest document', () => {
  const list = checks(admin([], {}, [docs('c2c', before(7 * HOUR)), docs('skitour', before(2 * DAY))]), NOW);
  assert.equal(verdict(list, 'Hourly sync').status, 'unknown');
  assert.equal(verdict(list, 'Camptocamp').status, 'late');
  assert.equal(verdict(list, 'Skitour').status, 'ok');
  assert.equal(verdict(checks(admin([], {}, []), NOW), 'Skitour').status, 'unknown');
});

test('a weekly list read over eight days ago is late, and one never read is unknown', () => {
  const state = [{ key: 'c2c.waypoint.list_done', value: '', at: before(9 * DAY) }];
  const list = checks(admin([cron()], { state }), NOW);
  assert.equal(verdict(list, 'Mountain index').status, 'late');
  assert.equal(verdict(list, 'ClimbingAway list').status, 'unknown');
});

test('durations, ages and sizes read as people say them', () => {
  assert.equal(took(42), '42 s');
  assert.equal(took(12 * 60), '12 min');
  assert.equal(took(65 * 60), '1 h 05');
  assert.equal(ago(before(20e3), NOW), 'just now');
  assert.equal(ago(before(14 * MIN), NOW), '14 min ago');
  assert.equal(ago(before(30 * HOUR), NOW), '30 h ago');
  assert.equal(ago(before(3 * DAY), NOW), '3 days ago');
  assert.equal(size(512), '512 B');
  assert.equal(size(65536), '64 KB');
  assert.equal(size(1178442775), '1.1 GB');
});

test('the days of a chart run up to today, oldest first, with no day missing', () => {
  const bars = perDay(
    [
      { day: '2026-11-30', source: 'c2c', n: 5 },
      { day: '2026-12-02', source: 'skitour', n: 2 },
      { day: '2026-11-01', source: 'c2c', n: 99 },
    ],
    3,
    '2026-12-02',
  );
  assert.deepEqual(
    bars.map((b) => b.day),
    ['2026-11-30', '2026-12-01', '2026-12-02'],
  );
  assert.equal(bars[0]?.n.get('c2c'), 5);
  assert.equal(bars[1]?.n.size, 0);
  assert.equal(bars[2]?.n.get('skitour'), 2);
});

test('a chart axis ends on a round number at or above the highest bar', () => {
  assert.equal(axisTop(0), 1);
  assert.equal(axisTop(7), 10);
  assert.equal(axisTop(120), 200);
  assert.equal(axisTop(371979), 500000);
  assert.equal(axisTop(500), 500);
});

test('an access code given can be taken back, one taken back cannot, and names are escaped', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const code = (id: number, who: string, revoked_at: string | null): AccessCode => ({
    id,
    who,
    made_at: '2026-12-16T12:00:00Z',
    used_at: null,
    revoked_at,
    month_micros: 123_456,
  });
  const html = codesTable([code(2, '<Paul>', null), code(1, 'Léa', '2026-12-17T11:00:00Z')], now);
  assert.match(html, /data-revoke="2"/);
  assert.doesNotMatch(html, /data-revoke="1"/);
  assert.match(html, /&lt;Paul&gt;/);
  assert.match(html, /\$0\.12/);
  assert.equal(codesTable([], now), '<p class="empty">No code given yet.</p>');
});
