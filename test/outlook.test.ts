import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bestDay,
  dayName,
  daySignals,
  defaultWhen,
  freshOuting,
  outlookLine,
  outlookScore,
  whenDates,
} from '../web/src/outlook.ts';
import type { Signals } from '../web/src/outlook.ts';
import type { Day, Weather } from '../web/src/safety.ts';

// 11 December 2026 is a Friday.
const friday = new Date(2026, 11, 11, 9);
const saturday = new Date(2026, 11, 12, 9);
const sunday = new Date(2026, 11, 13, 9);

const day = (extra: Partial<Day> = {}): Day => ({
  name: 'samedi',
  sky: 'dégagé',
  storm: false,
  tmin: -2,
  tmax: 6,
  gust: 20,
  snow: 0,
  rain: 0,
  zero: 2800,
  ...extra,
});
const signals = (extra: Partial<Signals> = {}): Signals => ({
  day: day(),
  fresh: 0,
  danger: null,
  outing: null,
  ...extra,
});

test('the weekend is the coming Saturday and Sunday, and the one under way on a weekend', () => {
  assert.deepEqual(whenDates('weekend', friday), ['2026-12-12', '2026-12-13']);
  assert.deepEqual(whenDates('weekend', saturday), ['2026-12-12', '2026-12-13']);
  assert.deepEqual(whenDates('weekend', sunday), ['2026-12-13']);
  assert.deepEqual(whenDates('today', friday), ['2026-12-11']);
  assert.deepEqual(whenDates('tomorrow', new Date(2026, 11, 31, 20)), ['2027-01-01']);
});

test('a working day asks for the weekend, a weekend morning for today, its afternoon for tomorrow', () => {
  assert.equal(defaultWhen(friday), 'weekend');
  assert.equal(defaultWhen(saturday), 'today');
  assert.equal(defaultWhen(new Date(2026, 11, 12, 16)), 'tomorrow');
});

test('a day is named as one says it from today', () => {
  assert.equal(dayName('2026-12-11', '2026-12-11'), 'aujourd’hui');
  assert.equal(dayName('2026-12-12', '2026-12-11'), 'demain');
  assert.equal(dayName('2026-12-13', '2026-12-11'), 'dimanche');
});

test('a fresh outing on the place counts first, else the freshest nearby, and an old one not at all', () => {
  const place = { lon: 6.45, lat: 45.9, last_report: '2026-12-08', last_condition: 'good' };
  const near = { lon: 6.46, lat: 45.9, last_report: '2026-12-10', last_condition: 'average' };
  const far = { lon: 6.8, lat: 45.9, last_report: '2026-12-11', last_condition: 'excellent' };
  assert.deepEqual(freshOuting(place, [place, near, far], '2026-12-11'), { ago: 3, condition: 'good', near: false });
  const old = { ...place, last_report: '2026-07-02' };
  assert.deepEqual(freshOuting(old, [old, near, far], '2026-12-11'), { ago: 1, condition: 'average', near: true });
  assert.equal(freshOuting(old, [old, far], '2026-12-11'), null);
});

test('sun beats a storm, strong wind and rain count against, and nothing known counts nothing', () => {
  assert.ok(
    outlookScore(signals(), 'other') > outlookScore(signals({ day: day({ sky: 'orages', storm: true }) }), 'other'),
  );
  assert.ok(outlookScore(signals(), 'other') > outlookScore(signals({ day: day({ gust: 75 }) }), 'other'));
  assert.ok(outlookScore(signals(), 'other') > outlookScore(signals({ day: day({ sky: 'pluie', rain: 8 }) }), 'other'));
  assert.equal(outlookScore(signals({ day: null }), 'other'), 0);
});

test('rock wants it warm, and fresh snow spoils rock and paths but not skiing', () => {
  assert.ok(outlookScore(signals(), 'rock') > outlookScore(signals({ day: day({ tmax: -1 }) }), 'rock'));
  assert.ok(outlookScore(signals(), 'other') > outlookScore(signals({ fresh: 20 }), 'other'));
  assert.equal(outlookScore(signals({ fresh: 20 }), 'snow'), outlookScore(signals(), 'snow'));
});

test('the avalanche danger weighs on snow only, the higher the more', () => {
  const at = (danger: number, ground: 'snow' | 'other' = 'snow'): number => outlookScore(signals({ danger }), ground);
  assert.ok(at(1) > at(2) && at(2) > at(3) && at(3) > at(4));
  assert.equal(at(4, 'other'), at(1, 'other'));
});

test('a good outing this week counts more than one nearby, an older one or a poor one', () => {
  const by = (ago: number, condition: string, near = false): number =>
    outlookScore(signals({ day: null, outing: { ago, condition, near } }), 'other');
  assert.ok(by(3, 'good') > by(3, 'good', true));
  assert.ok(by(3, 'good') > by(12, 'good'));
  assert.ok(by(3, 'good') > 0 && by(3, 'poor') < 0);
  assert.equal(by(200, 'excellent'), 0);
});

test('the forecast is read on each day asked, with the snow fallen before it', () => {
  const days = ['aujourd’hui', 'demain', 'samedi', 'dimanche'].map((name, i) => day({ name, snow: i === 1 ? 15 : 0 }));
  const w: Weather = { days, recentSnow: 5 };
  const [sat, sun] = daySignals(w, ['2026-12-12', '2026-12-13'], '2026-12-10');
  assert.equal(sat?.day?.name, 'samedi');
  assert.equal(sat?.fresh, 20);
  assert.equal(sun?.day?.name, 'dimanche');
  assert.deepEqual(daySignals(null, ['2026-12-12'], '2026-12-10'), [{ day: null, fresh: 0 }]);
});

test('of a weekend the better day is kept', () => {
  const stormy = signals({ day: day({ name: 'samedi', sky: 'orages', storm: true }) });
  const fine = signals({ day: day({ name: 'dimanche' }) });
  assert.equal(bestDay([stormy, fine], 'other').at, 1);
});

test('the line says what the day was judged on, in a few words', () => {
  const s = signals({ danger: 2, outing: { ago: 3, condition: 'good', near: false } });
  assert.equal(
    outlookLine(s),
    'Samedi : dégagé, 6 °C, rafales 20 km/h · danger 2 aujourd’hui · sortie il y a 3 jours, conditions bonnes',
  );
  assert.equal(
    outlookLine(signals({ day: null, outing: { ago: 400, condition: null, near: true } })),
    'sortie tout près il y a 13 mois',
  );
  assert.equal(outlookLine(signals({ day: null, danger: 0 })), '');
});
