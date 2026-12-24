import assert from "node:assert/strict";
import test from "node:test";
import { daysOpen, formatDay, formatTimestamp, inMonth, limaParts, monthName, monthTitle, yearWindow } from "../lib/time";

const at = (iso: string) => Date.parse(iso) / 1000;

test("late evening in Lima still belongs to that day, month and year", () => {
  const lastNight = at("2026-11-30T21:00:00-05:00");
  assert.equal(inMonth(lastNight, 2026, 11), true);
  assert.equal(inMonth(lastNight, 2026, 12), false);
  assert.equal(formatDay(lastNight), "Nov 30, 2026");
  assert.match(formatTimestamp(lastNight), /Nov 30, 2026, 9:00\sPM/);
  assert.deepEqual(limaParts(new Date("2026-12-31T23:59:59-05:00")), { year: 2026, month: 12, day: 31 });
  assert.deepEqual(limaParts(new Date("2027-01-01T00:00:00-05:00")), { year: 2027, month: 1, day: 1 });
});

test("a year runs from midnight to midnight in Lima, with no gap between years", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  assert.deepEqual(yearWindow(2025, now), { gte: at("2025-01-01T00:00:00-05:00"), lt: at("2026-01-01T00:00:00-05:00") });
  assert.deepEqual(yearWindow(2026, now), { gte: at("2026-01-01T00:00:00-05:00"), lte: now.getTime() / 1000 });
  // Already 2027 in UTC, still 2026 in Lima.
  const eve = new Date("2027-01-01T03:00:00Z");
  assert.equal(yearWindow(2026, eve).lte, eve.getTime() / 1000);
});

test("days open count Lima dates", () => {
  assert.equal(daysOpen(at("2026-12-01T08:00:00-05:00"), at("2026-12-01T22:00:00-05:00")), 0);
  assert.equal(daysOpen(at("2026-12-01T22:00:00-05:00"), at("2026-12-02T01:00:00-05:00")), 1);
});

test("month names do not shift", () => {
  assert.equal(monthTitle(2026, 1), "January 2026");
  assert.equal(monthName(12), "Dec");
});
