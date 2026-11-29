import { test } from 'node:test';
import assert from 'node:assert/strict';
import { problems } from '../no-any.ts';

// Spelt in pieces, or this file would break the rule it tests.
const A = ['a', 'n', 'y'].join('');

test('a written any is refused wherever a type goes, a default type parameter included', () => {
  for (const line of [`let a: ${A};`, `f(x as ${A});`, `const xs: ${A}[] = [];`, `type T<U = ${A}> = U;`, `g<${A}>();`])
    assert.equal(problems('web/src/a.ts', line).length, 1, line);
  assert.deepEqual(problems('web/src/a.ts', '// any is fine in a comment\nconst many = 1;'), []);
});

test('a URL in a string does not hide the rest of its line', () => {
  assert.equal(problems('web/src/a.ts', `const u = 'https://example.org'; f(u as ${A});`).length, 1);
});

test('fetch is refused anywhere in web/src but its sites folder, subfolders included', () => {
  assert.equal(problems('web/src/a.ts', 'fetch(u);').length, 1);
  assert.equal(problems('web/src/deep/b.ts', 'fetch(u);').length, 1);
  assert.deepEqual(problems('web/src/sites/c.ts', 'fetch(u);'), []);
  assert.deepEqual(problems('test/d.test.ts', 'fetch(u);'), []);
});
