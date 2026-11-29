import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStored, writeStored } from '../web/src/ui.ts';

// A browser's localStorage, as far as the helpers use it. A browser that blocks site data throws on the very
// access to it.
const kept = new Map<string, string>();
let blocked = false;
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  get: () => {
    if (blocked) throw new DOMException('The operation is insecure.', 'SecurityError');
    return {
      getItem: (key: string): string | null => kept.get(key) ?? null,
      setItem: (key: string, value: string): void => void kept.set(key, value),
    };
  },
});

test('what is kept reads back as it was written', () => {
  assert.ok(writeStored('prefs', { season: 'winter' }));
  assert.deepEqual(readStored('prefs', {}), { season: 'winter' });
  writeStored('side', null);
  assert.equal(readStored<number | null>('side', null), null);
});

test('text kept as it is rather than as JSON still reads as text, and only where text is expected', () => {
  kept.set('owner', 'k3y-not-json');
  assert.equal(readStored('owner', ''), 'k3y-not-json');
  assert.deepEqual(readStored<string[]>('owner', []), []);
});

test('a browser that blocks site data reads as nothing kept, and refuses to keep', () => {
  blocked = true;
  assert.equal(readStored('owner', ''), '');
  assert.equal(writeStored('owner', 'x'), false);
  blocked = false;
});
