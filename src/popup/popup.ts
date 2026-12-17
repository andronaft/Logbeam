import { looksLikeLog } from '../lib/logs';
import { TRANSFORMS } from '../lib/transforms';
import { isAutoOpen, setAutoOpen } from '../shared/autoOpen';
import {
  DarkResult,
  isDarkForTab,
  clearPending,
  markPending,
  originPattern,
  releaseSiteIfUnused,
  rememberedSites,
  setDarkMode,
} from '../shared/darkMode';
import { openShortcutSettings } from '../shared/browser';
import { localizePage, t, toolKey } from '../shared/i18n';
import { openCompare } from '../shared/compare';
import { setCustomSecretPatterns } from '../lib/secrets';
import { loadSettings } from '../shared/settings';
import { applyTheme } from '../shared/theme';
import { MAX_PASTED_BYTES, openFileViewer, openTextInViewer } from '../shared/viewerTabs';
import { openLogViewer, whyNotAllowed } from '../shared/inject';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// chrome.storage.session lives in memory only: pasted tokens never reach the disk and are gone
// when the browser closes
const INPUT_KEY = 'popupInput';

async function currentTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function setupSite(): Promise<void> {
  const tab = await currentTab();
  const darkToggle = $<HTMLInputElement>('dark-toggle');
  const remember = $<HTMLInputElement>('dark-remember');
  const hint = $('dark-hint');
  const note = $('site-note');
  const openViewer = $<HTMLButtonElement>('open-viewer');
  const autoOpen = $<HTMLInputElement>('auto-open');

  const pattern = originPattern(tab?.url);
  if (!tab?.id || !pattern) {
    darkToggle.disabled = true;
    remember.disabled = true;
    autoOpen.disabled = true;
    note.hidden = false;
    note.textContent = t('popupHttpOnly', 'Dark mode works on http(s) pages. The log viewer also works on plain-text files.');
  } else {
    $('site-name').textContent = new URL(tab.url!).hostname;
  }
  if (!tab?.id) {
    openViewer.disabled = true;
    return;
  }

  const showNote = (text: string) => {
    note.hidden = false;
    note.textContent = text;
  };
  const explainDark = async (result: DarkResult) => {
    if (result.state === 'native-dark') {
      showNote(t('popupAlreadyDark', 'This page already has a dark theme, so Logbeam leaves it as it is.'));
    } else if (result.state === null) {
      showNote(await whyNotAllowed(tab.url));
    }
  };

  const refresh = async () => {
    darkToggle.checked = await isDarkForTab(tab);
    remember.checked = pattern !== null && (await rememberedSites()).includes(pattern);
    autoOpen.checked = await isAutoOpen(tab.url);
    hint.textContent = remember.checked
      ? t('popupRememberedForSite', 'Remembered for this site')
      : t('popupAppliesToTab', 'Applies to this tab');
  };
  await refresh();

  darkToggle.addEventListener('change', async () => {
    await explainDark(await setDarkMode(tab, darkToggle.checked));
    await refresh();
  });

  /**
   * Both per-site features share one host permission. It is requested straight from the click
   * (a user gesture, so before any await) and resolves at once if already granted; it is
   * removed only when neither feature needs it any more.
   */
  const requestSite = async (feature: 'dark' | 'auto-open') => {
    const request = chrome.permissions.request({ origins: [pattern!] });
    const marked = markPending(tab, feature);
    const granted = await request;
    if (!granted) {
      await marked;
      await clearPending();
    }
    return granted;
  };

  remember.addEventListener('change', async () => {
    if (!pattern) return;
    if (remember.checked) {
      if (await requestSite('dark')) await explainDark(await setDarkMode(tab, true, true));
    } else {
      await setDarkMode(tab, false); // forgets the site and releases its permission if unused
    }
    await refresh();
  });

  autoOpen.addEventListener('change', async () => {
    if (!pattern) return;
    if (autoOpen.checked) {
      if (await requestSite('auto-open')) await setAutoOpen(tab.url, true);
    } else {
      await setAutoOpen(tab.url, false);
      await releaseSiteIfUnused(pattern);
    }
    await refresh();
  });

  openViewer.addEventListener('click', async () => {
    const result = await openLogViewer(tab.id!);
    if (result.ok) window.close();
    else showNote(result.reason); // stay open so the reason can be read
  });
  await arrangeForTab(tab);
}

/**
 * A log page leads with opening it. Any other page leads with the text tools, which is what
 * someone on an ordinary page opened the popup for.
 */
async function arrangeForTab(tab: chrome.tabs.Tab): Promise<void> {
  if (!tab.id || !tab.url || !/^https?:/.test(tab.url)) return;
  let sample: string;
  try {
    const [injected] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => (document.body?.innerText ?? '').slice(0, 50_000),
    });
    sample = typeof injected?.result === 'string' ? injected.result : '';
  } catch {
    return;
  }
  const site = document.querySelector('section.site');
  const tools = document.querySelector('section.tools');
  if (!site || !tools) return;
  if (!looksLikeLog(sample)) {
    site.parentElement?.insertBefore(tools, site);
    return;
  }
  site.classList.add('is-log');
  $('open-viewer').textContent = t('popupOpenThisLog', 'Open this log');
  const heading = site.querySelector('h2');
  if (heading) heading.textContent = t('popupThisLog', 'This log');
}

/** Shows the shortcuts actually assigned; the browser leaves one empty when it clashes with another. */
async function setupShortcuts(): Promise<void> {
  const commands = await chrome.commands.getAll();
  const shortcut = (name: string) => commands.find((c) => c.name === name)?.shortcut ?? '';
  const openShortcuts = (event: Event) => {
    event.preventDefault();
    void openShortcutSettings();
  };
  for (const [id, name] of [
    ['viewer-shortcut', 'open-log-viewer'],
    ['dark-shortcut', 'toggle-dark-mode'],
  ] as const) {
    const element = $(id);
    const keys = shortcut(name);
    element.textContent = keys || t('popupSetShortcut', 'set shortcut');
    element.title = keys
      ? t('popupShortcutChange', 'Click to change')
      : t('popupShortcutNone', 'No shortcut assigned. Click to set one.');
    element.addEventListener('click', openShortcuts);
  }
}

/**
 * The text tools in small groups, each under a heading. The ids are those of TRANSFORMS, in its order;
 * a tool not listed here goes in the last group, so a new one still shows up.
 */
const TOOL_GROUPS: { key: string; title: string; ids: string[]; pairs?: boolean }[] = [
  {
    key: 'popupToolsData',
    title: 'JSON, tokens & time',
    ids: ['mask-secrets', 'json-format', 'json-minify', 'jwt-decode', 'timestamp', 'cron'],
  },
  {
    key: 'popupToolsEncode',
    title: 'Encode & decode',
    ids: ['base64-encode', 'base64-decode', 'url-encode', 'url-decode'],
    pairs: true,
  },
  { key: 'popupToolsText', title: 'Case & lines', ids: ['camel', 'snake', 'kebab', 'constant', 'sort-lines', 'unique-lines'] },
];

function groupedTransforms(): { heading: string; pairs: boolean; transforms: typeof TRANSFORMS }[] {
  const grouped = new Set(TOOL_GROUPS.flatMap((group) => group.ids));
  const others = TRANSFORMS.filter((transform) => !grouped.has(transform.id));
  return TOOL_GROUPS.map((group, i) => {
    const transforms = TRANSFORMS.filter((transform) => group.ids.includes(transform.id));
    const last = i === TOOL_GROUPS.length - 1;
    return {
      heading: t(group.key, group.title),
      pairs: Boolean(group.pairs),
      transforms: last ? [...transforms, ...others] : transforms,
    };
  }).filter((group) => group.transforms.length > 0);
}

function setupTools(): void {
  const input = $<HTMLTextAreaElement>('input');
  const output = $<HTMLPreElement>('output');
  const actions = $('output-actions');
  const groups = $('transforms');
  const copy = $<HTMLButtonElement>('copy');

  void chrome.storage.session.get(INPUT_KEY).then((data) => {
    if (!input.value) input.value = (data[INPUT_KEY] as string | undefined) ?? '';
  });
  input.addEventListener('input', () => {
    void chrome.storage.session.set({ [INPUT_KEY]: input.value });
  });

  const toolButton = (transform: (typeof TRANSFORMS)[number]): HTMLButtonElement => {
    const button = document.createElement('button');
    button.textContent = t(toolKey(transform.id, 'short'), transform.short);
    button.title = t(toolKey(transform.id, 'title'), transform.title);
    button.addEventListener('click', () => {
      output.hidden = false;
      try {
        output.textContent = transform.apply(input.value);
        output.classList.remove('error');
        actions.hidden = false;
      } catch (e) {
        output.textContent = (e as Error).message;
        output.classList.add('error');
        actions.hidden = true;
      }
      copy.textContent = t('popupCopy', 'Copy');
    });
    return button;
  };
  for (const group of groupedTransforms()) {
    const heading = document.createElement('h3');
    heading.textContent = group.heading;
    const grid = document.createElement('div');
    grid.className = group.pairs ? 'grid pairs' : 'grid';
    const section = document.createElement('div');
    section.append(heading, grid);
    groups.append(section);
    for (const transform of group.transforms) {
      grid.append(toolButton(transform));
    }
  }

  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(output.textContent ?? '');
      copy.textContent = t('copied', 'Copied ✓');
    } catch {
      copy.textContent = t('copyFailedShort', 'Copy failed');
    }
  });
  $('use-output').addEventListener('click', () => {
    input.value = output.textContent ?? '';
    input.dispatchEvent(new Event('input'));
    input.focus();
  });
}

localizePage();
setupTools();
$('open-compare').addEventListener('click', () => void openCompare().then(() => window.close()));
$('open-file').addEventListener('click', () => void openFileViewer().then(() => window.close()));
$('open-settings').addEventListener('click', (event) => {
  event.preventDefault();
  void chrome.runtime.openOptionsPage().then(() => window.close());
});
function toolsNote(text: string): void {
  const output = $<HTMLPreElement>('output');
  output.textContent = text;
  output.classList.add('error');
  output.hidden = false;
}
$('open-pasted').addEventListener('click', () => {
  const text = $<HTMLTextAreaElement>('input').value;
  if (!text.trim()) return toolsNote(t('popupPasteFirst', 'Paste a log into the box above first.'));
  if (new Blob([text]).size > MAX_PASTED_BYTES)
    return toolsNote(t('popupTooBig', 'That’s too big to paste. Use “Open a log file…”.'));
  void openTextInViewer(text).then(() => window.close());
});
// the user's own secret patterns for "Mask secrets"
void loadSettings().then((settings) => {
  setCustomSecretPatterns(settings.customSecrets);
  applyTheme(settings.theme);
});
void setupSite();
void setupShortcuts();
