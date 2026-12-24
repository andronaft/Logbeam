/**
 * What a CI log failed with, in one place: the step, the exit code, the first test and the first
 * error. The same summary copies as Markdown for a pull request. Secrets are masked by the caller,
 * including when Mask is off, because the text is about to leave the browser.
 */
import { LogGroup, formatStepDuration } from './insights';
import { LogLine, splitSource } from './logs';
import { TestReport } from './tests';

export interface FailureTest {
  name: string;
  reason: string;
  where: string | null;
  line: number;
}

/** One line of the first error, kept short enough to paste. */
export interface FailureLine {
  text: string;
  secretBlock: boolean;
}

export interface FailureCard {
  /** The failed step that contains the first test or error, or the earliest failed step. */
  step: { title: string; durationMs: number | null; line: number } | null;
  /** The last non-zero exit the log reports. A later line is the job's own result. */
  exit: { code: number; line: number } | null;
  /** In the order they failed. */
  tests: FailureTest[];
  /** The first error that is not itself a failed test or the exit line. */
  error: { line: number; lines: FailureLine[] } | null;
}

/** How many failed tests the Markdown lists before "and N more". */
const MAX_LISTED = 8;
const MAX_ERROR_LINES = 3;
const MAX_LINE = 300;
const MAX_BRIEF = 120;

// a timestamp a CI writes in front of every line, so the exit and the message match without it
export const LEADING_TIME = /^(?:\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?\]?\s+)/;

// The exits findGroups already treats as a failed step. The variable part is bounded, so one long
// line cannot make the match take time that grows with its square.
const EXIT_PATTERNS = [
  /##\[error\]Process completed with exit code (-?\d+)/,
  /##\[error\]\S{1,200} exited with code '?(-?\d+)/,
  /ERROR: Job failed: (?:command terminated with )?exit code (-?\d+)/,
  /ERROR: script returned exit code (-?\d+)/,
  /Error: The command exited with status (-?\d+)/,
  /Exited with code exit status (-?\d+)/,
];

function plain(line: LogLine): string {
  const rest = line.source === null ? line.text : splitSource(line.text).rest;
  return rest.replace(LEADING_TIME, '');
}

function exitCode(text: string): number | null {
  if (!text.includes('exit') && !text.includes('Exit')) return null;
  for (const pattern of EXIT_PATTERNS) {
    const match = pattern.exec(text);
    if (!match) continue;
    const code = Number(match[1]);
    if (code !== 0) return code;
  }
  return null;
}

/** The error as the bar shows it: no timestamp, no ##[error], one short line. */
export function failureBrief(text: string): string {
  const clean = text
    .replace(/^(?:##\[error\]|::error::)\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > MAX_BRIEF ? `${clean.slice(0, MAX_BRIEF - 1)}…` : clean;
}

/** The failed step that holds `focus`, the innermost one, or the earliest failed step. */
function pickStep(groups: LogGroup[], focus: number | null): LogGroup | null {
  const failed = groups.filter((group) => group.failed);
  if (failed.length === 0) return null;
  if (focus !== null) {
    const containing = failed.filter((group) => focus >= group.start && focus <= group.end);
    if (containing.length > 0) return containing.reduce((best, group) => (group.depth >= best.depth ? group : best));
  }
  return failed.reduce((best, group) => (group.start < best.start ? group : best));
}

/**
 * The failure of a CI log, or null when nothing failed: no failed step, no non-zero exit and no
 * failed test. An application log that merely has errors is left to the Groups panel.
 */
export function whyItFailed(lines: LogLine[], groups: LogGroup[], report: TestReport): FailureCard | null {
  const tests: FailureTest[] = report.failed.map((test) => ({
    name: test.name,
    reason: test.reason,
    where: test.where,
    line: test.line,
  }));
  // a test that passed on a retry is not the cause either
  const testLines = new Set([...tests, ...report.flaky].map((test) => test.line));

  let exit: FailureCard['exit'] = null;
  for (const line of lines) {
    const code = exitCode(plain(line));
    if (code !== null) exit = { code, line: line.number };
  }

  let error: FailureCard['error'] = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.continuation || line.inherited || line.level !== 'ERROR') continue;
    if (testLines.has(line.number)) continue;
    const text = plain(line);
    if (exitCode(text) !== null) continue;
    // a runner's own banner ("--- FAIL: TestCharge", "FAILED tests/a.py::test_refund", "FAIL<tab>package") is the test list, not the cause
    if (/^(?:--- FAIL: |FAIL\t|● |FAILED \S+::)/.test(text)) continue;
    const context: FailureLine[] = [];
    for (let j = i; j < lines.length && context.length < MAX_ERROR_LINES; j++) {
      // the stack and the lines that only take this error's level stay with it
      if (j > i && !lines[j].continuation && !lines[j].inherited) break;
      const row = plain(lines[j]).trim();
      if (!row) continue;
      context.push({
        text: row.length > MAX_LINE ? `${row.slice(0, MAX_LINE - 1)}…` : row,
        secretBlock: lines[j].secretBlock,
      });
    }
    if (context.length === 0) continue;
    error = { line: line.number, lines: context };
    break;
  }

  const group = pickStep(groups, tests[0]?.line ?? error?.line ?? null);
  const step = group ? { title: group.title, durationMs: group.durationMs, line: group.start } : null;
  if (!step && !exit && tests.length === 0) return null;
  return { step, exit, tests, error };
}

/** The lines `f` visits, in the order the bar shows them, without visiting one line twice. */
export function failureLines(card: FailureCard): number[] {
  const lines = [card.step?.line, card.exit?.line, card.tests[0]?.line, card.error?.line].filter(
    (line): line is number => line !== undefined,
  );
  return [...new Set(lines)];
}

export interface FailureMarkdownOptions {
  /** The page's address without #L…, so the summary links to lines; empty for a pasted log. */
  url: string;
  mask: (text: string) => string;
  title: string;
  step: string;
  exitCode: string;
  tests: string;
  firstError: string;
  more: (n: number) => string;
}

function hidden(text: string, block: boolean, mask: (text: string) => string): string {
  // a line of a private key's body has nothing a pattern would recognise
  return block ? '****' : mask(text);
}

/** A fence longer than any run of backticks in the text, so the error can't close it. */
function fenceFor(text: string): string {
  const runs = [...text.matchAll(/`+/g)].map((match) => match[0].length + 1);
  return '`'.repeat(Math.max(3, ...runs));
}

/** Markdown to paste into a pull request. `mask` runs on every line of the log that is quoted. */
export function failureMarkdown(card: FailureCard, options: FailureMarkdownOptions): string {
  const where = (line: number) => (options.url ? `[L${line}](${options.url}#L${line})` : `L${line}`);
  const out = [`### ${options.title}`, ''];
  if (card.step) {
    const took = card.step.durationMs !== null ? ` · ${formatStepDuration(card.step.durationMs)}` : '';
    out.push(`- **${options.step}:** ${options.mask(card.step.title)}${took} (${where(card.step.line)})`);
  }
  if (card.exit) out.push(`- **${options.exitCode}:** ${card.exit.code} (${where(card.exit.line)})`);
  if (card.tests.length > 0) {
    out.push(`- **${options.tests}:** ${card.tests.length}`);
    for (const test of card.tests.slice(0, MAX_LISTED)) {
      const reason = test.reason ? ` — ${options.mask(test.reason)}` : '';
      const file = test.where ? ` (\`${test.where}\`)` : '';
      out.push(`  - \`${options.mask(test.name)}\`${reason}${file} (${where(test.line)})`);
    }
    if (card.tests.length > MAX_LISTED) out.push(`  - ${options.more(card.tests.length - MAX_LISTED)}`);
  }
  if (card.error) {
    out.push(`- **${options.firstError}:** ${where(card.error.line)}`);
    const body = card.error.lines.map((line) => hidden(line.text, line.secretBlock, options.mask)).join('\n');
    const fence = fenceFor(body);
    const indented = body
      .split('\n')
      .map((row) => `  ${row}`)
      .join('\n');
    out.push('', `  ${fence}`, indented, `  ${fence}`);
  }
  return out.join('\n');
}
