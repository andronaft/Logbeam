import { describe, expect, it } from 'vitest';
import { formatElapsed, formatOffset, logStart } from '../src/lib/elapsed';

describe('elapsed time', () => {
  it('starts at the earliest time, wherever it is', () => {
    expect(logStart([Number.NaN, 500, 200, 900])).toBe(200);
    expect(logStart([Number.NaN])).toBeNull();
    expect(logStart([])).toBeNull();
  });

  it('is negative before the line it counts from', () => {
    expect(formatOffset(-3_200)).toBe('-3.2s');
    expect(formatOffset(-252_900)).toBe('-4:12');
    expect(formatOffset(0)).toBe('+0.0s');
    expect(formatOffset(1_500)).toBe('+1.5s');
  });

  it('is short for short logs and never rounds up', () => {
    expect(formatElapsed(0)).toBe('+0.0s');
    expect(formatElapsed(12_345)).toBe('+12.3s');
    expect(formatElapsed(59_999)).toBe('+59.9s');
    expect(formatElapsed(60_000)).toBe('+1:00');
    expect(formatElapsed(252_900)).toBe('+4:12');
    expect(formatElapsed(3_599_999)).toBe('+59:59');
    expect(formatElapsed(3_852_000)).toBe('+1:04:12');
    expect(formatElapsed(100 * 3_600_000)).toBe('+100:00:00');
  });
});
