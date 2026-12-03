import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromOsm } from '../web/src/place-search.ts';
import type { NominatimPlace } from '../web/src/sites/nominatim.ts';

const osm = (over: Partial<NominatimPlace>): NominatimPlace => ({
  display_name: '',
  lat: '45.8992',
  lon: '6.1294',
  boundingbox: ['45.89', '45.90', '6.12', '6.13'],
  ...over,
});

test('a house is called by its number and street, and told apart by its town', () => {
  const home = fromOsm(
    osm({
      name: '',
      display_name: '12, Rue Royale, Annecy, Haute-Savoie, Auvergne-Rhône-Alpes, 74000, France',
      address: { house_number: '12', road: 'Rue Royale', city: 'Annecy', county: 'Haute-Savoie', country: 'France' },
    }),
  );
  assert.deepEqual(home, {
    name: '12 Rue Royale',
    lon: 6.1294,
    lat: 45.8992,
    about: 'Annecy · Haute-Savoie · France',
  });
});

test('a town keeps its own name and does not say it twice', () => {
  const town = fromOsm(
    osm({
      name: 'Annecy',
      display_name: 'Annecy, Haute-Savoie, Auvergne-Rhône-Alpes, France',
      address: { city: 'Annecy', county: 'Haute-Savoie', country: 'France' },
    }),
  );
  assert.equal(town.name, 'Annecy');
  assert.equal(town.about, 'Haute-Savoie · France');
});

test('a hit without address parts is called by the start of its display name', () => {
  assert.equal(fromOsm(osm({ display_name: 'Col de la Forclaz, Talloires, France' })).name, 'Col de la Forclaz');
});
