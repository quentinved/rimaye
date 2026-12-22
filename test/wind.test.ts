import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sectorOf,
  sectorMask,
  sectorLabel,
  speedClass,
  windVerdict,
  nearestStation,
  daySummary,
  hourVerdict,
  aroundScore,
  AROUND_HALF_KM,
  launchCheck,
  sunOnSlope,
  cloudBase,
  angleBetween,
  maskBearing,
  launchable,
  slopeLaunch,
  levelAbove,
  hourKey,
  keyDate,
  wallClock,
  siteKind,
  siteNamed,
  launchVerdict,
} from '../web/src/wind.ts';
import type { Check, Hour, Launch, LaunchVerdict } from '../web/src/wind.ts';
import type { SunPosition } from '../web/src/geo.ts';

const N = 1,
  NE = 2,
  E = 4,
  S = 16,
  W = 64,
  NW = 128;

test('a sector list reads FFVL’s O for west, and a bearing falls in its nearest sector', () => {
  assert.equal(sectorMask('N;O;NO'), N | W | NW);
  assert.equal(sectorMask('SE;S;SO'), 8 | 16 | 32);
  assert.equal(sectorMask(null), 0);
  assert.equal(sectorOf(350), 0);
  assert.equal(sectorOf(-45), 7);
  assert.equal(sectorOf(202), 4);
});

test('a site FFVL lists with a take-off is a take-off, whatever else it is', () => {
  assert.equal(siteKind('décollage;atterrissage'), 'takeoff');
  assert.equal(siteKind('atterrissage'), 'landing');
  assert.equal(siteKind('pente-école'), 'school');
  assert.equal(siteKind(''), null);
  assert.equal(siteKind(null), null);
});

test('a flying site is found by its name, its town or what it is for, in French or English', () => {
  const planpraz = { name: 'Chamonix - Plan Praz - Brevent', city: 'Chamonix-Mont-Blanc', uses: 'décollage' };
  assert.ok(siteNamed('plan praz', planpraz));
  assert.ok(siteNamed('Décollage chamonix', planpraz));
  assert.ok(siteNamed('deco brévent', planpraz));
  assert.ok(siteNamed('take-off', planpraz));
  assert.ok(!siteNamed('atterrissage chamonix', planpraz));
  assert.ok(!siteNamed('  ', planpraz));
  const both = { name: 'Mont Blanc', city: '', uses: 'décollage;atterrissage' };
  assert.ok(siteNamed('atterrissage', both) && siteNamed('landing', both));
});

test('sectorLabel reads arcs clockwise, across north too', () => {
  assert.equal(sectorLabel(N | W | NW), 'O–N');
  assert.equal(sectorLabel(N | S), 'N, S');
  assert.equal(sectorLabel(NE | W), 'NE, O');
  assert.equal(sectorLabel(255), 'toutes directions');
  assert.equal(sectorLabel(0), '');
});

test('windVerdict: direction first, then strength', () => {
  const launch = [W | NW, E]; // takes W–NW, must avoid E
  assert.deepEqual(windVerdict({ dir: 290, avg: 12, gust: 18 }, ...launch), { level: 'good', label: 'Bon' });
  assert.equal(windVerdict({ dir: 0, avg: 12, gust: 18 }, ...launch).label, 'Vent de travers'); // N sits beside NW
  assert.equal(windVerdict({ dir: 90, avg: 12, gust: 18 }, ...launch).label, 'Mal orienté');
  assert.equal(windVerdict({ dir: 180, avg: 12, gust: 18 }, ...launch).level, 'bad'); // neither good nor beside
  assert.equal(windVerdict({ dir: 290, avg: 18, gust: 22 }, ...launch).label, 'Fort');
  assert.equal(windVerdict({ dir: 290, avg: 12, gust: 28 }, ...launch).level, 'ok'); // gusty
  assert.equal(windVerdict({ dir: 290, avg: 28, gust: 30 }, ...launch).label, 'Trop fort');
  assert.equal(windVerdict({ dir: 290, avg: 10, gust: 40 }, ...launch).level, 'bad');
  assert.equal(windVerdict({ dir: 90, avg: 4, gust: 6 }, ...launch).level, 'ok'); // a breath from behind
  assert.equal(windVerdict({ dir: 90, avg: 1, gust: 4 }, ...launch).label, 'Calme'); // no air moving: direction is noise
  assert.equal(windVerdict({ dir: 90, avg: 2, gust: 16 }, ...launch).level, 'ok'); // calm on average, gusts from behind
  assert.equal(windVerdict({ dir: 290, avg: 3, gust: 5 }, ...launch).level, 'good');
  assert.equal(windVerdict(null, ...launch).level, 'unknown');
  // A sector FFVL lists as unfavourable is never a mere crosswind, even beside a good one.
  assert.equal(windVerdict({ dir: 0, avg: 10, gust: NaN }, NW, N).label, 'Mal orienté');
});

test('windVerdict without a known orientation is never green, unless the air is calm', () => {
  assert.deepEqual(windVerdict({ dir: 90, avg: 10, gust: 14 }), { level: 'ok', label: 'Orientation inconnue' });
  assert.equal(windVerdict({ dir: 90, avg: 1, gust: 4 }).level, 'good');
  assert.equal(windVerdict({ dir: 90, avg: 20, gust: 24 }).level, 'ok');
  assert.equal(windVerdict({ dir: 90, avg: 30, gust: 45 }).level, 'bad');
  assert.equal(speedClass(2, 4), 0);
});

test('nearestStation prefers a station at the launch altitude over a closer valley one', () => {
  const launch = { lon: 6.85, lat: 45.93, alt: 2000 };
  const valley = { id: 'valley', lon: 6.86, lat: 45.93, alt: 1040 }; // ~0.8 km, 960 m lower
  const ridge = { id: 'ridge', lon: 6.89, lat: 45.93, alt: 2100 }; // ~3 km, same height
  assert.equal(nearestStation(launch, [valley, ridge])?.station.id, 'ridge');
  assert.equal(nearestStation(launch, [valley])?.station.id, 'valley');
  assert.equal(nearestStation(launch, [{ id: 'far', lon: 7.5, lat: 45.93, alt: 2000 }]), null);
});

test('daySummary: the wind in a line and the hours that fly', () => {
  const day = [
    { h: 9, dir: 90, avg: 8, gust: 12 }, // from behind
    { h: 10, dir: 280, avg: 9, gust: 14 },
    { h: 11, dir: 285, avg: 12, gust: 18 },
    { h: 12, dir: 290, avg: 14, gust: 22 },
    { h: 13, dir: 290, avg: 22, gust: 30 }, // strong
    { h: 14, dir: 300, avg: 11, gust: 16 },
  ];
  const s = daySummary(day, W | NW);
  assert.ok(s);
  assert.equal(s.dir, 'W');
  assert.equal(s.min, 8);
  assert.equal(s.max, 22);
  assert.equal(s.gust, 30);
  assert.deepEqual(s.flyable, [
    [10, 12],
    [14, 14],
  ]);
  assert.equal(s.label, 'Vent adapté 10–13 h, 14–15 h'); // what it was judged on, not a go
  assert.equal(daySummary(day.slice(0, 1), W | NW)?.label, 'Mal orienté');
  assert.equal(daySummary([], W), null);
  assert.equal(daySummary([{ h: 9, dir: NaN, avg: 8, gust: 12 }], W)?.dir, null); // no direction read: none claimed
});

// A north-west facing launch at 2 500 m, 30° steep, on a clear afternoon.
const spot: Launch = { ok: NW, nok: 0, facing: 315, slope: 30, alt: 2500, site: false };
const fine: Hour = {
  time: '2026-11-28T14:00',
  h: 14,
  dir: 315,
  avg: 10,
  gust: 15,
  up: { dir: 300, avg: 20, alt: 3000 },
  temp: -2,
  dew: -15,
  cloud: 5,
  low: 0,
  rain: 0,
  cape: 0,
  zero: 2100,
};
const afternoon: SunPosition = { azimuth: 250, altitude: 20 }; // sun in the WSW
const check = (launch: Launch, hour: Partial<Hour>, sun: SunPosition = afternoon): LaunchVerdict =>
  launchCheck(launch, { ...fine, ...hour }, sun);
const row = (r: LaunchVerdict, key: string): Check | undefined => r.checks.find((c) => c.key === key);

test('launchCheck: a good hour reads good on every line', () => {
  const r = check(spot, {});
  assert.equal(r.level, 'good');
  assert.equal(r.label, 'Bon');
  assert.deepEqual(
    r.checks.map((c) => c.key),
    ['dir', 'speed', 'gust', 'aloft', 'slope', 'sun', 'cloud', 'rain', 'cold'],
  );
  assert.match(row(r, 'dir')?.text ?? '', /Secteur NO\u00a0: dans l’axe de la pente/);
  assert.match(row(r, 'cold')?.text ?? '', /−2 °C au décollage, isotherme 0 °C à 2\s100 m/);
});

test('launchCheck: the worst line names the hour', () => {
  assert.equal(check(spot, { dir: 135 }).label, 'Mal orienté');
  assert.equal(check(spot, { dir: 0 }).label, 'Vent de travers');
  assert.equal(check(spot, { avg: 28, gust: 30 }).label, 'Trop fort');
  assert.equal(check(spot, { avg: 10, gust: 27 }).label, 'Rafaleux');
  assert.equal(check(spot, { rain: 1.2 }).label, 'Pluie ou neige');
  assert.equal(check(spot, { cape: 900 }).label, 'Air instable');
  assert.equal(check(spot, { temp: -2, dew: -2.5, low: 80 }).label, 'Dans le nuage');
  assert.equal(check(spot, {}, { azimuth: 300, altitude: -12 }).label, 'Nuit');
  assert.equal(check({ ...spot, slope: 50 }, {}).label, 'Trop raide');
  const steep = check({ ...spot, slope: 40 }, {}); // a remark on the place, not on the hour
  assert.equal(steep.level, 'good');
  assert.equal(row(steep, 'slope')?.level, 'ok');
  assert.equal(launchCheck(spot, null, afternoon).level, 'unknown');
});

test('launchCheck: wind up high from behind the slope is the lee side', () => {
  const lee = check(spot, { up: { dir: 135, avg: 30, alt: 3000 } }); // SE over a NW slope
  assert.equal(lee.level, 'bad');
  assert.equal(lee.label, 'Sous le vent');
  assert.equal(row(check(spot, { up: { dir: 135, avg: 18, alt: 3000 } }), 'aloft')?.level, 'ok');
  assert.equal(row(check(spot, { up: { dir: 135, avg: 8, alt: 3000 } }), 'aloft')?.level, 'good'); // too weak to spill over
  assert.equal(row(check(spot, { up: { dir: 300, avg: 50, alt: 3000 } }), 'aloft')?.label, 'Trop fort en altitude');
});

test('launchCheck: a forecast without wind aloft says the lee side went unchecked', () => {
  const r = check(spot, { up: { dir: NaN, avg: NaN, alt: 3000 } });
  assert.equal(row(r, 'aloft')?.level, 'info');
  assert.match(row(r, 'aloft')?.text ?? '', /sous le vent n’est pas vérifié/);
  assert.equal(r.level, 'good');
});

test('launchCheck: an official site is judged on its sectors, not on its slope', () => {
  const site = { ok: W | NW, nok: E, facing: null, slope: null, alt: 1900, site: true };
  const r = check(site, { dir: 270 });
  assert.equal(r.level, 'good');
  assert.equal(row(r, 'slope'), undefined);
  assert.match(row(r, 'dir')?.text ?? '', /bien orienté pour ce site/);
  assert.equal(check(site, { dir: 90 }).label, 'Mal orienté');
});

test('launchCheck: no wind is fine on a steep launch, marginal on a gentle one', () => {
  assert.equal(check(spot, { avg: 1, gust: 3 }).level, 'good');
  assert.equal(check({ ...spot, slope: 11 }, { avg: 1, gust: 3 }).level, 'ok');
});

test('the sun warms a slope turned to it, cumulus form 125 m up per degree of spread, angles wrap round north', () => {
  assert.ok(sunOnSlope({ azimuth: 180, altitude: 30 }, 180, 30) > 0.8); // a south slope at noon
  assert.equal(sunOnSlope({ azimuth: 180, altitude: 20 }, 0, 40), 0); // a steep north slope, low sun behind
  assert.equal(sunOnSlope({ azimuth: 180, altitude: -3 }, 180, 30), 0);
  assert.equal(cloudBase(2000, 5, -3), 3000);
  assert.equal(angleBetween(350, 10), 20);
  assert.equal(angleBetween(135, 315), 180);
  assert.equal(maskBearing(W | NW), 292.5);
  assert.equal(maskBearing(N | S), null);
  assert.equal(maskBearing(255), null);
  assert.equal(maskBearing(0), null);
});

test('daySummary can rate hours with the full launch check', () => {
  const hours: Hour[] = [
    { ...fine, h: 10 },
    { ...fine, h: 11, rain: 2 },
    { ...fine, h: 12 },
  ];
  const s = daySummary(hours, NW, 0, (r) => launchCheck(spot, r, afternoon));
  assert.ok(s);
  assert.deepEqual(s.flyable, [
    [10, 10],
    [12, 12],
  ]);
});

test('launchable: a good slope with the wind coming up it, at a friendly strength, by day', () => {
  const wind = { dir: 315, avg: 10, gust: 15 };
  assert.equal(launchable(30, 315, wind, afternoon), true);
  assert.equal(launchable(30, 270, wind, afternoon), true); // 45 degrees off the slope's axis: still up it
  assert.equal(launchable(30, 225, wind, afternoon), false); // across
  assert.equal(launchable(30, 135, wind, afternoon), false); // from behind
  assert.equal(launchable(10, 315, wind, afternoon), false); // too gentle
  assert.equal(launchable(42, 315, wind, afternoon), false); // too steep
  assert.equal(launchable(30, 315, { dir: 315, avg: 2, gust: 4 }, afternoon), false); // no wind to help
  assert.equal(launchable(30, 315, { dir: 315, avg: 20, gust: 24 }, afternoon), false); // too strong
  assert.equal(launchable(30, 315, { dir: 315, avg: 10, gust: 28 }, afternoon), false); // gusty
  assert.equal(launchable(30, 315, { dir: 315, avg: 10, gust: NaN }, afternoon), true); // no gust figure: the average stands
  assert.equal(launchable(30, 315, wind, { azimuth: 300, altitude: -4 }), false); // after sunset
  assert.equal(launchable(30, 315, wind, null), true);
});

test('launchCheck: without an instability figure a dry hour is only called dry', () => {
  assert.equal(row(check(spot, {}), 'rain')?.text, 'Sec et stable');
  assert.equal(row(check(spot, { cape: NaN }), 'rain')?.text, 'Sec');
});

test('a slope tapped on the map takes the wind from the side it faces; flat ground has no side', () => {
  assert.deepEqual(slopeLaunch(28, 'NW'), { ok: NW, nok: 0, facing: 315, slope: 28 });
  assert.deepEqual(slopeLaunch(3, 'NW'), { ok: 0, nok: 0, facing: null, slope: 3 });
  assert.deepEqual(slopeLaunch(28, undefined), { ok: 0, nok: 0, facing: null, slope: 28 });
});

test('the free-air wind is read at the first pressure level 300 m or more above the launch', () => {
  assert.deepEqual(levelAbove(1200), { hpa: 850, alt: 1500 });
  assert.deepEqual(levelAbove(1300), { hpa: 800, alt: 1900 });
  assert.deepEqual(levelAbove(0), { hpa: 900, alt: 1000 });
  assert.deepEqual(levelAbove(6000), { hpa: 500, alt: 5600 }); // above the table: its top level
});

test('an hour is named by the clock where the wind blows, and found again from its name', () => {
  const noonUtc = Date.UTC(2026, 10, 28, 12, 30);
  assert.equal(hourKey(noonUtc, 3600), '2026-11-28T13:00');
  assert.equal(hourKey(noonUtc, -5 * 3600), '2026-11-28T07:00');
  assert.equal(hourKey(Date.UTC(2026, 10, 28, 23, 10), 3600), '2026-11-29T00:00'); // the next day there
  assert.equal(keyDate('2026-11-28T13:00', 3600).getTime(), Date.UTC(2026, 10, 28, 12));
});

test('past the end of summer time an hour shows its own wall-clock time', () => {
  // Asked on 24 October 2026 in Chamonix: Open-Meteo names every hour at +2, though Paris goes back to +1 at 3:00.
  const paris = (key: string): string => wallClock(key, 7200, 'Europe/Paris');
  assert.equal(paris('2026-10-25T01:00'), '2026-10-25T01:00'); // still summer time
  assert.equal(paris('2026-10-25T02:00'), '2026-10-25T02:00');
  assert.equal(paris('2026-10-25T03:00'), '2026-10-25T02:00'); // the hour the clocks go back through, twice
  assert.equal(paris('2026-10-25T14:00'), '2026-10-25T13:00');
  assert.equal(paris('2026-10-26T01:00'), '2026-10-26T00:00'); // the next day starts an hour later in the answer
  // Asked a day later, at +1: the hours before the change were an hour later on the wall.
  assert.equal(wallClock('2026-10-24T12:00', 3600, 'Europe/Paris'), '2026-10-24T13:00');
  assert.equal(wallClock('2026-10-25T14:00', 7200, 'Mars/Olympus'), '2026-10-25T14:00'); // unknown zone: the answer's
});

test('a calm reading does not hide a forecast tailwind', () => {
  // Plan Praz, an evening of November: the station's vane at rest, the model 7 km/h from the NNW onto a south launch.
  const v = launchVerdict({ dir: 112, avg: 0, gust: 0 }, { dir: 336, avg: 7, gust: 12 }, S);
  assert.equal(v.by, 'forecast');
  assert.equal(v.level, 'bad');
  assert.equal(launchVerdict({ dir: 112, avg: 0, gust: 0 }, { dir: 180, avg: 7, gust: 12 }, S).level, 'good');
});

test('a measured tailwind wins over a good forecast, and one source alone decides', () => {
  const v = launchVerdict({ dir: 0, avg: 12, gust: 18 }, { dir: 180, avg: 10, gust: 15 }, S);
  assert.deepEqual([v.by, v.level], ['measured', 'bad']);
  assert.equal(launchVerdict(null, { dir: 180, avg: 10, gust: 15 }, S).by, 'forecast');
  assert.equal(launchVerdict({ dir: 180, avg: 10, gust: 15 }, null, S).by, 'measured');
  assert.equal(launchVerdict(null, null, S).level, 'unknown');
});

test('aroundScore: hours to fly weighed against the drive', () => {
  const day = (flyable: [number, number][], level: 'good' | 'ok' | 'bad' = flyable.length ? 'good' : 'bad') => ({
    dir: null,
    min: 0,
    max: 0,
    gust: 0,
    flyable,
    level,
    label: '',
  });
  const six = day([[11, 16]]);
  const three = day([[12, 14]]);
  // Twice the hours, one half-distance further: the same.
  assert.equal(aroundScore(six, AROUND_HALF_KM), aroundScore(three, 0));
  // A long day a little further beats a short one next door; much further, it does not.
  assert.ok(aroundScore(six, 15) > aroundScore(three, 0));
  assert.ok(aroundScore(six, 120) < aroundScore(three, 0));
  // Borderline beats unsuitable, and anything flyable beats borderline when close.
  assert.ok(aroundScore(day([], 'ok'), 5) > aroundScore(day([], 'bad'), 0));
  assert.ok(aroundScore(day([[13, 13]]), 20) > aroundScore(day([], 'ok'), 0));
  assert.equal(aroundScore(null, 0), 0);
});

test('hourVerdict: a take-off in the cloud or the rain is not green because its wind is right', () => {
  const clear = { h: 11, dir: 270, avg: 10, gust: 14, temp: 12, dew: 2, cloud: 10, low: 0, rain: 0, cape: 0 };
  assert.equal(hourVerdict(clear, 1800, W).level, 'good');
  assert.deepEqual(hourVerdict({ ...clear, temp: 4, dew: 3.8, low: 90 }, 1800, W), {
    level: 'bad',
    label: 'Dans le nuage',
  });
  assert.equal(hourVerdict({ ...clear, rain: 1 }, 1800, W).level, 'bad');
  assert.equal(hourVerdict({ ...clear, dir: 90 }, 1800, W).label, 'Mal orienté');
  // A model that gives no sky leaves the wind's word, and a site of unknown side never turns green.
  assert.equal(hourVerdict({ ...clear, temp: NaN, dew: NaN, rain: NaN, cape: NaN }, 1800, W).level, 'good');
  assert.equal(hourVerdict(clear, 1800).level, 'ok');
});
