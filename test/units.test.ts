import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distance, height, speed, speedOf, temperature, unitsFor } from '../web/src/units.ts';

test('the United States, Liberia and Myanmar read imperial, everyone else metric, Britain included', () => {
  assert.equal(unitsFor('en-US'), 'imperial');
  assert.equal(unitsFor('es-us'), 'imperial');
  assert.equal(unitsFor('my-MM'), 'imperial');
  assert.equal(unitsFor('en-GB'), 'metric');
  assert.equal(unitsFor('fr-FR'), 'metric');
  assert.equal(unitsFor('en'), 'metric');
});

test('heights are in metres or feet, grouped as the French page writes numbers', () => {
  assert.equal(height(4808, 'metric'), '4 808 m');
  assert.equal(height(4808, 'imperial'), '15 774 ft');
  assert.equal(height(2180, 'metric', 100), '2 200 m');
  assert.equal(height(2180, 'imperial', 100), '7 200 ft');
});

test('short distances are in metres or feet, long ones in km or miles', () => {
  assert.equal(distance(840, 'metric'), '840 m');
  assert.equal(distance(8440, 'metric'), '8.4 km');
  assert.equal(distance(120, 'imperial'), '394 ft');
  assert.equal(distance(8440, 'imperial'), '5.2 mi');
  assert.equal(distance(20000, 'imperial'), '12 mi');
});

test('wind is in km/h or mph, and temperatures in °C or °F with a true minus sign', () => {
  assert.equal(speed(30, 'metric'), '30 km/h');
  assert.equal(speed(30, 'imperial'), '19 mph');
  assert.equal(speedOf(50, 'imperial'), 31);
  assert.equal(temperature(-18, 'metric'), '−18 °C');
  assert.equal(temperature(-18, 'imperial'), '0 °F');
  assert.equal(temperature(-30, 'imperial'), '−22 °F');
  assert.equal(temperature(25, 'imperial'), '77 °F');
});
