import { Problem, ProblemFile } from '../lib/problems';
import { maskSecrets } from '../lib/secrets';
import { t, tn } from '../shared/i18n';
import { el } from './dom';

/** How many rows the panel lists; a build with more has one mistake that causes most of them. */
const MAX_PROBLEMS = 300;

/** The Files panel: what compilers and linters said, by source file. Clicking a row calls `pick`. */
export function renderProblems(panel: HTMLElement, files: ProblemFile[], mask: boolean, pick: (problem: Problem) => void): void {
  const show = (text: string) => (mask ? maskSecrets(text) : text);
  const total = files.reduce((sum, file) => sum + file.problems.length, 0);
  const children: HTMLElement[] = [
    el(
      'div',
      { className: 'groups-head' },
      el(
        'span',
        {},
        `${tn('viewerProblems', total, '{n} problem', '{n} problems')} · ${tn('viewerProblemFiles', files.length, '{n} file', '{n} files')}`,
      ),
    ),
  ];
  let left = MAX_PROBLEMS;
  for (const { file, problems } of files) {
    if (left <= 0) break;
    children.push(el('div', { className: 'problem-file' }, show(file), el('span', { className: 'meta' }, ` ${problems.length}`)));
    // the log can report them in any order, e.g. the linter after the compiler
    const sorted = [...problems].sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
    for (const problem of sorted.slice(0, left)) {
      const item = el(
        'button',
        {
          className: `group-item problem-item ${problem.severity}`,
          title: t('viewerProblemTitle', 'Go to this message in the log (line {line})', { line: problem.at }),
        },
        el('span', { className: 'n' }, `${problem.line}${problem.column === null ? '' : `:${problem.column}`}`),
        el('span', { className: 'sample' }, show(problem.message)),
      );
      item.addEventListener('click', () => pick(problem));
      children.push(item);
    }
    left -= problems.length;
  }
  if (total > MAX_PROBLEMS) {
    children.push(
      el('div', { className: 'facts' }, tn('viewerProblemsMore', total - MAX_PROBLEMS, 'and {n} more', 'and {n} more')),
    );
  }
  panel.replaceChildren(...children);
}
