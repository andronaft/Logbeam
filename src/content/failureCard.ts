import { FailureCard, failureBrief } from '../lib/failure';
import { formatStepDuration } from '../lib/insights';
import { maskSecrets } from '../lib/secrets';
import { t, tn } from '../shared/i18n';
import { el } from './dom';

/**
 * The bar under the toolbar on a CI log that failed. Each fact jumps to its line. Copy is separate:
 * the caller masks secrets in what it copies, whether or not Mask is on.
 */
export function renderFailureCard(
  bar: HTMLElement,
  card: FailureCard,
  actions: { mask: boolean; jump: (line: number) => void; copy: () => void; close: () => void },
): void {
  const show = (text: string) => (actions.mask ? maskSecrets(text) : text);
  const fact = (text: string, line: number, titleKey: string, title: string) => {
    const button = el('button', { className: 'failure-fact', title: t(titleKey, title, { line }) }, text);
    button.addEventListener('click', () => actions.jump(line));
    return button;
  };

  const children: (HTMLElement | string)[] = [el('span', { className: 'failure-label' }, t('viewerWhyFailed', 'Why it failed'))];
  if (card.step) {
    const took = card.step.durationMs !== null ? ` · ${formatStepDuration(card.step.durationMs)}` : '';
    children.push(
      fact(
        `✖ ${show(card.step.title)}${took}`,
        card.step.line,
        'viewerFailureStepTitle',
        'Go to the step that failed (line {line})',
      ),
    );
  }
  if (card.exit) {
    children.push(
      fact(
        t('viewerFailureExit', 'exit {code}', { code: card.exit.code }),
        card.exit.line,
        'viewerFailureExitTitle',
        'Go to the exit code (line {line})',
      ),
    );
  }
  const test = card.tests[0];
  if (test) {
    const button = fact(
      `${show(test.name)}${test.reason ? ` — ${show(test.reason)}` : ''}`,
      test.line,
      'viewerFailureTestTitle',
      'Go to the first test that failed (line {line})',
    );
    if (card.tests.length > 1) {
      const more = card.tests.length - 1;
      button.append(
        ' ',
        el(
          'span',
          {
            className: 'failure-more',
            title: tn('viewerFailureMore', more, '{n} more failed test', '{n} more failed tests'),
          },
          `+${more}`,
        ),
      );
    }
    children.push(button);
  }
  const first = card.error?.lines[0];
  if (first) {
    const text = first.secretBlock ? '****' : failureBrief(show(first.text));
    if (text) {
      children.push(fact(text, card.error!.line, 'viewerFailureErrorTitle', 'Go to the first error (line {line})'));
    }
  }
  const copy = el(
    'button',
    {
      className: 'failure-copy',
      title: t('viewerFailureCopyTitle', 'Copy a Markdown summary for a pull request. Secrets are masked even when Mask is off'),
    },
    t('viewerFailureCopy', 'Copy for PR'),
  );
  copy.addEventListener('click', actions.copy);
  const close = el('button', { className: 'failure-close', title: t('viewerFailureClose', 'Hide this summary') }, '×');
  close.setAttribute('aria-label', close.title);
  close.addEventListener('click', actions.close);
  children.push(copy, close);

  bar.replaceChildren(...children);
  bar.hidden = false;
  bar.setAttribute('aria-label', t('viewerWhyFailed', 'Why it failed'));
}
