import { describe, expect, it } from 'vitest';
import { findGroups } from '../src/lib/insights';
import { whyItFailed } from '../src/lib/failure';
import { parseLog } from '../src/lib/logs';
import { findFailedTests } from '../src/lib/tests';

const report = (...rows: string[]) => {
  const { failed, flaky } = findFailedTests(parseLog(rows.join('\n')));
  return { failed: failed.map((t) => t.name), flaky: flaky.map((t) => `${t.name} L${t.line}`) };
};
const SESSION = '============================= test session starts ==============================';

describe('flaky tests', () => {
  it('pytest: RERUN, then PASSED', () => {
    expect(
      report(SESSION, 'tests/test_pay.py::test_refund RERUN [ 50%]', 'tests/test_pay.py::test_refund PASSED [ 50%]'),
    ).toEqual({ failed: [], flaky: ['test_refund L2'] });
  });

  it('pytest-xdist', () => {
    expect(
      report(SESSION, '[gw0] [ 50%] RERUN tests/test_pay.py::test_refund', '[gw1] [ 50%] PASSED tests/test_pay.py::test_refund'),
    ).toEqual({ failed: [], flaky: ['test_refund L2'] });
  });

  it('pytest: parameters with spaces and brackets', () => {
    expect(report(SESSION, 'tests/a.py::test_b[x y-[1]] RERUN [ 50%]', 'tests/a.py::test_b[x y-[1]] PASSED [ 50%]')).toEqual({
      failed: [],
      flaky: ['test_b[x y-[1]] L2'],
    });
    expect(report('FAILED tests/a.py::test_b[x y] - assert [1] == [2]').failed).toEqual(['test_b[x y]']);
  });

  it('pytest: rerun and failed again is failed', () => {
    expect(
      report(SESSION, 'tests/test_pay.py::test_refund RERUN [ 50%]', 'tests/test_pay.py::test_refund FAILED [ 50%]'),
    ).toEqual({ failed: ['test_refund'], flaky: [] });
  });

  it('tox: failed on one Python and passed on the next is failed', () => {
    const run = (result: string) => [SESSION, `tests/test_pay.py::test_refund ${result} [100%]`];
    expect(report(...run('FAILED'), ...run('PASSED'))).toEqual({ failed: ['test_refund'], flaky: [] });
  });

  it('Go: the same package run again', () => {
    expect(
      report(
        '--- FAIL: TestCharge (0.02s)',
        '    --- FAIL: TestCharge/zero (0.00s)',
        'FAIL\tgithub.com/acme/shop/pay\t0.031s',
        '--- PASS: TestCharge (0.02s)',
        '    --- PASS: TestCharge/zero (0.00s)',
        'ok  \tgithub.com/acme/shop/pay\t0.030s',
      ),
    ).toEqual({ failed: [], flaky: ['TestCharge/zero L2'] });
  });

  it('Go: a test of the same name in another package proves nothing', () => {
    expect(
      report(
        '--- FAIL: TestNew (0.02s)',
        'FAIL\tgithub.com/acme/shop/pay\t0.031s',
        '--- PASS: TestNew (0.02s)',
        'ok  \tgithub.com/acme/shop/cart\t0.030s',
      ),
    ).toEqual({ failed: ['TestNew'], flaky: [] });
  });

  it('Gradle test-retry, but not another module', () => {
    const fail = ['com.acme.PayTest > refund() FAILED', '    java.lang.AssertionError at PayTest.java:42'];
    expect(report('> Task :pay:test', ...fail, 'com.acme.PayTest > refund() PASSED')).toEqual({
      failed: [],
      flaky: ['PayTest > refund() L2'],
    });
    expect(report('> Task :pay:test', ...fail, '> Task :cart:test', 'com.acme.PayTest > refund() PASSED').failed).toEqual([
      'PayTest > refund()',
    ]);
  });

  it('Maven: surefire lists them itself', () => {
    expect(
      report(
        '[ERROR] com.acme.PayTest.refund -- Time elapsed: 0.01 s <<< FAILURE!',
        'org.opentest4j.AssertionFailedError: expected: <1> but was: <2>',
        '[INFO] Results:',
        '[WARNING] Flakes: ',
        '[WARNING] com.acme.PayTest.refund',
        '[ERROR]   Run 1: PayTest.refund:42 expected: <1> but was: <2>',
        '[INFO]   Run 2: PASS',
        '[INFO] ',
        '[WARNING] Tests run: 12, Failures: 0, Errors: 0, Skipped: 0, Flakes: 1',
      ),
    ).toEqual({ failed: [], flaky: ['PayTest.refund L1'] });
  });

  it('is not why the job failed', () => {
    const lines = parseLog(
      [
        '##[group]Run pytest',
        SESSION,
        'tests/test_pay.py::test_refund FAILED [ 50%]',
        'tests/test_pay.py::test_refund PASSED [ 50%]',
        'tests/test_pay.py::test_charge FAILED [100%]',
        '##[endgroup]',
        '##[error]Process completed with exit code 1.',
      ].join('\n'),
    );
    const card = whyItFailed(lines, findGroups(lines), findFailedTests(lines));
    expect(card?.tests.map((t) => t.name)).toEqual(['test_charge']);
  });
});
