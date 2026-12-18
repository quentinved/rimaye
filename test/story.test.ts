import test from 'node:test';
import assert from 'node:assert/strict';
import { storyName, wrap } from '../web/src/story.ts';

// One unit a character, as a monospace font would measure.
const width = (s: string): number => s.length;

test('words_fill_each_line_up_to_the_width', () => {
  assert.deepEqual(wrap('Couloir de la Grande Casse', 12, width), ['Couloir de', 'la Grande', 'Casse']);
});

test('a_title_past_its_lines_ends_in_an_ellipsis_that_fits', () => {
  const lines = wrap('Couloir de la Grande Casse', 12, width, 2);
  assert.equal(lines.length, 2);
  assert.equal(lines[1], 'la Grande C…');
  assert.ok(lines.every((l) => width(l) <= 12));
});

test('a_word_wider_than_the_line_keeps_a_line_of_its_own', () => {
  assert.deepEqual(wrap('à Schreckhornhütte', 6, width), ['à', 'Schreckhornhütte']);
});

test('the_file_is_named_after_the_line_without_accents', () => {
  assert.equal(
    storyName('Arête des Cosmiques (Aiguille du Midi)', 'mp4'),
    'rimaye-arete-des-cosmiques-aiguille-du-midi.mp4',
  );
  assert.equal(storyName('', 'jpg'), 'rimaye-survol.jpg');
});
