import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { placeAt, releases } from '../web/src/roadmap.ts';

test('a dropped card lands between its neighbours, or past the ends', () => {
  assert.equal(placeAt([], 0), 1);
  assert.equal(placeAt([2, 4], 0), 1);
  assert.equal(placeAt([2, 4], 1), 3);
  assert.equal(placeAt([2, 4], 2), 5);
});

test('releases come newest first with their groups, unreleased left out', () => {
  const md = [
    '# Changelog',
    '## [Unreleased]',
    '### Added',
    '- not out yet',
    '## [0.2.0] - 2026-11-27',
    '### Added',
    '- **Beta**: feedback',
    '  and a roadmap.',
    '- A logo.',
    '### Fixed',
    '- A bug.',
    '## [0.1.0] - 2026-11-26',
    '### Added',
    '- The map.',
  ].join('\n');
  assert.deepEqual(releases(md), [
    {
      version: '0.2.0',
      date: '2026-11-27',
      groups: [
        { title: 'Added', items: ['**Beta**: feedback and a roadmap.', 'A logo.'] },
        { title: 'Fixed', items: ['A bug.'] },
      ],
    },
    { version: '0.1.0', date: '2026-11-26', groups: [{ title: 'Added', items: ['The map.'] }] },
  ]);
});

test('the real changelog starts with a dated version', () => {
  const [newest] = releases(readFileSync('CHANGELOG.md', 'utf8'));
  assert.match(newest?.version ?? '', /^\d+\.\d+\.\d+$/);
  assert.match(newest?.date ?? '', /^\d{4}-\d{2}-\d{2}$/);
});
