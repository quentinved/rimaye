import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  byStart,
  driveAway,
  drivesFirst,
  endName,
  latestReports,
  noGpx,
  startNotes,
  waitingEnd,
  wayNotes,
  dayLegs,
  fromStart,
} from '../web/src/ways.ts';
import type { LngLat, ProfileSample } from '../web/src/geo.ts';
import type { DocCard, DocDetail, Place, RecentOuting, Way } from '../web/src/types.ts';

const doc = (source: string, up: number | null = 1300): DocCard => ({
  source,
  kind: 'route',
  id: 1,
  title: 'Grand Colon, Face Nord',
  activities: ['skitouring'],
  areas: ['Belledonne'],
  elevation_max: 2394,
  height_diff_up: up,
  grade: '4.1',
  orientations: ['N'],
  date: null,
  condition: null,
  author: null,
  lon: 5.93,
  lat: 45.16,
  has_line: true,
  url: '',
  license: 'CC-BY-SA-4.0',
  summary: null,
  photo: null,
});

const place = (id: number, name: string, lon = 5.9, lat = 45.17): Place => ({
  source: 'c2c',
  id,
  kind: 'access',
  name,
  names: [name],
  elevation: 1130,
  lon,
  lat,
  areas: null,
  routes: 0,
  url: null,
});

const way = (over: Partial<Way> = {}): Way => ({
  docs: [doc('skitour')],
  line: { type: 'LineString', coordinates: [] },
  line_from: null,
  passing: false,
  from_gap: null,
  to_gap: 12,
  starts_at: [5.9, 45.17],
  ends_at: [5.93, 45.16],
  reports: 0,
  last_report: null,
  parking: null,
  ...over,
});

test('a way says what put it where it is: who tells it and how many wrote about it', () => {
  const both = way({ docs: [doc('skitour'), doc('c2c')], reports: 261, last_report: '2020-05-30' });
  const [sites, reports] = wayNotes(both);
  assert.equal(sites, 'Sur Skitour et Camptocamp');
  assert.match(reports ?? '', /^261 sorties, la dernière le .*2020$/);
  assert.deepEqual(wayNotes(way()), ['Aucune sortie racontée']);
  assert.deepEqual(wayNotes(way({ reports: 1 })), ['1 sortie']);
});

test('a way says what is unsure about it: a borrowed track, no track, a gap to what was asked', () => {
  const track = { kind: 'outing' as const, id: 2, title: 'Sortie', author: 'A', date: null, license: '', url: '' };
  assert.ok(wayNotes(way({ line_from: track })).includes('Tracée d’après une seule trace GPS'));
  assert.equal(
    noGpx(way({ line: null, docs: [doc('c2c'), doc('skitour')] })),
    'Pas de GPX pour celui-ci\u00a0: personne n’a encore tracé sa ligne sur Camptocamp ou Skitour.',
  );
  assert.equal(noGpx(way()), null);
  const off = wayNotes(way({ from_gap: 668, to_gap: 199, passing: true }));
  assert.deepEqual(off.slice(1), [
    'Commence à 668 m de ton départ',
    'Passe à 199 m de ton arrivée',
    'Passe par là en route vers un autre sommet',
  ]);
  // Close enough is not worth a line.
  assert.deepEqual(wayNotes(way({ from_gap: 40, to_gap: 150 })), ['Aucune sortie racontée']);
});

test('the ways up a mountain are told by car park, the one people report from most first', () => {
  const granges = place(1, 'Les Granges de Freydière');
  const pre = place(2, 'Pré Raymond');
  const starts = byStart([
    way({ parking: pre, reports: 10 }),
    way({ parking: granges, reports: 150, docs: [doc('skitour', 1260)] }),
    way({ parking: null, starts_at: null, line: null, reports: 900 }),
    way({ parking: granges, reports: 100 }),
    // No trailhead on record, 100 m from another line's start: the same start.
    way({ parking: null, starts_at: [6.0, 45.2], reports: 5 }),
    way({ parking: null, starts_at: [6.001, 45.2005], reports: 5 }),
  ]);
  assert.deepEqual(
    starts.map((s) => [s.parking?.name ?? (s.at ? 'unnamed' : 'unknown'), s.ways.length, s.reports]),
    [
      ['Les Granges de Freydière', 2, 250],
      ['Pré Raymond', 1, 10],
      ['unnamed', 2, 10],
      // Nothing says where it starts: last, however much is written about it.
      ['unknown', 1, 900],
    ],
  );
  // fr-FR groups thousands with a narrow no-break space.
  assert.equal(startNotes(starts[0]!).replace(/\s/g, ' '), '2 lignes · ↑ 1 260–1 300 m · 250 sorties');
  assert.equal(startNotes(starts[1]!).replace(/\s/g, ' '), '1 ligne · ↑ 1 300 m · 10 sorties');
});

test('an end tapped on the map takes the name of the place it is on, or says it is near it', () => {
  const summit = place(3, 'Grand Colon', 6, 45);
  assert.equal(endName([6, 45.001], summit), 'Grand Colon');
  assert.equal(endName([6, 45.004], summit), 'Grand Colon (tout près)');
  assert.equal(endName([6, 45.02], summit), '45.0200, 6.0000');
  assert.equal(endName([6.12345, 45.98765], null), '45.9877, 6.1235');
});

test('a tap on the map gives the end asked for next, then the one still empty, then nothing', () => {
  const here = { at: [6, 45], name: null };
  assert.equal(waitingEnd({ from: null, to: null }, 'from'), 'from');
  assert.equal(waitingEnd({ from: null, to: null }, 'to'), 'to');
  assert.equal(waitingEnd({ from: here, to: null }, 'from'), 'to', 'the start is given: the tap is the goal');
  assert.equal(waitingEnd({ from: null, to: here }, 'to'), 'from');
  assert.equal(waitingEnd({ from: here, to: here }, 'from'), null);
});

test('the reports of a way both sites tell come together, the newest first, each with its site', () => {
  const outing = (id: number, date: string | null, source?: string): RecentOuting => ({
    id,
    title: `Sortie ${id}`,
    date,
    condition: null,
    author: null,
    url: '',
    ...(source && { source }),
  });
  const page = (list: RecentOuting[] | null): DocDetail =>
    ({ ...doc('c2c'), line: null, ratings: {}, recent_outings: list }) as DocDetail;
  const told = way({ docs: [doc('skitour'), doc('c2c')] });
  const reports = latestReports(
    told,
    [page([outing(1, '2026-03-01', 'skitour'), outing(2, null, 'skitour')]), page([outing(3, '2026-04-02')]), null],
    2,
  );
  // Camptocamp's own list does not say its source: it is the page's.
  assert.deepEqual(
    reports.map((r) => [r.id, r.source]),
    [
      [3, 'c2c'],
      [1, 'skitour'],
    ],
  );
  assert.deepEqual(latestReports(told, [null, page(null)]), []);
});

test('a line drawn from the top down is turned to read from its car park up', () => {
  const top: LngLat = [6.33, 46.02];
  const col: LngLat = [6.325, 46.021];
  const park: LngLat = [6.31, 46.03];
  const down = [
    [top, col],
    [col, park],
  ];
  assert.deepEqual(fromStart(down, park), [
    [park, col],
    [col, top],
  ]);
  const up = [
    [park, col],
    [col, top],
  ];
  assert.equal(fromStart(up, park), up, 'already from the car park');
  assert.equal(fromStart(up, null), up, 'nothing says where it starts');
});

test('a day splits at the top: the climb to it, then the rest of the line, or nothing when it stops there', () => {
  // 1 200 m at the car park, the top at 1 800 m 2.5 km along, back to 1 200 m at 4 km.
  const at = (d: number, e: number): ProfileSample => ({ lng: 6.3, lat: 46, d, e, slope: 20, part: 0 });
  const loop = [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000].map((d) =>
    at(d, d <= 2500 ? 1200 + (d / 2500) * 600 : 1800 - ((d - 2500) / 1500) * 600),
  );
  const day = dayLegs(loop, 4000, 'skitour');
  assert.equal(day?.top, 1800);
  assert.equal(day?.up.distance, 2500);
  assert.equal(day?.up.gain, 600);
  assert.ok((day?.up.hours ?? 0) > 0);
  assert.equal(day?.down?.distance, 1500);
  assert.equal(day?.down?.loss, 600);
  const toTop = loop.slice(0, 6);
  assert.equal(dayLegs(toTop, 2500, 'skitour')?.down, null, 'the line stops at the top');
  assert.equal(dayLegs([], 0, 'hike'), null, 'no profile, no day');
});

test('a home kilometres from every car park starts the day with a drive, a car park nearby does not', () => {
  const up = [way({ parking: place(7, 'Pré Long') }), way({ starts_at: [5.95, 45.18] })];
  const annecy: [number, number] = [6.129, 45.899];
  assert.equal(drivesFirst(annecy, { joins: [], to_goal: up }), true);
  assert.equal(drivesFirst([5.905, 45.171], { joins: [], to_goal: up }), false, 'some 500 m from Pré Long');
  assert.equal(drivesFirst(annecy, { joins: [way()], to_goal: up }), false, 'a line leaves from there');
  assert.equal(drivesFirst(annecy, { joins: [], to_goal: [] }), false, 'no car park to drive to');
});

test('a guess from a home is told how many lines start a drive away, and from how many car parks', () => {
  const pre = place(7, 'Pré Long');
  const up = [
    way({ parking: pre }),
    way({ parking: pre }),
    way({ starts_at: [5.95, 45.18] }),
    way({ starts_at: null }),
  ];
  const annecy: [number, number] = [6.129, 45.899];
  assert.equal(
    driveAway(annecy, { joins: [], to_goal: up }, 'ski de rando'),
    'Aucune ligne de ski de rando ne part près de ton départ\u00a0: 3 y mènent depuis 2 parkings, à rejoindre en voiture.',
    'the line nothing places is not counted',
  );
  assert.equal(
    driveAway(annecy, { joins: [], to_goal: [way({ parking: pre })] }, 'randonnée'),
    'Aucune ligne de randonnée ne part près de ton départ\u00a0: une y mène depuis 1 parking, à rejoindre en voiture.',
  );
  assert.equal(
    driveAway([5.905, 45.171], { joins: [], to_goal: up }, 'ski de rando'),
    null,
    'the guess starts by a line',
  );
});
