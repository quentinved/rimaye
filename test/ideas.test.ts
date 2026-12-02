import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVITIES,
  areaBox,
  circle,
  gradeOn,
  inArea,
  nextPick,
  rankIdeas,
  rankTakeoffs,
  seasonNote,
  takeoffOf,
  thinNote,
  whyRoute,
  whyTakeoff,
  windHours,
} from '../web/src/ideas.ts';
import type { Activity, Area, Ask, IdeaDoc, Takeoff } from '../web/src/ideas.ts';
import type { DaySummary } from '../web/src/wind.ts';
import { haversine } from '../web/src/geo.ts';
import type { LngLat } from '../web/src/geo.ts';

const activity = (id: string): Activity => {
  const a = ACTIVITIES.find((x) => x.id === id);
  assert.ok(a, id);
  return a;
};

const AIGUILLE: LngLat = [6.45, 45.9];
const AROUND: Area = { center: AIGUILLE, radius: 10_000 };

let nextId = 1;
const route = (grade: string, extra: Partial<IdeaDoc> = {}): IdeaDoc => ({
  source: 'c2c',
  kind: 'route',
  id: nextId++,
  title: `Voie ${grade}`,
  activities: ['rock_climbing'],
  areas: ['Bornes - Aravis'],
  elevation_max: 2100,
  height_diff_up: 300,
  grade,
  orientations: ['S'],
  date: null,
  condition: null,
  author: null,
  lon: AIGUILLE[0],
  lat: AIGUILLE[1],
  has_line: false,
  url: '',
  license: 'CC-BY-SA-4.0',
  summary: null,
  photo: null,
  rank: 3,
  reports: 0,
  last_report: null,
  last_condition: null,
  in_season: null,
  ...extra,
});

const ask = (extra: Partial<Ask> = {}): Ask => ({
  activity: activity('rock'),
  cap: '6a',
  month: 7,
  area: AROUND,
  today: '2026-07-10',
  ...extra,
});

test('a route harder than the grade asked is never suggested', () => {
  const picks = rankIdeas([route('6a+'), route('5c')], ask());
  assert.deepEqual(
    picks.map((p) => p.grade),
    ['5c'],
  );
});

test('a route outside the circle is left out', () => {
  const far = route('5c', { lon: 6.7, lat: 45.9 }); // some 20 km east
  assert.equal(rankIdeas([far], ask()).length, 0);
});

test('a grade close to the one asked comes before a much easier one', () => {
  const [first] = rankIdeas([route('3c'), route('5c+')], ask());
  assert.equal(first?.grade, '5c+');
});

test('routes people did around the month asked come first', () => {
  const winterOnly = route('5c', { reports: 6, in_season: 0, last_report: '2026-02-01' });
  const summer = route('5c', { reports: 6, in_season: 5, last_report: '2025-08-01' });
  assert.equal(rankIdeas([winterOnly, summer], ask())[0]?.doc, summer);
});

test('a route reported lately comes before one last done long ago', () => {
  const old = route('5c', { reports: 3, last_report: '2015-07-01' });
  const recent = route('5c', { reports: 3, last_report: '2026-06-20' });
  assert.equal(rankIdeas([old, recent], ask({ month: null }))[0]?.doc, recent);
});

test('a route with no grade on the scale asked comes last and says so', () => {
  const ungraded = route('AD', { reports: 12, last_report: '2026-07-01', has_line: true });
  const graded = route('5b');
  const picks = rankIdeas([ungraded, graded], ask());
  assert.equal(picks.at(-1)?.doc, ungraded);
  assert.equal(picks.at(-1)?.grade, '');
  assert.match(thinNote(picks.at(-1)!), /no grade/);
});

test('a route nobody reported on and with no track is marked as little known', () => {
  const [pick] = rankIdeas([route('5c')], ask());
  assert.ok(pick);
  assert.match(thinNote(pick), /little is known/);
  const [known] = rankIdeas([route('5c', { reports: 2 })], ask());
  assert.equal(thinNote(known!), '');
});

test('the grade is read from the part of the headline on the scale asked', () => {
  assert.equal(gradeOn({ activities: ['skitouring'], grade: '2.3 · PD+' }, activity('ski')), '2.3');
  assert.equal(gradeOn({ activities: ['mountain_climbing'], grade: '2.3 · PD+' }, activity('alpine')), 'PD+');
  assert.equal(gradeOn({ activities: ['via_ferrata'], grade: 'K3' }, activity('ferrata')), 'Hard');
  assert.equal(gradeOn({ activities: ['via_ferrata'], grade: null }, activity('ferrata')), '');
});

test('activities with no scale of their own are capped on the four steps', () => {
  const ferrata = (grade: string): IdeaDoc => route(grade, { activities: ['via_ferrata'] });
  const picks = rankIdeas([ferrata('K2'), ferrata('K4')], ask({ activity: activity('ferrata'), cap: 'Moderate' }));
  assert.deepEqual(
    picks.map((p) => p.doc.grade),
    ['K2'],
  );
});

test('the why of a route says its grade against the one asked and how far it is', () => {
  const [pick] = rankIdeas([route('5c', { lon: 6.5 })], ask());
  assert.equal(whyRoute(pick!, ask()), 'Graded 5c, within your 6a, 3.9 km from the middle of your circle.');
  const inRegion = ask({ area: { ...AROUND, name: 'Aravis' } });
  assert.equal(whyRoute(pick!, inRegion), 'Graded 5c, within your 6a, in Aravis.');
});

test('the season note counts only what the trip reports say', () => {
  assert.equal(seasonNote(route('5c'), 7), 'Nobody has reported on it yet on Camptocamp or Skitour.');
  assert.equal(
    seasonNote(route('5c', { reports: 8, in_season: 5 }), 7),
    '5 of its 8 trip reports are from around July.',
  );
  assert.equal(
    seasonNote(route('5c', { reports: 4, in_season: 1 }), 7),
    '1 of its 4 trip reports is from around July.',
  );
  assert.equal(
    seasonNote(route('5c', { reports: 3, in_season: 3 }), 7),
    'All 3 of its trip reports are from around July.',
  );
  assert.equal(
    seasonNote(route('5c', { reports: 4, in_season: 0 }), 1),
    'None of its 4 trip reports is from around January.',
  );
  assert.equal(seasonNote(route('5c', { reports: 4 }), null), '4 trip reports on record.');
});

test('the next pick is a kilometre from those on screen, else the next best', () => {
  const at = (key: string, lon: number): { key: string; at: LngLat } => ({ key, at: [lon, 45.9] });
  const a = at('a', 6.45);
  const sameCrag = at('b', 6.4501);
  const elsewhere = at('c', 6.5);
  assert.equal(nextPick([a, sameCrag, elsewhere], [a], new Set(['a'])), elsewhere);
  assert.equal(nextPick([a, sameCrag], [a], new Set(['a'])), sameCrag);
  assert.equal(nextPick([a], [a], new Set(['a'])), undefined);
});

test('a region holds what its outline holds, and its box is the outline’s', () => {
  const square: LngLat[] = [
    [6, 45],
    [7, 45],
    [7, 46],
    [6, 46],
    [6, 45],
  ];
  const region: Area = { center: [6.5, 45.5], radius: 70_000, rings: [square], name: 'Square' };
  assert.ok(inArea([6.5, 45.5], region));
  assert.ok(!inArea([7.2, 45.5], region));
  assert.equal(areaBox(region), '6.0000,45.0000,7.0000,46.0000');
});

test('a circle is drawn at its radius all round', () => {
  for (const p of circle(AIGUILLE, 5000, 12)) assert.ok(Math.abs(haversine(AIGUILLE, p) - 5000) < 25);
});

const site = (id: number, extra: Partial<Takeoff> = {}): Takeoff => ({
  id,
  name: `Site ${id}`,
  city: '',
  at: AIGUILLE,
  alt: 1500,
  ok: 0b0100_0000, // W
  nok: 0,
  ...extra,
});
const day = (level: DaySummary['level'], flyable: [number, number][] = []): DaySummary => ({
  level,
  label: level === 'good' ? 'Wind fits' : 'Wrong direction',
  dir: 'W',
  min: 6,
  max: 14,
  gust: 22,
  flyable,
});

test('take-offs whose wind fits the longest come first, a closed one never', () => {
  const days = new Map([
    [1, day('bad')],
    [2, day('good', [[11, 12]])],
    [3, day('good', [[10, 15]])],
  ]);
  const ranked = rankTakeoffs([site(1), site(2), site(3)], days, AROUND);
  assert.deepEqual(
    ranked.map((p) => p.site.id),
    [3, 2, 1],
  );
  assert.equal(
    whyTakeoff(ranked[0]!, 'tomorrow'),
    'The forecast wind fits it tomorrow 10–16 h: 6 to 14 km/h, gusts 22.',
  );
  assert.equal(
    takeoffOf({ suid: 9, flying_functions_text: 'décollage', status: 'interdit', latitude: 45, longitude: 6 }),
    null,
  );
  assert.equal(takeoffOf({ suid: 9, flying_functions_text: 'atterrissage', latitude: 45, longitude: 6 }), null);
  assert.deepEqual(
    takeoffOf({
      suid: 9,
      toponym: 'COL DE LA FORCLAZ',
      flying_functions_text: 'décollage',
      latitude: 45.8,
      longitude: 6.2,
      wind_orientations_ok: 'O;NO',
    }),
    { id: 9, name: 'Col De La Forclaz', city: '', at: [6.2, 45.8], alt: 0, ok: 0b1100_0000, nok: 0 },
  );
});

test('the wind hours of a day are those worth flying, from the hour given on', () => {
  const time = ['2026-07-10T07:00', '2026-07-10T09:00', '2026-07-10T14:00', '2026-07-10T20:00', '2026-07-11T10:00'];
  const hourly = {
    time,
    wind_speed_10m: [5, 6, 12, 20, 8],
    wind_direction_10m: [270, 270, 280, 300, 260],
    wind_gusts_10m: [9, 10, 20, 30, null],
  };
  assert.deepEqual(
    windHours(hourly, '2026-07-10').map((h) => h.h),
    [9, 14],
  );
  assert.deepEqual(
    windHours(hourly, '2026-07-10', 12).map((h) => h.h),
    [14],
  );
  const [next] = windHours(hourly, '2026-07-11');
  assert.ok(next && Number.isNaN(next.gust));
});
