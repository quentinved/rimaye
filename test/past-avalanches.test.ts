import test from 'node:test';
import assert from 'node:assert/strict';
import { band, dominant, nearLine, nearText, outcome, summary } from '../web/src/past-avalanches.ts';
import type { Recorded } from '../web/src/past-avalanches.ts';

const avalanche = (over: Partial<Recorded> = {}): Recorded => ({
  source: 'slf',
  day: '2019-03-12',
  within: 0,
  elevation: 2450,
  aspect: 'NE',
  place: 'Davos',
  caught: 1,
  dead: 0,
  url: 'https://www.doi.org/10.16904/envidat.411',
  ...over,
});

test('an avalanche is fatal when it killed, an accident when it caught, and nothing more when nobody or unknown', () => {
  assert.equal(outcome({ caught: 3, dead: 1 }), 'dead');
  assert.equal(outcome({ caught: 2, dead: 0 }), 'caught');
  assert.equal(outcome({ caught: 0, dead: 0 }), 'none');
  assert.equal(outcome({ caught: null, dead: null }), 'none');
});

test('the band is the 400 m from a round hundred that holds the most starts', () => {
  assert.deepEqual(band([2210, 2350, 2480, 2590, 3100]), { lo: 2200, hi: 2600, n: 4 });
  // A tie goes to the lower band.
  assert.deepEqual(band([1500, 1550, 2500, 2550]), { lo: 1500, hi: 1900, n: 2 });
  assert.equal(band([2000, 2100]), null);
});

test('the aspects named are those that hold half the starts, the most first, three at most', () => {
  // N, NE, E, SE, S, SW, W, NW
  assert.deepEqual(dominant([10, 6, 1, 0, 0, 0, 1, 4]), ['N', 'NE']);
  assert.deepEqual(dominant([5, 0, 0, 0, 0, 0, 0, 0]), ['N']);
  assert.deepEqual(dominant([1, 1, 1, 1, 1, 1, 1, 1]).length, 3);
  assert.deepEqual(dominant([0, 0, 0, 0, 0, 0, 0, 0]), []);
});

test('an area is summed up by its people, its years, its faces and its height', () => {
  const s = summary([
    avalanche({ day: '1985-02-01', dead: 1, aspect: 'N', elevation: 2300 }),
    avalanche({ day: '2003-01-15', aspect: 'N', elevation: 2400 }),
    avalanche({ day: '2026-12-11', source: 'at-07', caught: null, dead: null, aspect: null, elevation: 2500 }),
  ]);
  assert.deepEqual([s.count, s.dead, s.caught, s.none], [3, 1, 1, 1]);
  assert.deepEqual(s.years, [1985, 2026]);
  assert.deepEqual(s.rose, [2, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(s.aspects, ['N']);
  assert.deepEqual(s.band, { lo: 2300, hi: 2700, n: 3 });
});

test('only the avalanches that started within 150 m of the line count as near it', () => {
  // A line going east along 46.8° N; 0.001° of latitude is 111 m.
  const line = [
    [
      [9.8, 46.8],
      [9.81, 46.8],
    ] as const,
  ];
  const at = (lng: number, lat: number): Recorded & { lng: number; lat: number } => ({ ...avalanche(), lng, lat });
  const near = nearLine([at(9.805, 46.801), at(9.805, 46.8015), at(9.811, 46.8), at(9.79, 46.8)], line, 150);
  assert.deepEqual(
    near.map((a) => [a.lng, a.lat]),
    [
      [9.805, 46.801],
      [9.811, 46.8],
    ],
  );
});

test('a route page says how many avalanches started near its line, in which years and what became of the people', () => {
  assert.equal(
    nearText(
      [
        avalanche({ day: '2019-03-12', dead: 1, caught: 2 }),
        avalanche({ day: '2003-01-15' }),
        avalanche({ day: '2019-02-01', caught: 0 }),
      ],
      150,
    ),
    '3 avalanches recensées à moins de 150\u00a0m de cette ligne, en 2003 et 2019\u00a0: 1 mortelle, 1 avec des personnes prises et 1 sans personne prise connue.',
  );
  assert.equal(
    nearText([avalanche({ day: '1999-02-20', caught: 0 })], 150),
    'Une avalanche recensée à moins de 150\u00a0m de cette ligne, en 1999 (personne de pris connu).',
  );
  const years = ['1971', '1975', '1980', '1990', '2000', '2010', '2020'].map((y) => avalanche({ day: `${y}-02-01` }));
  assert.match(nearText(years, 150), /entre 1971 et 2020, toutes avec des personnes prises\.$/);
});
