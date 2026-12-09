/** The 30 UTC calendar dates ending today, inclusive. */
export function homeReleaseWindow(now: Date) {
  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - 29);
  return { start: start.toISOString().slice(0, 10), end: now.toISOString().slice(0, 10) };
}
