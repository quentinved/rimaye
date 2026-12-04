import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offSheet, onSheet, PX_PER_MM, utmGrid, zoomForScale } from '../web/src/sheet.ts';
import type { Sheet } from '../web/src/sheet.ts';
import { haversine } from '../web/src/geo.ts';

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
