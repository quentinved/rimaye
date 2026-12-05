import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const page = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '');
const en = page('web/about/index.html');
const fr = page('web/about/fr/index.html');
const ids = (html: string): string[] => [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1] ?? '');
const media = (html: string): string[] => [...html.matchAll(/media\/([\w./-]+)/g)].map((m) => m[1] ?? '').sort();

test('the french page has every section, picture and film of the english one', () => {
  assert.ok(fr, 'web/about/fr/index.html is missing');
  assert.deepEqual(ids(fr), ids(en));
  assert.deepEqual(media(fr), media(en));
});

test('both pages say where Rimaye is made', () => {
  assert.match(en, /Made in Chamonix\./);
  assert.match(fr, /Fait à Chamonix\./);
});

test('each page points to the other language', () => {
  assert.match(en, /<link rel="alternate" hreflang="fr" href="https:\/\/versant\.quentinvedrenne\.com\/about\/fr\/">/);
  assert.match(fr, /<link rel="alternate" hreflang="en" href="https:\/\/versant\.quentinvedrenne\.com\/about\/">/);
  assert.match(fr, /<html lang="fr">/);
});

test('the iphone app is offered, not asked for', () => {
  assert.doesNotMatch(en, /Ask for it through Feedback/);
});
