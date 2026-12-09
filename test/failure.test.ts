import { describe, expect, it } from 'vitest';
import { FailureCard, failureLines, failureMarkdown, whyItFailed } from '../src/lib/failure';
import { findGroups } from '../src/lib/insights';
import { parseLog } from '../src/lib/logs';
import { maskSecrets } from '../src/lib/secrets';
import { findFailedTests } from '../src/lib/tests';

const cardOf = (text: string) => whyItFailed(parseLog(text), findGroups(parseLog(text)), findFailedTests(parseLog(text)));

const labels = {
  url: 'https://ci.example/job/1',
  mask: (text: string) => text,
  title: 'Why it failed',
  step: 'Step',
  exitCode: 'Exit code',
  tests: 'Failed tests',
  firstError: 'First error',
  more: (n: number) => `and ${n} more`,
};

describe('why a CI log failed', () => {
  const log = [
    '2026-10-04T10:00:00.1000000Z ##[group]Run actions/checkout@v4',
    '2026-10-04T10:00:01.0000000Z Syncing repository',
    '2026-10-04T10:00:02.0000000Z ##[endgroup]',
    '2026-10-04T10:00:03.0000000Z ##[group]Run npm test',
    '2026-10-04T10:00:04.0000000Z FAIL test/payments.test.ts > refunds partially',
    '2026-10-04T10:00:04.1000000Z ERROR expected 200 but got 500',
    '2026-10-04T10:00:05.0000000Z ##[endgroup]',
    '2026-10-04T10:00:06.0000000Z ##[error]Process completed with exit code 1.',
  ].join('\n');

  it('names the failed step, the exit code, the first test and the first error', () => {
    const card = cardOf(log);
    expect(card?.step).toMatchObject({ title: 'Run npm test', line: 4 });
    expect(card?.step?.durationMs).toBeGreaterThan(0);
    expect(card?.exit).toEqual({ code: 1, line: 8 });
    expect(card?.tests[0]).toMatchObject({ name: 'refunds partially', line: 5 });
    expect(card?.error?.line).toBe(6);
    expect(card?.error?.lines[0].text).toBe('ERROR expected 200 but got 500');
    expect(failureLines(card!)).toEqual([4, 8, 5, 6]);
  });

  it('a zero exit and a green step are not a failure', () => {
    const green = log
      .replace('exit code 1', 'exit code 0')
      .replace('FAIL test/payments.test.ts > refunds partially', 'ok')
      .replace('ERROR expected 200 but got 500', 'all passed');
    expect(cardOf(green)).toBeNull();
  });

  it('an application log with an error and no CI failure has no card', () => {
    expect(cardOf('2026-10-04T10:00:00Z INFO started\n2026-10-04T10:00:01Z ERROR pool exhausted')).toBeNull();
  });

  it('a pasted pytest log, with no steps, still names the test', () => {
    const pytest = [
      '=================================== FAILURES ===================================',
      '_________________________________ test_refund __________________________________',
      'E       AssertionError: assert 0 == 100',
      'tests/test_pay.py:21: AssertionError',
      '=========================== short test summary info ============================',
      'FAILED tests/test_pay.py::test_refund - AssertionError: assert 0 == 100',
      '========================= 1 failed, 4 passed in 0.42s =========================',
    ].join('\n');
    const card = cardOf(pytest);
    expect(card?.step).toBeNull();
    expect(card?.exit).toBeNull();
    expect(card?.tests[0]).toMatchObject({ name: 'test_refund', where: 'tests/test_pay.py' });
    expect(card?.error?.lines.some((line) => line.text.startsWith('FAILED ')) ?? false).toBe(false);
  });

  it('uses the innermost failed step that contains the first error', () => {
    const nested = [
      'section_start:1700000000:step_script\r',
      'Executing the job',
      'section_start:1700000010:npm_test\r',
      'Run the tests',
      'npm ERR! Test failed. password=hunter2',
      'section_end:1700000020:npm_test',
      'section_end:1700000021:step_script',
      'ERROR: Job failed: exit code 1',
    ].join('\n');
    const card = cardOf(nested);
    expect(card?.step?.title).toBe('Run the tests');
    expect(card?.exit).toEqual({ code: 1, line: 8 });
    expect(card?.error?.lines[0].text).toContain('password=hunter2');
  });

  it('does not repeat a test runner’s own FAIL banner as the first error', () => {
    const go = [
      '2026-10-04T10:00:00.1000000Z ##[group]Run go test ./...',
      '2026-10-04T10:00:01.2000000Z     charge_test.go:31: expected an error for a zero amount, got nil',
      '2026-10-04T10:00:01.3000000Z --- FAIL: TestCharge (0.02s)',
      '2026-10-04T10:00:01.4000000Z     --- FAIL: TestCharge/zero (0.00s)',
      '2026-10-04T10:00:01.6000000Z ##[endgroup]',
      '2026-10-04T10:00:04.0000000Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    const card = cardOf(go);
    expect(card?.tests[0]?.name).toBe('TestCharge/zero');
    expect(card?.error).toBeNull();
  });

  it('takes the last non-zero exit, which is the job result', () => {
    const text = ['##[error]script.sh exited with code 2', 'cleanup', 'ERROR: Job failed: exit code 1'].join('\n');
    expect(cardOf(text)?.exit).toEqual({ code: 1, line: 3 });
  });
});

describe('Markdown for a pull request', () => {
  const card: FailureCard = {
    step: { title: 'Run npm test', durationMs: 192_000, line: 4 },
    exit: { code: 1, line: 12 },
    tests: [{ name: 'test_refund', reason: 'AssertionError: assert 0 == 100', where: 'tests/test_pay.py', line: 8 }],
    error: { line: 6, lines: [{ text: 'login failed password=hunter2', secretBlock: false }] },
  };

  it('links to the lines and quotes the error', () => {
    const text = failureMarkdown(card, labels);
    expect(text).toContain('### Why it failed');
    expect(text).toContain('**Step:** Run npm test · 3m 12s ([L4](https://ci.example/job/1#L4))');
    expect(text).toContain('**Exit code:** 1 ([L12](https://ci.example/job/1#L12))');
    expect(text).toContain('`test_refund` — AssertionError: assert 0 == 100 (`tests/test_pay.py`)');
    expect(text).toContain('login failed password=hunter2');
  });

  it('masks secrets, and a private-key line becomes nothing', () => {
    const text = failureMarkdown(card, { ...labels, mask: maskSecrets });
    expect(text).not.toContain('hunter2');
    expect(text).toContain('password=********');
    const key: FailureCard = {
      step: null,
      exit: { code: 1, line: 1 },
      tests: [],
      error: { line: 2, lines: [{ text: 'MHcCAQEEIFakeKey', secretBlock: true }] },
    };
    const masked = failureMarkdown(key, { ...labels, url: '', mask: (value) => value });
    expect(masked).toContain('****');
    expect(masked).not.toContain('MHcCAQEEIFakeKey');
    expect(masked).toContain('(L1)');
  });

  it('stops the test list and says how many remain', () => {
    const many: FailureCard = {
      ...card,
      tests: Array.from({ length: 9 }, (_, i) => ({ name: `test_${i}`, reason: '', where: null, line: i + 1 })),
      error: null,
    };
    const text = failureMarkdown(many, labels);
    expect(text).toContain('**Failed tests:** 9');
    expect(text).toContain('`test_7`');
    expect(text).not.toContain('`test_8`');
    expect(text).toContain('and 1 more');
  });

  it('a backtick in the error cannot close the fence', () => {
    const quoted: FailureCard = {
      step: null,
      exit: { code: 1, line: 1 },
      tests: [],
      error: { line: 2, lines: [{ text: 'got ``` instead', secretBlock: false }] },
    };
    const text = failureMarkdown(quoted, { ...labels, url: '' });
    expect(text).toContain('````');
    expect(text).toContain('got ``` instead');
  });
});
