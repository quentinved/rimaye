import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, renderMarkdown, fmtKm, inTurn, placeKind } from '../web/src/ui.ts';
import { routeOfPath } from '../web/src/address.ts';

test('escapeHtml leaves nothing a browser would read as markup', () => {
  assert.equal(
    escapeHtml(`<img src=x onerror="a('b')"> & co`),
    '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt; &amp; co',
  );
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(1200), '1200');
});

test('text from a source keeps its paragraphs, lists and links, and none of its own tags', () => {
  assert.equal(
    renderMarkdown('## Approach\nFrom the **hut**, *north*.\n- rope\n- <script>alert(1)</script>'),
    '<h4>Approach</h4><p>From the <strong>hut</strong>, <em>north</em>.</p>' +
      '<ul><li>rope</li><li>&lt;script&gt;alert(1)&lt;/script&gt;</li></ul>',
  );
  assert.equal(renderMarkdown('[img=123 right]A photo[/img]Above the col.'), '<p>Above the col.</p>');
  assert.equal(renderMarkdown(null), '');
});

test('the pitches of a climb read as one topo, numbered in order, between the lists around them', () => {
  assert.equal(
    renderMarkdown('- rope\nL# | 5c | 30 m\nL# | 6a | Up the crack\n- nuts'),
    '<ul><li>rope</li></ul>' +
      '<table class="pitches"><tbody><tr><td>L1</td><td>5c</td><td>30 m</td></tr>' +
      '<tr><td>L2</td><td>6a</td><td>Up the crack</td></tr></tbody></table>' +
      '<ul><li>nuts</li></ul>',
  );
});

test('a link in a source text opens only what starts with http, and cannot break out of its attribute', () => {
  assert.equal(
    renderMarkdown('[topo](https://example.org/a?b=1&c=2)'),
    '<p><a href="https://example.org/a?b=1&amp;c=2" target="_blank" rel="noopener">topo</a></p>',
  );
  assert.equal(
    renderMarkdown('[[routes/53957/fr|Voie normale]]'),
    '<p><a href="https://www.camptocamp.org/routes/53957" target="_blank" rel="noopener">Voie normale</a></p>',
  );
  assert.ok(!renderMarkdown('[x](javascript:alert(1))').includes('<a'));
  assert.ok(!renderMarkdown('[x](https://a.org/"onmouseover="alert(1))').includes('"onmouseover'));
});

test('distances read in metres under a kilometre, then in kilometres', () => {
  assert.equal(fmtKm(840), '840 m');
  assert.equal(fmtKm(8440), '8.4 km');
  assert.equal(fmtKm(12600), '13 km');
});

test('a waypoint type the app has no word for is a place', () => {
  assert.equal(placeKind('access'), 'Départ');
  assert.equal(placeKind('virtual'), 'Lieu');
});

test('lists taken in turn keep a shorter one near the top', () => {
  assert.deepEqual(inTurn(['c1', 'c2', 'c3'], ['s1']), ['c1', 's1', 'c2', 'c3']);
  assert.deepEqual(inTurn([], ['s1', 's2']), ['s1', 's2']);
  assert.deepEqual(inTurn<string>(), []);
});

test('a route’s own address names the route, whatever its words', () => {
  assert.equal(routeOfPath('/itineraire/c2c-45679/pointe-de-l-etendard-couloir-ne'), 'c2c/route/45679');
  assert.equal(routeOfPath('/itineraire/osm-7'), 'osm/route/7');
  for (const path of ['/', '/itineraires/ski-de-rando', '/itineraire/c2c', '/about/'])
    assert.equal(routeOfPath(path), null, path);
});
