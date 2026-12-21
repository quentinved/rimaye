import test from 'node:test';
import assert from 'node:assert/strict';
import { scaleColour } from '../web/src/model-grid.ts';
import { FIELDS, filled } from '../web/src/weather-map.ts';

test('a point the model skips takes the mean of the others, not a zero', () => {
  assert.deepEqual(filled([-10, null, -6]), [-10, -8, -6]);
  assert.deepEqual(filled([4, undefined, NaN]), [4, 4, 4]);
  assert.equal(filled([null, null]), null);
});

test('every scale rises, so a value falls between two of its steps', () => {
  for (const f of Object.values(FIELDS))
    f.scale.forEach((s, i) => assert.ok(!i || s[0] > f.scale[i - 1]![0], `${f.name}, step ${i}`));
});

test('the coldest air keeps its colour, dry air has none, and fog stands out from clear air', () => {
  assert.ok(scaleColour(FIELDS.temp.scale, -35)[3] > 0.5);
  assert.equal(scaleColour(FIELDS.precip.scale, 0)[3], 0);
  assert.ok(scaleColour(FIELDS.visibility.scale, 200)[3] > 0.6);
  assert.equal(scaleColour(FIELDS.visibility.scale, 60000)[3], 0);
});
