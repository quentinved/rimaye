import test from 'node:test';
import assert from 'node:assert/strict';
import { fit, mineOn, mostUp, nextStep, toCsv } from '../web/src/me.ts';
import type { Done } from '../web/src/me.ts';

const did = (step: number, over: Partial<Done> = {}): Done => ({
  source: 'c2c',
  kind: 'route',
  id: step,
  title: `route ${step}`,
  activity: 'hiking',
  family: 'hike',
  step,
  day: '2026-07-01',
  ...over,
});

test('a route at or under the level stated is within reach, one step up is a stretch, two is over', () => {
  assert.equal(fit(2, 1, 0).tone, 'ok');
  assert.equal(fit(2, 2, 1).tone, 'ok');
  assert.equal(fit(2, 3, 1).tone, 'stretch');
  assert.equal(fit(2, 4, 2).tone, 'over');
});

test('someone who never did it starts on easy beginner terrain, and goes with someone where easy still asks experience', () => {
  assert.equal(fit(0, 1, 0).tone, 'ok');
  assert.equal(fit(0, 1, 1).tone, 'stretch'); // an easy glacier route
  assert.equal(fit(0, 1, null).tone, 'stretch');
  assert.equal(fit(0, 2, 0).tone, 'over');
});

test('a route nothing grades is not compared', () => {
  assert.equal(fit(3, 0, null).tone, 'unknown');
});

test('a day a third longer than the biggest one written down is a stretch whatever its grade', () => {
  assert.equal(fit(2, 1, 0, 1300, 1000).tone, 'ok');
  const long = fit(2, 1, 0, 1400, 1000);
  assert.equal(long.tone, 'stretch');
  assert.match(long.why, /plus grosse journée/);
  assert.equal(fit(2, 4, 2, 1400, 1000).tone, 'over');
  assert.equal(fit(2, 1, 0, 1400).tone, 'ok'); // nothing written down to compare with
});

test('the level is the one stated, else the hardest step of the logbook on that ground', () => {
  const done = [did(2), did(3), did(4, { family: 'rock' })];
  assert.equal(mineOn({ hike: 1 }, done, 'hike'), 1);
  assert.equal(mineOn({ hike: 0 }, done, 'hike'), 0);
  assert.equal(mineOn({}, done, 'hike'), 3);
  assert.equal(mineOn({}, done, 'snow'), undefined);
  assert.equal(mostUp([did(1, { up: 800 }), did(2, { up: 1200 }), did(2, { family: 'snow', up: 2000 })], 'hike'), 1200);
});

test('the next step comes after three routes at a step or harder, and never past the hardest', () => {
  assert.equal(nextStep([did(1), did(1)], 'hike'), null);
  assert.deepEqual(nextStep([did(1), did(1), did(2)], 'hike'), { from: 1, to: 2, count: 3 });
  assert.deepEqual(nextStep([did(2), did(2), did(3), did(1)], 'hike'), { from: 2, to: 3, count: 3 });
  assert.equal(nextStep([did(4), did(4), did(4)], 'hike'), null);
  assert.equal(nextStep([did(0), did(0), did(0)], 'hike'), null); // not graded: nothing to climb from
  assert.equal(nextStep([did(1), did(1), did(1)], 'snow'), null);
});

test('the logbook exports the latest first, with quotes doubled and a link to each route', () => {
  const csv = toCsv(
    [did(1, { day: '2026-06-01', title: 'Lac "Blanc"' }), did(2, { day: '2026-08-01', grade: 'T2', up: 900 })],
    'https://example.org',
  ).split('\r\n');
  assert.equal(csv[0], 'Date;Activité;Itinéraire;Cotation;Dénivelé (m);Lien');
  assert.equal(csv[1], '"2026-08-01";"Randonnée";"route 2";"T2";"900";"https://example.org/?doc=c2c/route/2"');
  assert.match(csv[2] ?? '', /"Lac ""Blanc"""/);
});
