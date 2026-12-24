export type YearWindow = {
  gte: number;
  lt?: number;
  lte?: number;
};

/** Dates follow Lima wherever the server runs. Peru is UTC-5 all year, with no daylight saving. */
const LIMA_OFFSET_HOURS = 5;
const LIMA = "America/Lima";

export function limaParts(at: Date) {
  const shifted = new Date(at.getTime() - LIMA_OFFSET_HOURS * 3_600_000);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

function partsOf(unixSeconds: number) {
  return limaParts(new Date(unixSeconds * 1000));
}

/** The first second of a year in Lima. */
export function yearStart(year: number) {
  return Date.UTC(year, 0, 1, LIMA_OFFSET_HOURS) / 1000;
}

export function yearWindow(year: number, now = new Date()): YearWindow {
  const gte = yearStart(year);
  if (year === limaParts(now).year) return { gte, lte: Math.floor(now.getTime() / 1000) };
  return { gte, lt: yearStart(year + 1) };
}

export function inMonth(unixSeconds: number, year: number, month: number) {
  const parts = partsOf(unixSeconds);
  return parts.year === year && parts.month === month;
}

export function daysOpen(openedAt: number, closedAt: number | null, now = new Date()) {
  const start = partsOf(openedAt);
  const end = partsOf(closedAt ?? Math.floor(now.getTime() / 1000));
  const days = (Date.UTC(end.year, end.month - 1, end.day) - Date.UTC(start.year, start.month - 1, start.day)) / 86_400_000;
  return Math.max(0, Math.round(days));
}

export function monthTitle(year: number, month: number) {
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(Date.UTC(year, month - 1, 1));
}

export function monthName(month: number) {
  return new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(Date.UTC(2026, month - 1, 1));
}

export function formatTimestamp(unixSeconds: number) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: LIMA,
  }).format(new Date(unixSeconds * 1000));
}

export function formatDay(unixSeconds: number) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: LIMA,
  }).format(new Date(unixSeconds * 1000));
}

const SYNC_EVERY_MS = 10 * 60_000;
const YEAR_SETTLE_MS = 60 * 60_000;

export function syncIsDue(updatedAtMs: number, nowMs: number, closePending: boolean) {
  return closePending || nowMs - updatedAtMs >= SYNC_EVERY_MS;
}

/** A year is complete only if its last sync ran after it ended, with time for the last blocks to finalize. */
export function yearIsFinal(year: number, updatedAtMs: number) {
  return updatedAtMs >= yearStart(year + 1) * 1000 + YEAR_SETTLE_MS;
}
