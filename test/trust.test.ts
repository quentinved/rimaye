import test from 'node:test';
import assert from 'node:assert/strict';
import { bestLine, readFrom, readingHtml, scoreBand } from '../web/src/trust.ts';
import type { Reading } from '../web/src/trust.ts';

test('a score reads green from 60, amber from 40, red under', () => {
  assert.deepEqual(scoreBand(100), { label: 'Favorable', tone: 'good' });
  assert.deepEqual(scoreBand(80), { label: 'Favorable', tone: 'good' });
  assert.deepEqual(scoreBand(79), { label: 'Plutôt favorable', tone: 'good' });
  assert.deepEqual(scoreBand(60), { label: 'Plutôt favorable', tone: 'good' });
  assert.deepEqual(scoreBand(59), { label: 'Mitigé', tone: 'mixed' });
  assert.deepEqual(scoreBand(40), { label: 'Mitigé', tone: 'mixed' });
  assert.deepEqual(scoreBand(39), { label: 'Défavorable', tone: 'bad' });
  assert.deepEqual(scoreBand(19), { label: 'Très défavorable', tone: 'bad' });
});

const reading: Reading = {
  days: [
    { date: '2026-12-10', score: 62 },
    { date: '2026-12-11', score: 35 },
    { date: '2026-12-12', score: 81 },
    { date: '2026-12-13', score: 55 },
    { date: '2026-12-14', score: 30 },
  ],
  best: { date: '2026-12-12', text: 'La neige de jeudi aura <deux> jours pour se tasser.' },
  certainty: 'medium',
  summary: 'Risque 3 <marqué> en versant nord.',
  factors: [{ topic: 'avalanche', effect: 'against', text: 'Plaques & vent.' }],
  unknowns: ['Aucune sortie récente.'],
  read_from: {
    bulletin: 'Météo-France',
    forecast: true,
    outings: 0,
    measured: ['date', 'gusts_kmh', 'snow_cm', 't_max_c', 't_min_c', 'grade', 'ratings', 'unknown_value'],
  },
  made_at: '2026-12-10T13:32:00Z',
};

test('the card shows each day as a bar in its band, stars the best and says why in one line', () => {
  const html = readingHtml(reading);
  const days = [
    ...html.matchAll(
      /<li data-tone="(\w+)"( data-best)? style="--s:(\d+)%"><span>([^<]+)<\/span><i><\/i><b>(\d+)<\/b><em>([^<]+)<\/em>/g,
    ),
  ];
  assert.deepEqual(
    days.map((d) => d.slice(1)),
    [
      ['good', undefined, '62', 'Aujourd’hui', '62', 'Plutôt favorable'],
      ['bad', undefined, '35', 'Demain', '35', 'Défavorable'],
      ['good', ' data-best', '81', 'Samedi', '81', 'Favorable'],
      ['mixed', undefined, '55', 'Dimanche', '55', 'Mitigé'],
      ['bad', undefined, '30', 'Lundi', '30', 'Défavorable'],
    ],
  );
  assert.ok(
    html.includes(
      '<p class="trust-best"><b>Meilleur jour : samedi.</b> La neige de jeudi aura &lt;deux&gt; jours pour se tasser.</p>',
    ),
  );
  assert.ok(html.includes('Risque 3 &lt;marqué&gt; en versant nord.'), 'the model’s words are escaped');
  assert.ok(html.includes('<details class="trust-why"><summary>Pourquoi ces scores</summary>'), 'why is behind a tap');
  assert.ok(html.includes('<li data-effect="against"><b>Avalanche</b><span>Plaques &amp; vent.</span></li>'));
  assert.ok(html.includes('Aucune sortie récente.'));
  assert.ok(html.includes('fiabilité moyenne') && html.includes('Une IA peut se tromper'));
  assert.ok(html.includes('Au-delà de demain, pas de bulletin'));
  assert.ok(html.includes('pas un feu vert'));
});

test('when no day reaches 40 none is starred and the line says none is favorable', () => {
  const low = { ...reading, days: reading.days.map((d) => ({ ...d, score: Math.min(d.score, 35) })) };
  assert.equal(
    bestLine(low),
    '<p class="trust-best"><b>Aucun jour favorable.</b> La neige de jeudi aura &lt;deux&gt; jours pour se tasser.</p>',
  );
  assert.ok(!readingHtml(low).includes('data-best'));
  assert.equal(
    bestLine({ ...reading, best: { date: '2026-12-10', text: null } }),
    '<p class="trust-best"><b>Meilleur jour : aujourd’hui.</b></p>',
  );
});

test('a reading kept from before the best day was asked still shows its days, with no best line', () => {
  const { best: _, ...old } = reading;
  const html = readingHtml({ ...old, days: reading.days.slice(0, 3) });
  assert.equal(bestLine(old), '');
  assert.ok(!html.includes('trust-best') && !html.includes('data-best'));
  assert.equal([...html.matchAll(/<li data-tone=/g)].length, 3);
});

test('the chips name the bulletin, the forecast, the outings and each value it had, once, in the card’s order', () => {
  assert.equal(
    readFrom(reading),
    '<ul class="trust-read"><li>Bulletin d’avalanche Météo-France</li><li>Prévision <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> au sommet</li><li>Neige fraîche</li><li>Rafales</li><li>Températures</li><li>Cotations</li></ul>',
  );
  const before = { bulletin: null, forecast: false, outings: 1 };
  assert.equal(
    readFrom({ ...reading, read_from: before }),
    '<ul class="trust-read"><li>1 sortie du dernier mois</li></ul>',
  );
  assert.equal(
    readFrom({ ...reading, read_from: { ...before, outings: 0 } }),
    '<ul class="trust-read"><li>La fiche de l’itinéraire seulement</li></ul>',
  );
});

test('a reading with nothing to explain shows no empty list', () => {
  const html = readingHtml({ ...reading, factors: [], unknowns: [] });
  assert.ok(!html.includes('trust-factors') && !html.includes('trust-unknowns') && !html.includes('trust-why'));
});
