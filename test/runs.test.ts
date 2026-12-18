import test from 'node:test';
import assert from 'node:assert/strict';
import { aroundResort, runLevels } from '../web/src/runs.ts';

// Tignes - Val d'Isère, as OpenSkiMap's export gives it (km).
const TIGNES = {
  advanced: 20.7,
  easy: 94.8,
  expert: 11.4,
  freeride: 6.6,
  intermediate: 65.3,
  novice: 21.6,
  other: 0.6,
};

test('a European resort reads green, blue, red and black, then freeride and the ungraded runs', () => {
  assert.deepEqual(
    runLevels('europe', TIGNES).map((l) => [l.label, l.km]),
    [
      ['Vertes', 21.6],
      ['Bleues', 94.8],
      ['Rouges', 65.3],
      ['Noires', 32.1],
      ['Freeride', 6.6],
      ['Autres', 0.6],
    ],
  );
});

test('in North America the easy runs are green and the intermediate ones blue, with no red', () => {
  const levels = runLevels('north_america', { novice: 2.2, easy: 74.1, intermediate: 125.2, expert: 29.8 });
  assert.deepEqual(
    levels.map((l) => [l.label, l.km]),
    [
      ['Vertes', 76.3],
      ['Bleues', 125.2],
      ['Noires', 29.8],
    ],
  );
});

test('in Japan the easy runs are green and the intermediate ones red', () => {
  const labels = runLevels('japan', { easy: 3, intermediate: 2 }).map((l) => l.label);
  assert.deepEqual(labels, ['Vertes', 'Rouges']);
});

test('an unknown convention reads as Europe, and an unknown grade as ungraded', () => {
  assert.deepEqual(
    runLevels(null, { easy: 1, gnarly: 2 }).map((l) => l.label),
    ['Bleues', 'Autres'],
  );
});

test('the box around a resort reaches 2 km past its runs on every side', () => {
  const [w, s, e, n] = aroundResort([6.9, 45.4, 7.0, 45.5], 2).split(',').map(Number);
  assert.ok(Math.abs((45.4 - (s ?? 0)) * 111 - 2) < 0.01);
  assert.ok(Math.abs(((n ?? 0) - 45.5) * 111 - 2) < 0.01);
  assert.ok((w ?? 0) < 6.9 && (e ?? 0) > 7.0 && (e ?? 0) - 7.0 > (n ?? 0) - 45.5);
});
