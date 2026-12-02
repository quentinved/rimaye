import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  above,
  agreement,
  airDay,
  airLine,
  lift,
  modelSays,
  thermalTop,
  thermals,
  windInLift,
} from '../web/src/air.ts';
import type { AirHour, Column, Layer, ModelSays } from '../web/src/air.ts';

const layer = (hpa: number, alt: number, temp: number, avg = 10, dir = 270): Layer => ({ hpa, alt, temp, dir, avg });
// A sunny spring afternoon above a 1 250 m take-off: warm low down, a stable layer from 2 500 m.
const sunny: Column = {
  alt: 1250,
  temp: 14,
  dew: -2,
  sun: 750,
  layers: [
    layer(900, 1000, 17),
    layer(850, 1500, 10),
    layer(800, 2000, 6),
    layer(700, 3000, 0, 25),
    layer(600, 4200, -8),
  ],
};

test('levels below the ground or just over it are not the air above a launch', () => {
  assert.deepEqual(
    above(sunny).map((l) => l.hpa),
    [850, 800, 700, 600],
  );
  assert.deepEqual(above({ ...sunny, layers: [layer(850, 1300, 9), layer(800, Number.NaN, 5)] }), []);
});

test('a thermal rises until it is no warmer than the air around it', () => {
  // 14 °C at 1 250 m cools to 6.65 °C at 2 000 m, still warmer than the 6 °C there, and to -3.15 °C at 3 000 m,
  // colder than the 0 °C there: it stops in between, where the 0.65 °C it had left runs out along the line.
  const top = thermalTop(1250, 14, above(sunny));
  assert.ok(Math.abs(top - (2000 + (0.65 / 3.8) * 1000)) < 1, `${top}`);
});

test('a cold ground or warm air aloft keeps thermals at the ground', () => {
  assert.equal(thermalTop(1250, 2, above(sunny)), 1250);
  assert.equal(thermalTop(1250, 14, [{ alt: 1600, temp: 16 }]), 1250);
  // Warmer than every level given: it rises at least to the highest one.
  assert.equal(thermalTop(1250, 30, [{ alt: 2000, temp: 0 }]), 2000);
});

test('thermals are stronger with more sun and deeper warm air, and nil without either', () => {
  assert.equal(lift(0, 800, 15), 0);
  assert.equal(lift(1500, 0, 15), 0);
  const deep = lift(1500, 700, 15);
  assert.ok(deep > 1.8 && deep < 2.5, `${deep}`);
  assert.ok(lift(500, 700, 15) < deep);
  assert.ok(lift(1500, 300, 15) < deep);
});

test('cumulus caps the climb when it forms below the thermal top', () => {
  const dry = thermals(sunny);
  assert.ok(dry);
  // 16 °C of spread puts the cloud base 2 000 m above the take-off, over the top: blue thermals.
  assert.equal(dry.cumulus, false);
  assert.equal(dry.ceiling, dry.top);
  const moist = thermals({ ...sunny, dew: 8 });
  assert.ok(moist);
  assert.equal(moist.base, 1250 + 125 * 6);
  assert.equal(moist.cumulus, true);
  assert.equal(moist.ceiling, moist.base);
  assert.equal(thermals({ ...sunny, layers: [] }), null);
});

test('the wind among the thermals is the strongest from the ground to the ceiling', () => {
  assert.equal(windInLift(sunny, 2400), 10);
  assert.equal(windInLift(sunny, 3100), 25);
  // Thermals that hardly rise still feel the first level above the ground.
  assert.equal(windInLift({ ...sunny, layers: [layer(850, 1500, 10, 18)] }, 1250), 18);
  assert.ok(Number.isNaN(windInLift({ ...sunny, layers: [] }, 2000)));
});

const hours = (col: Column, extra: Partial<AirHour> = {}): AirHour[] =>
  [9, 11, 13, 15, 17, 19].map((h) => ({
    h,
    col: h === 13 ? col : { ...col, temp: col.temp - 4 },
    rain: 0,
    cape: 0,
    ...extra,
  }));

test('a day is read at the hour its thermals go highest, between 11 and 17 h', () => {
  const day = airDay(hours(sunny));
  assert.equal(day.best?.h, 13);
  assert.equal(day.windAloft, 10);
  assert.equal(day.storms, false);
  assert.equal(airDay(hours(sunny, { cape: 900 })).storms, true);
  assert.equal(airDay(hours({ ...sunny, layers: [] })).best, null);
});

test('the day line says when the wind fits, how high thermals go, and what spoils it', () => {
  const good = airLine(airDay(hours(sunny)), { flyable: [[11, 15]], ground: 1250, usual: 'Good' });
  assert.equal(good.level, 'good');
  assert.match(
    good.text,
    /^The wind fits this take-off from 11 to 16 h\. Thermals of about \d\.\d m\/s at 13 h, up to about 2\s\d00 m, with no cumulus/,
  );
  const moist = airLine(airDay(hours({ ...sunny, dew: 8 })), { flyable: [[11, 15]], ground: 1250, usual: 'Good' });
  assert.match(moist.text, /up to the cumulus base at about 2\s000 m\./);
  const none = airLine(airDay(hours(sunny, { cape: 900 })), { flyable: [], ground: 1250, usual: 'Wrong direction' });
  assert.equal(none.level, 'bad');
  assert.match(none.text, /^No hour between 8 and 19 h fits this take-off: wrong direction most of the day\./);
  assert.match(none.text, /showers or storms/);
  const windy = airDay(hours({ ...sunny, layers: sunny.layers.map((l) => ({ ...l, avg: 35 })) }));
  assert.match(
    airLine(windy, { flyable: [[12, 13]], ground: 1250, usual: '' }).text,
    /reaches 35 km\/h among the thermals/,
  );
  const stable = airLine(airDay(hours({ ...sunny, temp: 3 })), { flyable: [[12, 13]], ground: 1250, usual: '' });
  assert.match(stable.text, /Hardly any thermals/);
});

const says = (name: string, avg: number, dir: number | null, rain = 0): ModelSays => ({
  name,
  avg,
  dir,
  low: avg - 2,
  high: avg + 2,
  gust: avg + 8,
  rain,
});

test('a model’s afternoon is its mean wind, the way most of it blows from, and its rain', () => {
  const s = modelSays({
    name: 'AROME',
    hours: [
      { dir: 260, avg: 8, gust: 15, rain: 0 },
      { dir: 280, avg: 12, gust: 20, rain: 0.4 },
      { dir: Number.NaN, avg: Number.NaN, gust: Number.NaN, rain: Number.NaN },
    ],
  });
  assert.ok(s);
  assert.equal(s.avg, 10);
  assert.ok(s.dir !== null && Math.abs(s.dir - 272) < 2);
  assert.deepEqual([s.low, s.high, s.gust, s.rain], [8, 12, 20, 0.4]);
  // Calm: no direction worth comparing.
  assert.equal(modelSays({ name: 'x', hours: [{ dir: 90, avg: 2, gust: 4, rain: 0 }] })?.dir, null);
  assert.equal(modelSays({ name: 'x', hours: [] }), null);
});

test('models a few km/h apart agree; a wide spread, opposite winds or rain in some are said', () => {
  assert.deepEqual(agreement([says('AROME', 9, 270), says('ICON-D2', 12, 290)]), [
    'The models agree on the afternoon wind: 9 to 12 km/h.',
  ]);
  assert.deepEqual(agreement([says('AROME', 10, 270), says('IFS', 25, 280), says('ICON-CH', 14, 260, 1)]), [
    'The models disagree on the afternoon wind: 10 to 25 km/h.',
    '1 of 3 bring rain or snow.',
  ]);
  const opposite = agreement([says('AROME', 10, 0), says('ICON-D2', 11, 180)]);
  assert.equal(opposite[1], 'They disagree on where it comes from: N for AROME, S for ICON-D2.');
  assert.deepEqual(agreement([says('AROME', 10, null, 2), says('ICON-D2', 10, null, 3)]), [
    'The models agree on the afternoon wind: about 10 km/h.',
    'All of them bring rain or snow.',
  ]);
  assert.deepEqual(agreement([says('AROME', 10, 0)]), []);
});
