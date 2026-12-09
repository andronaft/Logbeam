import {
  JsonChange,
  canonicalJson,
  changedSpans,
  diffJson,
  diffLines,
  normalizeLogLine,
  normalizeWhitespace,
  parseJsonDocument,
  previewJson,
} from '../lib/diff';
import { displayName, readLogFile } from '../lib/files';
import { ErrorGroup, diffErrors } from '../lib/insights';
import { CustomLevel, looksLikeLog, parseLog, splitLines } from '../lib/logs';
import { maskSecrets, setCustomSecretPatterns } from '../lib/secrets';
import { localizePage, t, tn } from '../shared/i18n';
import { loadSettings } from '../shared/settings';
import { applyTheme } from '../shared/theme';
import { COMPARE_UPDATED, CompareInputs, loadCompareInputs, saveCompareInputs } from '../shared/compare';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const left = $<HTMLTextAreaElement>('left');
const right = $<HTMLTextAreaElement>('right');
const mode = $<HTMLSelectElement>('mode');
const ignoreVolatile = $<HTMLInputElement>('ignore-volatile');
const ignoreSpace = $<HTMLInputElement>('ignore-space');
const mask = $<HTMLInputElement>('mask');
const summary = $('summary');
const errorsEl = $('errors');
const changesEl = $('changes');
const result = $('result');

/** Unchanged lines kept around each change; longer unchanged runs are folded. */
const CONTEXT = 3;
/** Rows drawn before "Show all" so a diff of two huge, very different logs stays responsive. */
const ROW_LIMIT = 5000;

let names: Pick<CompareInputs, 'leftName' | 'rightName'> = {};
/** The user's own level words, so ALERT counts as an error here too. */
let customLevels: CustomLevel[] = [];
let showAll = false;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
}

// ---- comparing -------------------------------------------------------------------------

function compare(): void {
  const before = left.value;
  const after = right.value;
  for (const section of [summary, errorsEl, changesEl, result]) section.replaceChildren();
  errorsEl.hidden = true;
  if (!before.trim() || !after.trim()) {
    summary.hidden = changesEl.hidden = result.hidden = true;
    return;
  }

  // two runs of a job differ in every timestamp; lining those up is the comparison someone came for
  if (!ignoreChosen) {
    const bothJson = parseJsonDocument(before) !== null && parseJsonDocument(after) !== null;
    ignoreVolatile.checked = (looksLikeLog(before) || looksLikeLog(after)) && !bothJson;
  }

  const wantJson = mode.value !== 'text';
  const beforeJson = wantJson ? parseJsonDocument(before) : null;
  const afterJson = wantJson ? parseJsonDocument(after) : null;
  const asJson = beforeJson !== null && afterJson !== null;
  if (mode.value === 'json' && !asJson) {
    summary.hidden = false;
    changesEl.hidden = result.hidden = true;
    summary.append(
      beforeJson === null
        ? t('compareBeforeNotJson', 'Before isn’t valid JSON. Choose “Text / log” to compare it line by line.')
        : t('compareAfterNotJson', 'After isn’t valid JSON. Choose “Text / log” to compare it line by line.'),
    );
    return;
  }

  // JSON is compared by structure, and shown as a text diff of both sides with sorted keys
  const leftLines = asJson ? canonicalJson(beforeJson).split('\n') : splitLines(before);
  const rightLines = asJson ? canonicalJson(afterJson).split('\n') : splitLines(after);
  const key = (line: string) => {
    let k = line;
    if (ignoreVolatile.checked && !asJson) k = normalizeLogLine(k);
    if (ignoreSpace.checked) k = normalizeWhitespace(k);
    return k;
  };
  const diff = diffLines(leftLines.map(key), rightLines.map(key));

  summary.hidden = false;
  summary.append(
    asJson ? t('compareAsJson', 'Compared as JSON (key order ignored):') : t('compareLineByLine', 'Compared line by line:'),
    ' ',
    el('b', { className: 'add' }, `+${diff.added}`),
    ' ',
    el('b', { className: 'del' }, `−${diff.removed}`),
    ` ${t('compareLines', 'lines')}`,
  );
  if (names.leftName || names.rightName) {
    summary.append(
      el(
        'span',
        { className: 'note' },
        `${names.leftName ?? t('compareBefore', 'Before')} → ${names.rightName ?? t('compareAfter', 'After')}`,
      ),
    );
  }
  if (diff.added + diff.removed === 0) {
    summary.append(el('span', { className: 'note' }, t('compareNoDifferences', 'No differences.')));
  }
  if (diff.approximate) {
    summary.append(
      el(
        'span',
        { className: 'note' },
        t('compareApproximate', 'The texts differ a lot, so the changed part is shown as replaced.'),
      ),
    );
  }

  if (asJson) renderJsonChanges(diffJson(beforeJson, afterJson));
  else changesEl.hidden = true;
  renderLines(diff.ops, leftLines, rightLines, key);
  if (!asJson) renderErrors(before, after);
}

/** The errors that are new in After, e.g. in a failing CI run next to the last green one. */
function renderErrors(before: string, after: string): void {
  const options = { customLevels };
  const { added, gone, same } = diffErrors(parseLog(before, options), parseLog(after, options));
  if (added.length + gone.length + same === 0) return;
  errorsEl.hidden = false;
  const show = (text: string) => (mask.checked ? maskSecrets(text) : text);
  const item = (group: ErrorGroup, side: 'left' | 'right') => {
    const button = el(
      'button',
      { className: 'error', title: t('compareShowLine', 'Show line {n} in the diff', { n: group.lines[0] }) },
      el('span', { className: 'n' }, `×${group.count}`),
      el('span', { className: 'sample' }, show(group.sample)),
    );
    button.addEventListener('click', () => scrollToLine(side, group.lines[0]));
    return button;
  };
  const kinds = (n: number) => tn('compareErrorKinds', n, '{n} kind of error', '{n} kinds of error');
  errorsEl.append(
    el(
      'div',
      { className: 'errors-head' },
      added.length
        ? el('b', { className: 'new' }, t('compareNewErrors', 'New errors in After: {kinds}', { kinds: kinds(added.length) }))
        : el('b', { className: 'none' }, t('compareNoNewErrors', 'No new errors in After')),
      same ? ` · ${t('compareAlsoBefore', '{kinds} also in Before', { kinds: kinds(same) })}` : '',
    ),
    el(
      'p',
      { className: 'errors-note' },
      t('compareNewErrorsNote', 'The same error in both runs counts as one: times, IDs and durations are left out.'),
    ),
    ...added.map((group) => item(group, 'right')),
  );
  if (gone.length) {
    const details = el(
      'details',
      { className: 'gone' },
      el('summary', {}, t('compareGone', 'Gone since Before: {kinds}', { kinds: kinds(gone.length) })),
      ...gone.map((group) => item(group, 'left')),
    );
    errorsEl.append(details);
  }
}

/** Scrolls the diff to a line of either side, showing all lines first if it was folded away. */
function scrollToLine(side: 'left' | 'right', number: number): void {
  const find = () => result.querySelector<HTMLElement>(`.line[data-${side}="${number}"]`);
  let row = find();
  if (!row) {
    // past the first rows drawn: draw them all
    showAll = true;
    compare();
    row = find();
  }
  if (!row) {
    // in a folded run of unchanged lines (an error that is in both logs at the same place)
    for (const fold of result.querySelectorAll<HTMLButtonElement>('.fold')) fold.click();
    row = find();
  }
  if (!row) return;
  row.scrollIntoView({ block: 'center' });
  row.classList.remove('flash');
  void row.offsetWidth; // restart the animation
  row.classList.add('flash');
}

function renderJsonChanges(changes: JsonChange[]): void {
  changesEl.hidden = changes.length === 0;
  if (changes.length === 0) return;
  const show = (value: unknown) => (mask.checked ? maskSecrets(previewJson(value)) : previewJson(value));
  const rows = changes.map((change) =>
    el(
      'tr',
      {},
      el('td', { className: `kind ${change.kind}` }, t(`compareKind_${change.kind}`, change.kind)),
      el('td', { className: 'path' }, change.path),
      el('td', { className: 'before' }, change.kind === 'added' ? '' : show(change.before)),
      el('td', { className: 'after' }, change.kind === 'removed' ? '' : show(change.after)),
    ),
  );
  changesEl.append(el('table', {}, el('tbody', {}, ...rows)));
}

type Op = ReturnType<typeof diffLines>['ops'][number];

function renderLines(ops: Op[], leftLines: string[], rightLines: string[], key: (text: string) => string): void {
  result.hidden = false;
  const show = (text: string) => (mask.checked ? maskSecrets(text) : text);
  const fragment = document.createDocumentFragment();
  let drawn = 0;

  const row = (op: Op, highlight?: [number, number][]) => {
    const text = show(op.kind === 'add' ? rightLines[op.right!] : leftLines[op.left!]);
    const content = el('span', { className: 'text' });
    // masking changes the text's length, so the marks would land in the wrong place
    if (highlight && !mask.checked) {
      let at = 0;
      for (const [start, end] of highlight) {
        content.append(text.slice(at, start), el('mark', {}, text.slice(start, end)));
        at = end;
      }
      content.append(text.slice(at));
    } else {
      content.append(text);
    }
    drawn++;
    const line = el(
      'div',
      { className: `line ${op.kind}` },
      el('span', { className: 'ln' }, op.left === undefined ? '' : String(op.left + 1)),
      el('span', { className: 'ln' }, op.right === undefined ? '' : String(op.right + 1)),
      el('span', { className: 'sign' }, op.kind === 'add' ? '+' : op.kind === 'del' ? '−' : ' '),
      content,
    );
    // line numbers, 1-based, for jumping to an error
    if (op.left !== undefined) line.dataset.left = String(op.left + 1);
    if (op.right !== undefined) line.dataset.right = String(op.right + 1);
    return line;
  };

  // which unchanged lines are close enough to a change to be shown
  const near = new Uint8Array(ops.length);
  ops.forEach((op, i) => {
    if (op.kind === 'same') return;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(ops.length - 1, i + CONTEXT); j++) near[j] = 1;
  });

  let i = 0;
  while (i < ops.length && (showAll || drawn < ROW_LIMIT)) {
    const op = ops[i];
    if (op.kind === 'same' && !near[i]) {
      let end = i;
      while (end < ops.length && ops[end].kind === 'same' && !near[end]) end++;
      const folded = ops.slice(i, end);
      const fold = el(
        'button',
        { className: 'fold' },
        tn('compareUnchanged', folded.length, '⋯ {n} unchanged line', '⋯ {n} unchanged lines'),
      );
      fold.addEventListener('click', () => fold.replaceWith(...folded.map((same) => row(same))));
      fragment.append(fold);
      i = end;
      continue;
    }
    if (op.kind === 'del') {
      // pair a run of removed lines with the added lines after it, to mark what changed inside them
      let delEnd = i;
      while (delEnd < ops.length && ops[delEnd].kind === 'del') delEnd++;
      let addEnd = delEnd;
      while (addEnd < ops.length && ops[addEnd].kind === 'add') addEnd++;
      const pairs = Math.min(delEnd - i, addEnd - delEnd);
      const ranges = Array.from({ length: pairs }, (_, p) =>
        changedSpans(leftLines[ops[i + p].left!], rightLines[ops[delEnd + p].right!], key),
      );
      for (let j = i; j < delEnd; j++) fragment.append(row(ops[j], ranges[j - i]?.before));
      for (let j = delEnd; j < addEnd; j++) fragment.append(row(ops[j], ranges[j - delEnd]?.after));
      i = addEnd;
      continue;
    }
    fragment.append(row(op));
    i++;
  }
  if (i < ops.length) {
    const more = el(
      'button',
      { className: 'fold' },
      t('compareShowAll', 'Show all {n} lines', { n: ops.length.toLocaleString() }),
    );
    more.addEventListener('click', () => {
      showAll = true;
      compare();
    });
    fragment.append(more);
  }
  if (ops.length === 0) fragment.append(el('div', { className: 'empty' }, t('compareBothEmpty', 'Both sides are empty.')));
  result.replaceChildren(fragment);
}

// ---- inputs ------------------------------------------------------------------------------

/** Set once the box is clicked, so a later edit doesn’t turn the log default back on. */
let ignoreChosen = false;

let timer: ReturnType<typeof setTimeout> | undefined;
function scheduleCompare(): void {
  clearTimeout(timer);
  timer = setTimeout(() => {
    showAll = false;
    compare();
    void saveCompareInputs({ left: left.value, right: right.value, ...names });
  }, 250);
}

async function loadInputs(): Promise<void> {
  const inputs = await loadCompareInputs();
  left.value = inputs.left;
  right.value = inputs.right;
  names = { leftName: inputs.leftName, rightName: inputs.rightName };
  compare();
}

function readFile(file: File, target: HTMLTextAreaElement, side: 'leftName' | 'rightName'): void {
  // .gz too, like the viewer
  void readLogFile(file).then((text) => {
    target.value = text;
    names[side] = displayName(file.name);
    scheduleCompare();
  });
}

for (const [area, side, picker] of [
  [left, 'leftName', 'left-file'],
  [right, 'rightName', 'right-file'],
] as const) {
  area.addEventListener('input', () => {
    names[side] = undefined;
    scheduleCompare();
  });
  area.addEventListener('dragover', (event) => {
    event.preventDefault();
    area.classList.add('dragging');
  });
  area.addEventListener('dragleave', () => area.classList.remove('dragging'));
  area.addEventListener('drop', (event) => {
    area.classList.remove('dragging');
    const file = event.dataTransfer?.files[0];
    if (!file) return;
    event.preventDefault();
    readFile(file, area, side);
  });
  const input = $<HTMLInputElement>(picker);
  input.addEventListener('change', () => {
    if (input.files?.[0]) readFile(input.files[0], area, side);
    input.value = '';
  });
}

ignoreVolatile.addEventListener('change', () => {
  ignoreChosen = true;
});
for (const control of [mode, ignoreVolatile, ignoreSpace, mask]) control.addEventListener('change', scheduleCompare);

$('swap').addEventListener('click', () => {
  [left.value, right.value] = [right.value, left.value];
  names = { leftName: names.rightName, rightName: names.leftName };
  scheduleCompare();
});
$('clear').addEventListener('click', () => {
  left.value = right.value = '';
  names = {};
  scheduleCompare();
  left.focus();
});

// the context menu or a log viewer added a text: show it and come to the front
chrome.runtime.onMessage.addListener((message: { type?: string }, _sender, sendResponse) => {
  if (message?.type !== COMPARE_UPDATED) return;
  void loadInputs();
  void chrome.tabs.getCurrent().then((tab) => {
    if (tab?.id !== undefined) void chrome.tabs.update(tab.id, { active: true });
    if (tab?.windowId !== undefined) void chrome.windows.update(tab.windowId, { focused: true });
  });
  sendResponse(true);
});

localizePage();
void loadSettings().then((settings) => {
  setCustomSecretPatterns(settings.customSecrets);
  customLevels = settings.customLevels;
  applyTheme(settings.theme);
  return loadInputs();
});
