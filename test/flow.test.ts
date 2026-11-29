import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SPEED_COLORS,
  cellLngLat,
  cellOf,
  lattice,
  reliefShape,
  speedColor,
  summarize,
  windAt,
  windGrid,
} from '../web/src/flow.ts';
import type { Bounds, Lattice, ModelHour, WindGrid } from '../web/src/flow.ts';
import { angleBetween } from '../web/src/wind.ts';

const ALPS: Bounds = [6.9, 45.9, 7.1, 46.0];

// The same wind on every node of a 3 × 3 model grid.
const steady = (dir: number, speed: number, alt: number | null = null): ModelHour => ({
  bounds: ALPS,
  nx: 3,
  ny: 3,
  dir: Array(9).fill(dir),
  speed: Array(9).fill(speed),
  gust: Array(9).fill(speed * 1.5),
  alt,
});

// Ground at `height(dx, dy)` metres, dx and dy in metres east and north of the lattice's centre.
function ground(l: Lattice, height: (dx: number, dy: number) => number): Float32Array {
  const [w, s, e, n] = l.bounds;
  const elev = new Float32Array(l.nx * l.ny);
  for (let j = 0; j < l.ny; j++)
    for (let i = 0; i < l.nx; i++) {
      const [lon, lat] = cellLngLat(l, i, j);
      const dx = (lon - (w + e) / 2) * 111320 * Math.cos((lat * Math.PI) / 180);
      elev[j * l.nx + i] = height(dx, (lat - (s + n) / 2) * 111320);
    }
  return elev;
}
const middle = (g: WindGrid): ReturnType<typeof windAt> => windAt(g, 7.0, 45.95);

test('lattice: square cells, about as many as asked along the longer side', () => {
  const l = lattice(ALPS, 200);
  assert.equal(l.nx, 200);
  assert.ok(l.ny > 100 && l.ny < 160, String(l.ny));
  assert.ok(Math.abs(l.cell - 15500 / 200) < 3, String(l.cell)); // 0.2° of longitude at 46° N is 15.5 km
  const [x, y] = cellOf(l, ...cellLngLat(l, 17, 42));
  assert.ok(Math.abs(x - 17) < 1e-6 && Math.abs(y - 42) < 1e-6);
});

test('wind grid: the wind blows away from where it comes from, at the model speed between nodes', () => {
  const g = windGrid(steady(270, 20), lattice(ALPS, 60), null);
  const w = middle(g);
  assert.ok(w);
  assert.ok(Math.abs(w.dir - 270) < 0.5 && Math.abs(w.avg - 20) < 1e-3, JSON.stringify(w));
  assert.ok(g.u[0]! > 19.9, 'a west wind blows east');
  assert.equal(windAt(g, 8, 45.95), null, 'nothing outside the grid');
});

test('wind grid: two winds at an angle blend into a turn at their speed, not into a weaker wind', () => {
  const model: ModelHour = { ...steady(0, 20), nx: 2, ny: 2, dir: [0, 90, 0, 90], speed: [20, 20, 20, 20] };
  const w = middle(windGrid(model, lattice(ALPS, 60), null));
  assert.ok(w && Math.abs(w.dir - 45) < 1 && Math.abs(w.avg - 20) < 0.05, JSON.stringify(w));
});

test('a valley holds a slanting wind along its axis, and shelters its floor from a crosswind', () => {
  const l = lattice(ALPS, 200);
  // A valley running north to south: its floor at 1 000 m, its sides rising 1 200 m over 2.5 km.
  const relief = reliefShape(
    ground(l, (dx) => 1000 + 1200 * Math.min(1, (dx / 2500) ** 2)),
    l,
  );
  const slanting = middle(windGrid(steady(225, 20), l, relief)); // from the south-west
  assert.ok(slanting && angleBetween(slanting.dir, 180) < 25, `follows the valley: ${JSON.stringify(slanting)}`);
  const across = middle(windGrid(steady(270, 20), l, relief));
  assert.ok(across && across.avg < 8, `sheltered: ${JSON.stringify(across)}`);
  const free = windAt(windGrid(steady(270, 20), l, null), 7.0, 45.95);
  assert.ok(free && free.avg > 19, 'without the relief the model wind is drawn as it is');
});

test('a crest speeds the wind up and a hollow slows it', () => {
  const l = lattice(ALPS, 200);
  const hill = reliefShape(
    ground(l, (dx, dy) => 1500 + 800 * Math.exp(-(dx ** 2 + dy ** 2) / 1200 ** 2)),
    l,
  );
  const top = middle(windGrid(steady(270, 20), l, hill));
  assert.ok(top && top.avg > 23, `crest: ${JSON.stringify(top)}`);
  const bowl = reliefShape(
    ground(l, (dx, dy) => 1500 - 800 * Math.exp(-(dx ** 2 + dy ** 2) / 1200 ** 2)),
    l,
  );
  const bottom = middle(windGrid(steady(270, 20), l, bowl));
  assert.ok(bottom && bottom.avg < 15, `hollow: ${JSON.stringify(bottom)}`);
});

test('a free-air level is not drawn where the ground stands above it', () => {
  const l = lattice(ALPS, 60);
  const relief = reliefShape(
    ground(l, (dx) => (dx > 0 ? 3500 : 1500)),
    l,
  );
  const g = windGrid(steady(270, 40, 3000), l, relief);
  assert.equal(windAt(g, 7.08, 45.95), null, 'inside the mountain');
  assert.ok(windAt(g, 6.92, 45.95), 'above the valley');
  assert.ok(Number.isNaN(g.gust[0]!), 'the model gives gusts at the ground only');
});

test('summary: the sector most of the wind comes from, and the usual range', () => {
  const g = windGrid(steady(250, 18), lattice(ALPS, 40), null);
  const s = summarize(g, 0, 0, g.lattice.nx, g.lattice.ny);
  assert.ok(s);
  assert.equal(s.dir, 'W');
  assert.ok(Math.abs(s.low - 18) < 1e-3 && Math.abs(s.high - 18) < 1e-3 && Math.abs(s.gust - 27) < 1e-3);
  assert.equal(summarize(windGrid(steady(250, 1), g.lattice, null), 0, 0, 40, 40)?.dir, null, 'calm: no direction');
});

test('speed colours: each stop is its own colour, and between two stops a blend', () => {
  for (const [kmh, rgb] of SPEED_COLORS) assert.deepEqual(speedColor(kmh), rgb);
  assert.deepEqual(speedColor(12.5), [73, 187, 112]);
  assert.deepEqual(speedColor(-3), SPEED_COLORS[0]![1]);
  assert.deepEqual(speedColor(500), SPEED_COLORS.at(-1)![1]);
});
