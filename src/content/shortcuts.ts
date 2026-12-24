import { t } from '../shared/i18n';

/** The log viewer's keys, listed by the ? overlay. */
const SHORTCUTS: { keys: string[]; message: string; text: string }[] = [
  { keys: ['/'], message: 'keySearch', text: 'Search' },
  { keys: ['Enter'], message: 'keyPin', text: 'Pin the search as a highlight (in the search box)' },
  { keys: ['j', 'k'], message: 'keyNextPrevLine', text: 'Next / previous line' },
  { keys: ['g', 'G'], message: 'keyFirstLastLine', text: 'First / last line' },
  { keys: ['Shift+click'], message: 'keySelectRange', text: 'Select the lines from the selected one to the clicked one' },
  { keys: ['J', 'K'], message: 'keyExtendSelection', text: 'Add the next line to the selection / take it back' },
  { keys: ['y'], message: 'keyCopyViewLink', text: 'Copy a link to this view, with its filters and selected lines' },
  { keys: ['n', 'N'], message: 'keyNextPrevMatch', text: 'Next / previous search match' },
  { keys: ['e'], message: 'keyNextError', text: 'Next error' },
  { keys: ['f'], message: 'keyFailure', text: 'Go to why it failed: the step, the exit code, the first test, the first error' },
  { keys: ['w'], message: 'keyNextWarning', text: 'Next warning' },
  { keys: ['c'], message: 'keyAround', text: 'Show the selected line among all the lines; a chip puts the filters back' },
  { keys: ['t'], message: 'keyGoto', text: 'Go to a time, e.g. 10:05:30 from an alert' },
  { keys: ['d'], message: 'keyChanges', text: 'What changed after the selected line: errors that are new, more often or gone' },
  { keys: ['z'], message: 'keyZero', text: 'Count the time of every entry from the selected line' },
  { keys: ['x', 'X'], message: 'keyMute', text: 'Hide lines like the selected one / show the last hidden kind again' },
  { keys: ['s'], message: 'keyNextSecret', text: 'Next leaked secret' },
  { keys: ['m'], message: 'keyBookmark', text: 'Bookmark the selected line' },
  { keys: ['b'], message: 'keyNextBookmark', text: 'Next bookmark' },
  { keys: ['Esc'], message: 'keyEscape', text: 'Clear the search, or close the line details' },
  { keys: ['?'], message: 'keyHelp', text: 'Show or hide these keys' },
];

/** Clicks, listed under the keys. */
const MOUSE: { keys: string[]; message: string; text: string }[] = [
  { keys: ['click'], message: 'mouseLine', text: 'Click a line to read it' },
  { keys: ['#'], message: 'mouseLineNumber', text: 'Click a line number to copy a link to it' },
  { keys: ['id'], message: 'mouseTrace', text: 'Click a trace or request id to follow that request' },
  { keys: ['drag'], message: 'mouseTimeline', text: 'Drag across the timeline to keep a time range' },
];

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]) {
  const element = document.createElement(tag);
  element.className = className;
  element.append(...children);
  return element;
}

/**
 * The overlay that lists the keys. Built from DOM nodes, not innerHTML, so it works on pages
 * with Trusted Types. A click outside the box closes it.
 */
export function shortcutsHelp(): HTMLElement {
  const rows = (items: { keys: string[]; message: string; text: string }[]) =>
    items.map(({ keys, message, text }) =>
      node('div', 'help-row', node('span', 'help-keys', ...keys.map((key) => node('kbd', '', key))), t(message, text)),
    );
  const box = node(
    'div',
    'help-box',
    node('h2', '', t('keysTitle', 'Keyboard shortcuts')),
    ...rows(SHORTCUTS),
    node('h2', 'help-sub', t('mouseTitle', 'Mouse')),
    ...rows(MOUSE),
  );
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', t('keysTitle', 'Keyboard shortcuts'));
  const overlay = node('div', 'help', box);
  overlay.hidden = true;
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) overlay.hidden = true;
  });
  return overlay;
}
