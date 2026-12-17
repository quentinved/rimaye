import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarSeason, periodOf, seasonStart, seasonToShow, usualMonths } from '../web/src/season.ts';

const day = (iso: string): Date => new Date(`${iso}T12:00:00`);

test('winter runs from 1 October to the end of March', () => {
  assert.equal(calendarSeason(day('2026-09-30')), 'summer');
  assert.equal(calendarSeason(day('2026-10-01')), 'winter');
  assert.equal(calendarSeason(day('2027-03-31')), 'winter');
  assert.equal(calendarSeason(day('2027-04-01')), 'summer');
});

test('a season starts on its last first day, last year if this year has not reached it', () => {
  assert.equal(seasonStart('winter', day('2026-12-11')), '2026-10-01');
  assert.equal(seasonStart('winter', day('2027-02-01')), '2026-10-01');
  assert.equal(seasonStart('summer', day('2026-12-11')), '2026-04-01');
  assert.equal(seasonStart('summer', day('2026-03-01')), '2025-04-01');
});

test('a choice made in this stretch of the calendar holds', () => {
  const today = day('2026-12-11');
  assert.equal(seasonToShow('summer', '2026-10-01', today), 'summer');
  assert.equal(seasonToShow('winter', '2026-10-01', today), 'winter');
});

test('a choice made in an earlier stretch gives way to the calendar', () => {
  assert.equal(seasonToShow('summer', '2026-04-01', day('2026-12-11')), 'winter');
  assert.equal(seasonToShow('summer', '2025-10-01', day('2026-12-11')), 'winter');
  assert.equal(seasonToShow('winter', '2026-10-01', day('2027-04-02')), 'summer');
});

test('a choice saved before choices expired counts as an earlier one', () => {
  assert.equal(seasonToShow('summer', undefined, day('2026-12-11')), 'winter');
  assert.equal(seasonToShow('summer', undefined, day('2026-07-01')), 'summer');
});

test('a choice made in December still holds in March', () => {
  const since = periodOf(day('2026-12-11'));
  assert.equal(seasonToShow('summer', since, day('2027-03-20')), 'summer');
});

test('a line is usually done in the months around its busiest that hold at least half as many', () => {
  //                         J  F  M  A   M   J   J  A  S  O  N  D
  assert.deepEqual(usualMonths([0, 1, 3, 12, 20, 15, 4, 1, 0, 0, 0, 0]), [3, 5]);
});

test('the months of a winter line wrap past December', () => {
  assert.deepEqual(usualMonths([10, 12, 4, 1, 0, 0, 0, 0, 0, 0, 2, 8]), [11, 1]);
});

test('the Couturier, busiest in April, is usually done from April to June', () => {
  // Its 92 outings on Camptocamp in December 2026: May alone is under half of April, the run goes through it.
  assert.deepEqual(usualMonths([2, 9, 12, 31, 15, 20, 1, 0, 0, 1, 0, 1]), [3, 5]);
});

test('a line done all year long spreads over eight months, and a few outings say nothing', () => {
  const [first, last] = usualMonths(Array<number>(12).fill(3)) ?? [0, 0];
  assert.equal((last - first + 12) % 12, 7);
  assert.equal(usualMonths([0, 0, 1, 2, 1, 0, 0, 0, 0, 0, 0, 0]), null);
});
