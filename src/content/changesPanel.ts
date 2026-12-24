import { ErrorGroup, ErrorSplit } from '../lib/insights';
import { maskSecrets } from '../lib/secrets';
import { t, tn } from '../shared/i18n';
import { el } from './dom';

/** How many of each kind the panel lists. */
const MAX_LISTED = 30;

/**
 * The "What changed" panel: the errors that are new after a line of the log (a deploy, a restart), the
 * ones that got more frequent and the ones that stopped. Clicking one calls `pick` to show only it.
 */
export function renderChanges(
  panel: HTMLElement,
  split: ErrorSplit,
  options: { since: string; mask: boolean; pick: (group: ErrorGroup) => void; close: () => void },
): void {
  const item = (group: ErrorGroup, className: string, count: string) => {
    const button = el(
      'button',
      { className: `group-item change-item ${className}`, title: t('viewerGroupItemTitle', 'Show only this error') },
      el('span', { className: 'n' }, count),
      el('span', { className: 'sample' }, options.mask ? maskSecrets(group.sample) : group.sample),
    );
    button.addEventListener('click', () => options.pick(group));
    return button;
  };
  const section = (title: string, items: HTMLElement[]) =>
    items.length > 0 ? [el('div', { className: 'change-head' }, title), ...items] : [];
  const close = el('button', { className: 'failure-close panel-close', title: t('viewerChangesClose', 'Close this list') }, '×');
  close.setAttribute('aria-label', close.title);
  close.addEventListener('click', options.close);

  const { added, louder, gone, same } = split;
  const rows = [
    ...section(
      tn('viewerChangesNew', added.length, '{n} new error', '{n} new errors'),
      added.slice(0, MAX_LISTED).map((group) => item(group, 'new', `×${group.count}`)),
    ),
    ...section(
      tn('viewerChangesLouder', louder.length, '{n} error more often', '{n} errors more often'),
      louder.slice(0, MAX_LISTED).map(({ group, before }) => item(group, 'louder', `${before} → ${group.count}`)),
    ),
    ...section(
      tn('viewerChangesGone', gone.length, '{n} error stopped', '{n} errors stopped'),
      gone.slice(0, MAX_LISTED).map((group) => item(group, 'gone', `×${group.count}`)),
    ),
  ];
  const steady = same - louder.length;
  panel.replaceChildren(
    el(
      'div',
      { className: 'groups-head' },
      el('span', {}, t('viewerChangesHead', 'What changed after {since}', { since: options.since })),
      ...(steady > 0
        ? [el('span', {}, `· ${tn('viewerChangesSame', steady, '{n} error as before', '{n} errors as before')}`)]
        : []),
      close,
    ),
    ...(rows.length > 0
      ? rows
      : [el('div', { className: 'facts' }, t('viewerChangesNone', 'No error started, stopped or got more frequent here.'))]),
  );
}
