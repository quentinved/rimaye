import { test } from 'node:test';
import assert from 'node:assert/strict';
import { declination, decimalYear } from '../web/src/magnetic.ts';

// NOAA's own test values for WMM2025 (WMM2025_TestValues.txt): year, height (km), latitude, longitude, declination.
const NOAA: [number, number, number, number, number][] = [
  [2025.0, 28, 89, -121, -99.77],
  [2025.0, 48, 80, -96, -29.91],
  [2025.0, 54, 82, 87, 54.89],
  [2025.0, 65, 43, 93, 0.5],
  [2025.0, 51, -33, 109, -5.49],
  [2025.0, 3, -50, -103, 27.96],
  [2025.0, 18, 0, 21, 1.29],
  [2025.5, 63, 26, 81, 0.51],
  [2025.5, 69, 38, -144, 12.93],
  [2025.5, 50, -70, -133, 57.21],
  [2025.5, 44, 33, -118, 11.1],
  [2026.0, 74, -57, 3, -22.51],
  [2026.0, 46, -24, -122, 14.01],
];

test('the declination matches the values NOAA publishes for its model', () => {
  for (const [year, km, lat, lon, want] of NOAA)
    assert.ok(Math.abs(declination(lat, lon, year, km) - want) < 0.01, `${lat}, ${lon} in ${year}`);
});

test('in the Alps the compass points a little east of true north', () => {
  const chamonix = declination(45.92, 6.87, 2026.9);
  assert.ok(chamonix > 2.5 && chamonix < 4, String(chamonix));
});

test('the year runs as a decimal from its first day', () => {
  assert.equal(decimalYear(new Date(Date.UTC(2026, 0, 1))), 2026);
  assert.ok(Math.abs(decimalYear(new Date(Date.UTC(2026, 6, 2, 12))) - 2026.5) < 0.001);
});
