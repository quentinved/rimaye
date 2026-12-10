import test from 'node:test';
import assert from 'node:assert/strict';
import { paragraphs } from '../web/src/assistant.ts';

test('the assistant’s words are paragraphs of escaped text, the refs left to the cards', () => {
  assert.equal(
    paragraphs('Le Tour Noir [[c2c/route/12]] : 900 m <D+>.\nCalme.\n\n\nOu bien [[skitour/route/7]] .'),
    '<p>Le Tour Noir : 900 m &lt;D+&gt;.<br>Calme.</p><p>Ou bien .</p>',
  );
  assert.equal(paragraphs('  \n\n '), '');
});
