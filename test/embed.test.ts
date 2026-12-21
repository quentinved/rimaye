import test from 'node:test';
import assert from 'node:assert/strict';
import { embedBase, embedCode, embedded } from '../web/src/embed.ts';

test('an embed shows a route and nothing else', () => {
  assert.deepEqual(embedded('c2c/route/42'), { source: 'c2c', id: 42 });
  for (const bad of [null, '', 'c2c/outing/42', 'c2c/route/x', '../route/1', 'c2c/route/1/line.gpx'])
    assert.equal(embedded(bad), null, String(bad));
  assert.equal(embedBase('topo'), 'topo');
  assert.equal(embedBase('<script>'), 'satellite');
});

test('a title with quotes and tags stays text in the code to paste', () => {
  const code = embedCode('https://a.test', { source: 'c2c', id: 42 }, 'Le "Y" <img src=x>', 'topo');
  assert.ok(code.includes('src="https://a.test/embed/?doc=c2c/route/42&amp;base=topo"'));
  assert.ok(!code.includes('<img'));
  assert.equal(code.match(/title="([^"]*)"/)?.[1], 'Le &quot;Y&quot; &lt;img src=x&gt;');
});
