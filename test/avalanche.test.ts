import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dangerZones, dayWord } from '../web/src/avalanche.ts';

test('a bera without problems is read from its highest rating and the aspects attached to it', () => {
  // FR-05 on 2026-12-03, as avalanche.report gives Météo-France's BERA.
  const aspects = ['N', 'NE', 'E', 'W', 'NW'];
  const zones = dangerZones({
    dangerRatings: [
      { mainValue: 'low', aspects, elevation: { upperBound: '2000' }, validTimePeriod: 'all_day' },
      { mainValue: 'moderate', aspects, elevation: { lowerBound: '2000' }, validTimePeriod: 'all_day' },
    ],
  });
  assert.equal(zones.length, 1);
  assert.deepEqual(zones[0]?.aspects, aspects);
  assert.deepEqual(zones[0]?.ele, [2000, null]);
  assert.match(zones[0]?.label ?? '', /^Limité au-dessus de 2\s000 m en N NE E O NO$/);
});

test('a bulletin with problems gives one zone per problem, a favourable situation none', () => {
  const zones = dangerZones({
    dangerRatings: [{ mainValue: 'moderate' }],
    avalancheProblems: [
      {
        problemType: 'persistent_weak_layers',
        aspects: ['N', 'NE'],
        elevation: { lowerBound: '2400', upperBound: '2900' },
      },
      { problemType: 'gliding_snow', aspects: ['E', 'SE', 'S', 'SW', 'W'], elevation: { upperBound: '2400' } },
      { problemType: 'favourable_situation' },
    ],
  });
  assert.deepEqual(
    zones.map((z) => [z.aspects, z.ele]),
    [
      [
        ['N', 'NE'],
        [2400, 2900],
      ],
      [
        ['E', 'SE', 'S', 'SW', 'W'],
        [null, 2400],
      ],
    ],
  );
  assert.match(zones[0]?.label ?? '', /^Sous-couche fragile persistante entre 2\s400 m et 2\s900 m en N NE$/);
});

test('all eight aspects, none named and the treeline put no limit', () => {
  const all = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const [zone] = dangerZones({
    avalancheProblems: [{ problemType: 'wind_slab', aspects: all, elevation: { lowerBound: 'treeline' } }],
  });
  assert.deepEqual(zone?.aspects, []);
  assert.deepEqual(zone?.ele, [null, null]);
  assert.deepEqual(dangerZones({ dangerRatings: [{ mainValue: 'considerable' }] })[0]?.aspects, []);
  assert.deepEqual(dangerZones({}), []);
});

test('the bulletins’ day is said as today, yesterday or its name, on the reader’s own calendar', () => {
  const now = new Date(2026, 11, 1, 6, 30); // 1 December, early: yesterday is in November
  assert.equal(dayWord('2026-12-01', now), 'aujourd’hui');
  assert.equal(dayWord('2026-11-30', now), 'hier');
  assert.equal(dayWord('2026-11-28', now), 'samedi');
});
