import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, offSheet, onSheet, PX_PER_MM, timePlan, utmGrid, zoomForScale } from '../web/src/sheet.ts';
import type { Sheet } from '../web/src/sheet.ts';
import { haversine, passageHours } from '../web/src/geo.ts';

const near = (a: number, b: number, tol: number, what = ''): void =>
  assert.ok(Math.abs(a - b) <= tol, `${what} ${a} is not within ${tol} of ${b}`);

const sheet = (scale: number): Sheet => ({
  center: [6.87, 45.92],
  zoom: zoomForScale(scale, 45.92),
  width: 194 * PX_PER_MM,
  height: 200 * PX_PER_MM,
});

test('at 1:25 000 four centimetres of paper are a kilometre of ground', () => {
  for (const scale of [25000, 50000]) {
    const s = sheet(scale);
    const a = offSheet(s, 100, 300);
    const b = offSheet(s, 100 + 40 * PX_PER_MM, 300);
    const c = offSheet(s, 100, 300 + 40 * PX_PER_MM);
    near(haversine(a, b), (40 * scale) / 1000, (0.002 * 40 * scale) / 1000, `east-west at 1:${scale}`);
    near(haversine(a, c), (40 * scale) / 1000, (0.002 * 40 * scale) / 1000, `north-south at 1:${scale}`);
  }
});

test('a position goes on the sheet and comes back', () => {
  const s = sheet(25000);
  const [x, y] = onSheet(s, [6.9, 45.9]);
  const [lng, lat] = offSheet(s, x, y);
  near(lng, 6.9, 1e-9);
  near(lat, 45.9, 1e-9);
  assert.deepEqual(onSheet(s, s.center), [s.width / 2, s.height / 2]);
});

test('the UTM grid crosses the sheet every kilometre, four centimetres apart at 1:25 000', () => {
  const s = sheet(25000);
  const { zone, lines } = utmGrid(s);
  assert.equal(zone, 32);
  const east = lines.filter((l) => l.axis === 'e');
  const north = lines.filter((l) => l.axis === 'n');
  // 194 by 200 mm: four or five lines each way.
  assert.ok(east.length >= 4 && east.length <= 5, String(east.length));
  assert.ok(north.length >= 4 && north.length <= 6, String(north.length));
  const [a, b] = east;
  assert.ok(a && b);
  near(b.value - a.value, 1000, 0);
  near((b.points[4]![0] - a.points[4]![0]) / PX_PER_MM, 40, 0.2, 'mm between eastings');
  // Grid north is a degree or so off true north at the edge of a zone.
  const tilt = Math.atan2(a.points[8]![0] - a.points[0]![0], a.points[0]![1] - a.points[8]![1]);
  assert.ok(Math.abs(tilt) > 0.005 && Math.abs(tilt) < 0.05, String(tilt));
});

// A line sampled every 100 m: up 1 000 m in 5 km, down 400 m in 2 km, up 300 m in 2 km.
const climb = (): { d: number[]; e: number[] } => {
  const d = Array.from({ length: 91 }, (_, i) => i * 100);
  const e = d.map((m) => (m <= 5000 ? 1000 + m / 5 : m <= 7000 ? 2000 - (m - 5000) / 5 : 1600 + (m - 7000) * 0.15));
  return { d, e };
};

test('a time plan has the start, each high and low point, and the end, with the hours of the whole line', () => {
  const { d, e } = climb();
  const plan = timePlan(d, e, 'hike');
  assert.deepEqual(
    plan.map((r) => [r.kind, r.d, Math.round(r.e)]),
    [
      ['start', 0, 1000],
      ['high', 5000, 2000],
      ['low', 7000, 1600],
      ['end', 9000, 1900],
    ],
  );
  assert.deepEqual(
    plan.map((r) => [Math.round(r.gain), Math.round(r.loss)]),
    [
      [0, 0],
      [1000, 0],
      [0, 400],
      [300, 0],
    ],
  );
  assert.equal(plan.at(-1)?.hours, passageHours(d, e, 'hike').at(-1));
  assert.ok(plan.every((r, i) => i === 0 || r.hours > plan[i - 1]!.hours));
});

test('a bump smaller than the rise asked is not a row, and a line of one point has no plan', () => {
  const { d, e } = climb();
  // 60 m down and up again on the way to the top.
  const bumpy = e.map((h, i) => (i >= 20 && i <= 26 ? h - 60 : h));
  assert.deepEqual(
    timePlan(d, bumpy, 'hike').map((r) => r.kind),
    ['start', 'high', 'low', 'end'],
  );
  assert.deepEqual(
    timePlan(d, e, 'hike', 500).map((r) => r.kind),
    ['start', 'end'],
  );
  // 30 m down from the car park before the climb: the climb starts there, the plan does not say so.
  const dip = e.map((h, i) => (i <= 3 ? 1000 - i * 10 : h));
  assert.deepEqual(
    timePlan(d, dip, 'hike').map((r) => r.kind),
    ['start', 'high', 'low', 'end'],
  );
  assert.deepEqual(timePlan([0], [1000], 'hike'), []);
});

test('a clock time is the start and the hours gone, past midnight too', () => {
  assert.equal(clock('07:00', 2.5), '09:30');
  assert.equal(clock('22:30', 3), '01:30');
  assert.equal(clock('06:45', 0), '06:45');
  assert.equal(clock('', 2), '');
});
