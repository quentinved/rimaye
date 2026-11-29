import test from 'node:test';
import assert from 'node:assert/strict';
import { nightOf } from '../web/src/nights.ts';

test('a hut is guarded only while its warden is in, and taken as guarded when it does not say', () => {
  assert.equal(nightOf('hut', 'wardened'), 'guarded');
  assert.equal(nightOf('hut', null), 'guarded');
  for (const warden of ['always_accessible', 'no_warden', 'key_needed']) assert.equal(nightOf('hut', warden), 'open');
});

test('shelters are open, bivouac spots and camps are camps, gîtes are gîtes', () => {
  assert.equal(nightOf('shelter', null), 'open');
  assert.equal(nightOf('gite', null), 'gite');
  for (const kind of ['bivouac', 'camp_site', 'base_camp']) assert.equal(nightOf(kind, null), 'camp');
});

test('a summit is no place to sleep', () => {
  assert.equal(nightOf('summit', null), null);
});
