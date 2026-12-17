import { describe, expect, it } from 'vitest';
import { parseLog } from '../src/lib/logs';
import { maskLog } from '../src/lib/maskLog';

const masked = (text: string) => maskLog(text, parseLog(text));

describe('a masked log for Compare', () => {
  it('masks values and keeps every line in its place', () => {
    const text = '2026-10-04 10:00:00 INFO start\npassword=hunter2hunter2\n\nend';
    expect(masked(text)).toBe('2026-10-04 10:00:00 INFO start\npassword=********\n\nend');
  });

  it('masks a private key that was cut off before its end', () => {
    const body = 'MHcCAQEEIFakeKeyBodyLineOneAAAAAAAAAAAAAAAAAAAAAAAA';
    expect(masked(`-----BEGIN EC PRIVATE KEY-----\n${body}\n${body}`)).not.toContain('FakeKeyBody');
  });

  it('masks a token with colour codes inside it', () => {
    const out = masked('using AKIA\u001b[31mIOSFODNN7EXAMPLQ\u001b[0m now');
    expect(out).not.toContain('IOSFODNN7EXAMPLQ');
  });
});
