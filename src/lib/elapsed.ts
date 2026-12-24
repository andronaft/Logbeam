/** "Elapsed": how far into the log an entry is, instead of doing the sum from two timestamps. */

/** The earliest time of a log; null when it has none. Merged logs don't have to start with it. */
export function logStart(times: ArrayLike<number>): number | null {
  let start = Number.POSITIVE_INFINITY;
  for (let i = 0; i < times.length; i++) if (times[i] < start) start = times[i];
  return Number.isFinite(start) ? start : null;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** +0.0s, +12.3s, then +4:12 and +1:04:12. Cut, not rounded: +59.99s is not yet a minute. */
export function formatElapsed(ms: number): string {
  if (ms < 60_000) return `+${(Math.floor(Math.max(0, ms) / 100) / 10).toFixed(1)}s`;
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? `+${hours}:${pad(minutes)}:${pad(seconds % 60)}` : `+${minutes}:${pad(seconds % 60)}`;
}

/** The same from a line in the middle of the log: entries before it are negative, -3.2s. */
export function formatOffset(ms: number): string {
  return ms < 0 ? formatElapsed(-ms).replace('+', '-') : formatElapsed(ms);
}
