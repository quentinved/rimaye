import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLight, READING_LIGHT } from '../web/src/geo.ts';
import { fetchTile } from '../web/src/sites/http.ts';
import { workerFor } from '../web/src/terrain.ts';

test('the layers of one place are drawn by one worker, and a screen of places by all of them', () => {
  const at = (kind: 'mesh' | 'wall', z: number, x: number, y: number): number => workerFor({ kind, z, x, y }, 4);
  assert.equal(at('wall', 14, 8505, 5838), at('wall', 14, 8504, 5839), 'four tiles that share a parent');
  assert.equal(at('mesh', 14, 8505, 5838), at('wall', 13, 4252, 2919), 'the mesh, with the tile it is read from');
  const used = new Set<number>();
  for (let x = 8500; x < 8506; x++) for (let y = 5836; y < 5840; y++) used.add(at('wall', 14, x, y));
  assert.equal(used.size, 4);
});

test('at night the map following the clock stays readable, and an hour picked on the dial stays dark', () => {
  const night = { azimuth: 20, altitude: -40 };
  assert.equal(mapLight(night, true), READING_LIGHT);
  assert.equal(mapLight(night, false), night);
  const day = { azimuth: 180, altitude: 20 };
  assert.equal(mapLight(day, true), day);
});

test('a tile is asked again once when the site stumbles, not when it has no such tile', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answers = [503, 200, 404];
  const ask = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: answers.shift()! }));
  const again = fetchTile('https://a.test/1');
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(1000);
  assert.equal((await again).status, 200);
  assert.equal((await fetchTile('https://a.test/2')).status, 404);
  assert.equal(ask.mock.callCount(), 3);
});
