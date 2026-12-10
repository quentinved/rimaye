import test from 'node:test';
import assert from 'node:assert/strict';
import { readFrom, readingHtml, scoreBand } from '../web/src/trust.ts';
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

test('a reading names what it was read from, and says so when it had only the itinerary', () => {
  assert.equal(
    readFrom({ bulletin: 'Météo-France', forecast: true, outings: 3 }),
    'du bulletin d’avalanche de Météo-France, de la prévision <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> au sommet et de 3 sorties du dernier mois',
  );
  assert.equal(readFrom({ bulletin: null, forecast: false, outings: 1 }), 'de 1 sortie du dernier mois');
  assert.equal(readFrom({ bulletin: null, forecast: false, outings: 0 }), 'de la fiche de l’itinéraire seulement');
});

const reading: Reading = {
  days: [
    { date: '2026-12-10', score: 62 },
    { date: '2026-12-11', score: 35 },
    { date: '2026-12-12', score: 81 },
  ],
  certainty: 'medium',
  summary: 'Risque 3 <marqué> en versant nord.',
  factors: [{ topic: 'avalanche', effect: 'against', text: 'Plaques & vent.' }],
  unknowns: ['Aucune sortie récente.'],
  read_from: { bulletin: 'Météo-France', forecast: true, outings: 0 },
  made_at: '2026-12-10T13:32:00Z',
};

test('the card shows the three days with their bands, why, what is unknown, and that a model can be wrong', () => {
  const html = readingHtml(reading);
  const days = [...html.matchAll(/<li data-tone="(\w+)"><span>([^<]+)<\/span><b>(\d+)<\/b><em>([^<]+)<\/em>/g)];
  assert.deepEqual(
    days.map((d) => d.slice(1)),
    [
      ['good', 'Aujourd’hui', '62', 'Plutôt favorable'],
      ['bad', 'Demain', '35', 'Défavorable'],
      ['good', 'Samedi', '81', 'Favorable'],
    ],
  );
  assert.ok(html.includes('Risque 3 &lt;marqué&gt; en versant nord.'), 'the model’s words are escaped');
  assert.ok(html.includes('<li data-effect="against"><b>Avalanche</b><span>Plaques &amp; vent.</span></li>'));
  assert.ok(html.includes('Aucune sortie récente.'));
  assert.ok(html.includes('fiabilité moyenne') && html.includes('Une IA peut se tromper'));
  assert.ok(html.includes('pas un feu vert'));
});

test('a reading with nothing to explain shows no empty list', () => {
  const html = readingHtml({ ...reading, factors: [], unknowns: [] });
  assert.ok(!html.includes('trust-factors') && !html.includes('trust-unknowns'));
});
