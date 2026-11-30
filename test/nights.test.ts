import test from 'node:test';
import assert from 'node:assert/strict';
import { dayIdeas, endsHere, namesPlace, nightOf } from '../web/src/nights.ts';
import type { DayIdea } from '../web/src/nights.ts';
import type { Checked } from '../web/src/wish.ts';

type Way = Checked & { title: string };
const way = (title: string, top: number | null, grade: string | null = null, climb: number | null = null): Way => ({
  title,
  source: 'c2c',
  activities: ['hiking'],
  height_diff_up: climb,
  elevation_max: top,
  orientations: [],
  grade,
  has_line: true,
});
const all = (): boolean => true;
const picks = (ideas: DayIdea<Way>[]): string[] => ideas.map((i) => `${i.why}:${i.doc.title}:${i.above}`);

test('a hut is guarded only while its warden is in, and taken as guarded when it does not say', () => {
  assert.equal(nightOf('hut', 'wardened'), 'guarded');
  assert.equal(nightOf('hut', null), 'guarded');
  for (const warden of ['always_accessible', 'no_warden', 'key_needed']) assert.equal(nightOf('hut', warden), 'open');
});

test('shelters are open, bivouac spots and camps are camps, gîtes are gîtes', () => {
  assert.equal(nightOf('shelter', null), 'open');
  assert.equal(nightOf('gite', null), 'gite');
  for (const kind of ['bivouac', 'camp_site', 'base_camp']) assert.equal(nightOf(kind, null), 'camp');
});

test('a summit is no place to sleep', () => {
  assert.equal(nightOf('summit', null), null);
});

test('a day from the hut: the highest top, the least climb, the easiest grade, each way once', () => {
  const ways = [way('Lake', 2350, 'T2'), way('Pass', 2700, 'T3'), way('Summit', 3100, 'T4'), way('Ridge', 2900, 'T5')];
  assert.deepEqual(picks(dayIdeas(2100, ways, all)), ['highest:Summit:1000', 'least:Lake:250']);
  const harder = [way('Lake', 2350, 'T3'), way('Pass', 2700, 'T2'), way('Summit', 3100, 'T4')];
  assert.deepEqual(picks(dayIdeas(2100, harder, all)), ['highest:Summit:1000', 'least:Lake:250', 'easiest:Pass:600']);
});

test('the ways that end at the hut are the ways up to it, not ideas for the day', () => {
  const ways = [way('From the valley', 2130), way('Summit', 3100)];
  assert.deepEqual(
    endsHere(2100, ways).map((d) => d.title),
    ['From the valley'],
  );
  assert.deepEqual(picks(dayIdeas(2100, ways, all)), ['highest:Summit:1000']);
  assert.deepEqual(dayIdeas(2100, [way('From the valley', 2130)], all), []);
});

test('one way from the hut is the only idea', () => {
  assert.deepEqual(picks(dayIdeas(2100, [way('Summit', 3100, 'T3')], all)), ['highest:Summit:1000']);
});

test('an ungraded way is never called the easiest', () => {
  const ways = [way('Summit', 3100), way('Pass', 2700), way('Lake', 2350)];
  assert.deepEqual(picks(dayIdeas(2100, ways, all)), ['highest:Summit:1000', 'least:Lake:250']);
});

test('a hut of unknown height gives no idea and no way up', () => {
  assert.deepEqual(dayIdeas(null, [way('Summit', 3100, 'T3')], all), []);
  assert.deepEqual(endsHere(null, [way('Summit', 3100)]), []);
});

test('a photo is of the place when its title names it, not when it names only what kind of place it is', () => {
  assert.equal(namesPlace('File:Vallon de Rosuel en direction de Peisey.JPG', 'Refuge de Rosuel'), true);
  assert.equal(namesPlace('File:Refuge_de_la_Leisse_2019.jpg', 'Refuge de la Leisse'), true);
  assert.equal(namesPlace('File:Gîte des Écrins.jpg', 'Gite des Ecrins'), true);
  assert.equal(namesPlace('File:Hippodamia notata (51708471777).jpg', 'Refuge de Rosuel'), false);
  assert.equal(namesPlace('File:Refuge du Goûter.jpg', 'Refuge de Rosuel'), false);
});

test('a tour of several days is no idea for a day, a long day up from the hut still is', () => {
  const plan = [way('Tour du Mont Blanc', 2540, 'T2', 8000), way('Aiguille', 3300, 'PD', 1300)];
  assert.deepEqual(picks(dayIdeas(2207, plan, all)), ['highest:Aiguille:1093']);
  assert.deepEqual(picks(dayIdeas(3051, [way('Mont Blanc', 4808, '3.1', 3555)], all)), ['highest:Mont Blanc:1757']);
});

test('ideas come from the ways within the filters when some are', () => {
  const ways = [way('Summit', 3100, 'T5'), way('Pass', 2700, 'T2')];
  assert.deepEqual(picks(dayIdeas(2100, ways, (d) => d.grade === 'T2')), ['highest:Pass:600']);
});
