/**
 * Flaky tests: failed, then passed when the same run tried them again. Such a test is not why the
 * job failed, so it must not stand first in the list of failures.
 *
 * "The same run" is the hard part. tox runs one suite under two Pythons, and two Go packages can
 * both have a TestNew: there a pass says nothing about the failure. So a pass only counts in the
 * same pytest session, Go package or Gradle task, and a test that stays failed anywhere is failed.
 */

export interface FlakyTest {
  /** As findFailedTests keys its tests: `pytest:tests/test_a.py::test_b`, `go:TestCharge`. */
  key: string;
  /** Index of the line where it first failed. */
  at: number;
}

// pytest -v ("tests/a.py::test_b RERUN"), and pytest-xdist ("[gw0] [ 50%] RERUN tests/a.py::test_b")
const PYTEST = /^([^\s:]+\.py::[^\s[]+(?:\[.*?\])?) (PASSED|FAILED|ERROR|RERUN)\b/;
const XDIST = /^\[gw\d+\] (?:\[ *\d+%\] )?(PASSED|FAILED|ERROR|RERUN) ([^\s:]+\.py::[^\s[]+(?:\[.*?\])?)(?:\s|$)/;
const PYTEST_SUMMARY = /^(?:FAILED|ERROR) ([^\s:]+\.py::[^\s[]+(?:\[.*?\])?)(?: - |$)/;
const GO = /^--- (PASS|FAIL): (\S+) \([\d.]+m?s\)$/;
// "ok  \tgithub.com/acme/pay\t0.03s": what came before it ran in this package
const GO_PACKAGE = /^(?:ok|FAIL)\s+([\w.~-]+(?:\/[\w.~-]+)*)\s+(?:[\d.]+s|\(cached\)|\[)/;
const GRADLE = /^((?:[a-z_][\w$]*\.)*[A-Z][\w$]*(?: > [^>]+?)*) > (.+) (PASSED|FAILED)$/;
// surefire's own list of them, with rerunFailingTestsCount
const MAVEN_FLAKES = /^\[(?:WARNING|WARN)\] Flakes:\s*$/;
const MAVEN_FLAKE = /^\[(?:WARNING|WARN|ERROR)\]\s+((?:[\w$]+\.)+[\w$]+)(?:\([^)]*\))?$/;
const MAVEN_RUN = /^\[(?:ERROR|INFO|WARNING|WARN)\]\s+Run \d+: /;

// another run of the same tests starts: a pass after this says nothing about a failure before it
const NEW_RUN = /^={3,} test session starts ={3,}$|^> Task :|^##\[error\]Process completed with exit code /;

const WORDS = /\.py::|--- (?:PASS|FAIL): |^(?:ok|FAIL)\s| (?:PASSED|FAILED)$|Flakes:|test session starts|^> Task |exit code/;

export function findFlaky(length: number, textAt: (i: number) => string): FlakyTest[] {
  /** Failed in this run and not passed yet, by scope and key. */
  let open = new Map<string, FlakyTest>();
  const flaky = new Map<string, FlakyTest>();
  const stayedFailed = new Set<string>();
  let goBlock: { passed: boolean; key: string; at: number }[] = [];
  let inMavenFlakes = false;

  const outcome = (passed: boolean, key: string, at: number, scope = '') => {
    const id = `${scope}\n${key}`;
    if (!passed) {
      // keeps the first failure when it fails again, also after a pass (go test -count=3)
      open.set(id, open.get(id) ?? flaky.get(id) ?? { key, at });
      flaky.delete(id);
      return;
    }
    const failed = open.get(id);
    if (!failed) return;
    open.delete(id);
    flaky.set(id, failed);
  };
  const endRun = () => {
    for (const test of open.values()) stayedFailed.add(test.key);
    open = new Map();
    goBlock = [];
  };

  for (let i = 0; i < length; i++) {
    const text = textAt(i).trim();
    if (inMavenFlakes) {
      const flake = MAVEN_FLAKE.exec(text);
      if (flake) {
        const key = `maven:${flake[1].split('.').slice(-2).join('.')}`;
        flaky.set(`\n${key}`, { key, at: i });
        continue;
      }
      if (MAVEN_RUN.test(text)) continue;
      // an empty "[INFO]" line or the totals end the list
      inMavenFlakes = false;
    }
    if (!WORDS.test(text)) continue;
    if (NEW_RUN.test(text)) {
      endRun();
      continue;
    }
    if (MAVEN_FLAKES.test(text)) {
      inMavenFlakes = true;
      continue;
    }
    if (text.includes('.py::')) {
      const verbose = PYTEST.exec(text);
      const xdist = verbose ? null : XDIST.exec(text);
      const summary = verbose || xdist ? null : PYTEST_SUMMARY.exec(text);
      if (verbose) outcome(verbose[2] === 'PASSED', `pytest:${verbose[1]}`, i);
      else if (xdist) outcome(xdist[1] === 'PASSED', `pytest:${xdist[2]}`, i);
      else if (summary) outcome(false, `pytest:${summary[1]}`, i);
      continue;
    }
    const go = GO.exec(text);
    if (go) {
      goBlock.push({ passed: go[1] === 'PASS', key: `go:${go[2]}`, at: i });
      continue;
    }
    const goPackage = GO_PACKAGE.exec(text);
    if (goPackage) {
      for (const test of goBlock) outcome(test.passed, test.key, test.at, goPackage[1]);
      goBlock = [];
      continue;
    }
    const gradle = text.includes(' > ') ? GRADLE.exec(text) : null;
    if (gradle) {
      const [cls, ...nested] = gradle[1].split(' > ');
      const name = [cls.slice(cls.lastIndexOf('.') + 1), ...nested, gradle[2]].join(' > ');
      outcome(gradle[3] === 'PASSED', `gradle:${name}`, i);
    }
  }
  // the log ends inside a Go package: without its name, these can't be matched with another run
  for (const test of goBlock) if (!test.passed) stayedFailed.add(test.key);
  endRun();

  const found = new Map<string, FlakyTest>();
  for (const test of flaky.values()) {
    if (!stayedFailed.has(test.key) && !found.has(test.key)) found.set(test.key, test);
  }
  return [...found.values()];
}
