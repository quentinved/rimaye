import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bookingSaid,
  dayIdeas,
  endsHere,
  namesPlace,
  nightOf,
  openOn,
  pickHut,
  seasonWords,
} from '../web/src/nights.ts';
import type { DayIdea, Keeping, Periods } from '../web/src/nights.ts';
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

type Hut = Keeping & { name: string };
const hut = (name: string, season: Periods | null, winter_room: boolean | null = null, warden = 'wardened'): Hut => ({
  name,
  kind: 'hut',
  warden,
  season,
  winter_room,
});
const SUMMER: Periods = [[615, 915]];

test('a hut is open while its warden is in, then by its winter room, and closed without one', () => {
  assert.equal(openOn(hut('A', SUMMER), 801), 'kept');
  assert.equal(openOn(hut('A', SUMMER, true), 1202), 'room');
  assert.equal(openOn(hut('A', SUMMER, false), 1202), 'closed');
  assert.equal(openOn({ kind: 'gite', season: SUMMER }, 1202), 'closed');
});

test('what the pages do not say stays unknown rather than closed', () => {
  assert.equal(openOn(hut('A', null), 1202), 'unknown');
  assert.equal(openOn(hut('A', null, true), 1202), 'open');
  assert.equal(openOn(hut('A', null, null, 'always_accessible'), 1202), 'open');
  assert.equal(openOn(hut('A', SUMMER, null, 'always_accessible'), 1202), 'room');
  assert.equal(openOn(hut('A', SUMMER), 1202), 'unknown');
  assert.equal(openOn(hut('A', []), 801), 'unknown');
});

test('shelters, camps and huts nobody keeps are always open, a locked one asks for its key', () => {
  assert.equal(openOn({ kind: 'shelter' }, 101), 'free');
  assert.equal(openOn({ kind: 'bivouac' }, 101), 'free');
  assert.equal(openOn(hut('A', null, null, 'no_warden'), 101), 'free');
  assert.equal(openOn(hut('A', SUMMER, null, 'key_needed'), 101), 'key');
  assert.equal(openOn(hut('A', SUMMER, null, 'key_needed'), 801), 'kept');
});

test('a season reads as dates, one across the new year as one', () => {
  assert.equal(
    seasonWords([
      [318, 501],
      [526, 924],
    ]),
    'du 18 mars au 1er mai et du 26 mai au 24 septembre',
  );
  assert.equal(
    seasonWords([
      [101, 415],
      [615, 915],
      [1225, 1231],
    ]),
    'du 15 juin au 15 septembre et du 25 décembre au 15 avril',
  );
  assert.equal(seasonWords([[101, 1231]]), 'toute l’année');
});

test('a booking is needed or advised only when the words say so', () => {
  assert.equal(bookingSaid(['Réservation Obligatoire (s’y prendre tôt)']), 'needed');
  assert.equal(bookingSaid([null, 'Dal 27 dicembre al 3 maggio - prenotazione obbligatoria']), 'needed');
  assert.equal(bookingSaid(['Il est dorénavant conseillé de réserver votre nuitée']), 'advised');
  assert.equal(bookingSaid(['Réservation vivement conseillée en été']), 'advised');
  assert.equal(bookingSaid(['Gardé de mi-juin à mi-septembre', undefined]), null);
});

test('the Huts card skips closed huts, and says when none around has its warden in', () => {
  const [shut, room, kept, far] = [
    hut('Shut', SUMMER, false),
    hut('Room', SUMMER, true),
    hut('Kept', [[1201, 1231]]),
    hut('Far', SUMMER, true),
  ];
  const near = [shut, room, kept, far];
  const none = (): boolean => false;
  assert.deepEqual(pickHut(near, 1202, { skip: none }), { hut: room, noWarden: false, closed: 1 });
  assert.equal(pickHut(near, 1202, { skip: (p) => p !== far }).noWarden, true);
  assert.deepEqual(pickHut([shut], 1202, { skip: none }), { hut: null, noWarden: false, closed: 1 });
});

test('Surprise me picks among the nearest open ones, never one skipped', () => {
  const near = Array.from({ length: 20 }, (_, i) => hut(`H${i}`, null, null, 'no_warden'));
  assert.equal(pickHut(near, 101, { skip: () => false, random: () => 0 }).hut?.name, 'H0');
  assert.equal(pickHut(near, 101, { skip: () => false, random: () => 0.99 }).hut?.name, 'H11');
  assert.equal(pickHut(near, 101, { skip: (p) => p.name === 'H0', random: () => 0 }).hut?.name, 'H1');
});
