import test from 'node:test';
import assert from 'node:assert/strict';
import { difficulty, gradeChip, gradeNames, gradeTip, paintPitches, pitchRank } from '../web/src/difficulty.ts';

test('difficulty: one scale of four steps for every activity', () => {
  const cases: [activity: string | undefined, grade: string | null, want: number][] = [
    ['skitouring', '1.2', 1],
    ['skitouring', '2.3 · PD+', 2],
    ['skitouring', '3.1', 3],
    ['skitouring', '5.4 · TD', 4],
    ['skitouring', 'PD+', 2], // no ski grade: the alpine one
    ['hiking', 'T1', 1],
    ['hiking', 'T3', 3],
    ['hiking', 'T6', 4],
    ['snowshoeing', 'R2', 2],
    ['via_ferrata', 'K5', 4],
    ['mountain_biking', 'V3', 3],
    ['mountain_climbing', 'F+', 1],
    ['mountain_climbing', 'AD-', 3],
    ['mountain_climbing', 'D', 4],
    ['snow_ice_mixed', 'TD+', 4],
    ['mountain_climbing', 'ED4', 4],
    ['rock_climbing', '4c', 1],
    ['rock_climbing', '5c+', 2],
    ['rock_climbing', '6a', 3],
    ['rock_climbing', '7b+', 4],
    ['ice_climbing', '2', 1],
    ['ice_climbing', '3+', 2],
    ['ice_climbing', '5', 4],
    ['hiking', 'technique facile', 1], // SuisseMobile's words
    ['mountain_biking', 'technique moyenne', 2],
    ['snowshoeing', 'technique difficile', 3],
    ['hiking', null, 0],
    ['hiking', '', 0],
    [undefined, '?', 0],
  ];
  for (const [activity, grade, want] of cases) assert.equal(difficulty(activity, grade), want, `${activity} ${grade}`);
});

test('gradeNames: every grade with what it measures, no two named alike', () => {
  assert.deepEqual(
    gradeNames({ ski_exposition: 'E1', ski_rating: '2.3', public_transportation_rating: 'good service' }),
    [
      ['Ski (technique)', '2.3'],
      ['Exposition ski', 'E1'],
    ],
  );
  assert.deepEqual(gradeNames(null), []);
});

test('pitches sort by grade, read on the scale each is written in', () => {
  const sorted = (activity: string, grades: string[]): string[] =>
    [...grades].sort((a, b) => pitchRank(activity, a) - pitchRank(activity, b));
  assert.deepEqual(sorted('rock_climbing', ['6a+', '5b', '6a', '4c', '7a', '5c+']), [
    '4c',
    '5b',
    '5c+',
    '6a',
    '6a+',
    '7a',
  ]);
  assert.deepEqual(sorted('snow_ice_mixed', ['M4', 'M2/M3', 'WI4', 'M6']), ['M2/M3', 'M4', 'WI4', 'M6']);
  assert.equal(pitchRank('snow_ice_mixed', 'M2/M3'), pitchRank('snow_ice_mixed', 'M3'));
  assert.deepEqual(
    ['IV', '', '?'].map((g) => pitchRank('rock_climbing', g)),
    [0, 0, 0],
  );
});

test('a topo colours its pitches against each other: the crux red, the easiest green', () => {
  const row = (n: number, grade: string): string => `<tr><td>L${n}</td><td>${grade}</td></tr>`;
  const colours = (grades: string[]): (string | undefined)[] =>
    [
      ...paintPitches(grades.map((g, i) => row(i + 1, g)).join(''), 'snow_ice_mixed').matchAll(/<tr( data-d="\d")?/g),
    ].map((m) => m[1]?.slice(9, 10));
  assert.deepEqual(colours(['M2', 'M3', 'M3', '?']), ['1', '3', '3', undefined]); // an M3 can be the crux
  assert.deepEqual(colours(['M3', 'M5', 'M7']), ['1', '2', '3']);
  assert.deepEqual(colours(['M4']), ['3']);
});

test('a grade is explained by its scale and what it asks', () => {
  const cases: [activity: string | undefined, grade: string, scale: RegExp, asks: RegExp][] = [
    ['skitouring', '3.2 · AD', /^Cotation ski/, /3\.2 : de longues pentes à 35°/],
    ['hiking', 'T2', /^Échelle suisse de randonnée/, /T2 : un sentier de montagne/],
    ['hiking', 'technique moyenne', /^Cotation de SuisseMobile/, /la condition physique est cotée à part/],
    ['snowshoeing', 'R3', /^Cotation raquettes, de R1 à R5/, /R3 : assez difficile/],
    ['via_ferrata', 'K5', /^Cotation via ferrata/, /K5 : très difficile/],
    ['mountain_biking', 'V2', /^Cotation VTT en descente/, /V2 : peu difficile/],
    [
      'mountain_climbing',
      'D+',
      /^Cotation globale d’alpinisme/,
      /D\+\s:\sD veut dire «\sdifficile\s», le 4e des 6 degrés\.$/,
    ],
    [
      'mountain_climbing',
      'ED4',
      /^Cotation globale d’alpinisme/,
      /ED4\s:\sED veut dire «\sextrêmement difficile\s», le 6e des 6 degrés/,
    ],
    ['rock_climbing', '6a+', /^Cotation française d’escalade/, /6a\+ : pour grimpeurs réguliers/],
    ['rock_climbing', '3c', /^Cotation française d’escalade/, /accessible en débutant/],
    ['rock_climbing', '9a', /^Cotation française d’escalade/, /les plus durs/],
    ['ice_climbing', '4+', /^Cotation glace/, /4\+ : des longueurs soutenues/],
  ];
  for (const [activity, grade, scale, asks] of cases) {
    const tip = gradeTip(activity, grade);
    assert.match(tip, scale, grade);
    assert.match(tip, asks, grade);
  }
});

test('a grade not read has no explanation', () => {
  assert.equal(gradeTip('hiking', '?'), '');
  assert.equal(gradeTip('hiking', null), '');
});

test('a card says a grade with its difficulty in words and keeps the explanation for a tap', () => {
  const chip = gradeChip('hiking', 'T3');
  assert.match(chip, /<span class="grade">T3<\/span><i class="dot ring" style="background:#e0344c"><\/i>Difficile/);
  assert.match(chip, /data-tip="Échelle suisse de randonnée/);
  assert.equal(gradeChip('hiking', null), '');
  assert.doesNotMatch(gradeChip(undefined, '?'), /dot|data-tip/);
});
