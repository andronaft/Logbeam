import { AnsiSpan, parseAnsi, stripAnsi } from './ansi';
import { hasSecret } from './secrets';
import { MERGED_EXTENSIONS } from './merge';

export type Level = 'ERROR' | 'WARN' | 'INFO' | 'DEBUG' | 'TRACE';

export const LEVELS: Level[] = ['ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'];

export interface LogLine {
  /** 1-based line number in the original text. */
  number: number;
  text: string;
  /** Level of the entry this line belongs to (continuation lines inherit it), or null if unknown. */
  level: Level | null;
  /** True for lines that continue the previous entry, e.g. "\tat com.foo.Bar.baz(Bar.java:42)". */
  continuation: boolean;
  /**
   * True for a line with no level and no time of its own that takes the level of the entry above, e.g. the
   * "  errno: -111," under a Node error. An error group counts it as part of that error (see groupErrors).
   */
  inherited?: boolean;
  /** Parsed timestamp in epoch millis, if the line starts an entry and has one. */
  time: number | null;
  /** Millis since the previous timestamped entry. */
  gap: number | null;
  /** Structured fields when the line is a JSON log record. */
  json: Record<string, unknown> | null;
  /** The line shows a credential (key, token, password). */
  secret: boolean;
  /** The whole line is part of a secret, e.g. the base64 body of a PEM private key. */
  secretBlock: boolean;
  /** Which pod or container wrote the line, from `kubectl logs --prefix` or `docker compose logs`. */
  source: string | null;
  /** Colours from ANSI escape codes, which are taken out of the text. */
  ansi: AnsiSpan[] | null;
  /** Shown only as context around a search match, not because it matched the search itself. */
  isContext?: boolean;
  /** True when there is a gap (skipped lines) between this line and the previous shown group. */
  gapAbove?: boolean;
}

/** The user's own level words from the settings, e.g. ALERT → ERROR. */
export interface CustomLevel {
  word: string;
  level: Level;
}

export interface ParseOptions {
  customLevels?: CustomLevel[];
}

/** Custom level words compiled once per parser. */
interface CustomLevels {
  /** As written, e.g. "ALERT" or "[audit]", in the same places as built-in level words. */
  word: RegExp;
  /** Any case after "level=" or in a JSON level field. */
  byName: Map<string, Level>;
}

function compileCustomLevels(levels: CustomLevel[] | undefined): CustomLevels | null {
  const usable = (levels ?? []).filter((l) => /^[\w.-]+$/.test(l.word.trim()) && LEVELS.includes(l.level));
  if (usable.length === 0) return null;
  const words = usable.map((l) => l.word.trim().replace(/[.]/g, '\\.'));
  return {
    word: new RegExp(`(?:^|[\\s[(|:=<])(${words.join('|')})(?=$|[\\s\\]):|,>])`),
    byName: new Map(usable.map((l) => [l.word.trim().toLowerCase(), l.level])),
  };
}

// kubectl logs --prefix: "[pod/payments-7d9f8-x2k4p/app] …"
const KUBECTL_PREFIX = /^\[pod\/([^/\]\s]+)\/([^\]\s]+)\] /;
// docker compose logs: "payments-1  | …" (the replica number tells it from "INFO | …")
const COMPOSE_PREFIX = /^([a-z0-9][\w.-]*-\d+)\s+\| ?/;
// several files opened together (see merge.ts): "worker.log | …"
const FILE_PREFIX = new RegExp(`^(\\w[\\w.-]*\\.(?:${MERGED_EXTENSIONS.join('|')}))\\s+\\| `, 'i');

/** Splits off a kubectl, docker compose or file name prefix, so the rest is read like any log line. */
export function splitSource(raw: string): { source: string | null; rest: string } {
  const kubectl = KUBECTL_PREFIX.exec(raw);
  if (kubectl) return { source: `${kubectl[1]}/${kubectl[2]}`, rest: raw.slice(kubectl[0].length) };
  const compose = COMPOSE_PREFIX.exec(raw);
  if (compose) return { source: compose[1], rest: raw.slice(compose[0].length) };
  const file = FILE_PREFIX.exec(raw);
  if (file) return { source: file[1], rest: raw.slice(file[0].length) };
  return { source: null, rest: raw };
}

const LEVEL_ALIASES: Record<string, Level> = {
  ERROR: 'ERROR',
  ERR: 'ERROR',
  FATAL: 'ERROR',
  SEVERE: 'ERROR',
  CRITICAL: 'ERROR',
  PANIC: 'ERROR',
  // syslog and nginx severities, Google Cloud's EMERGENCY
  EMERG: 'ERROR',
  EMERGENCY: 'ERROR',
  CRIT: 'ERROR',
  // .NET's "fail:", and what test runners and build tools print: "FAIL src/pay.test.ts", "BUILD FAILED"
  FAIL: 'ERROR',
  FAILED: 'ERROR',
  FAILURE: 'ERROR',
  WARN: 'WARN',
  WARNING: 'WARN',
  INFO: 'INFO',
  NOTICE: 'INFO',
  DEBUG: 'DEBUG',
  DBG: 'DEBUG',
  DBUG: 'DEBUG',
  FINE: 'DEBUG',
  TRACE: 'TRACE',
  TRCE: 'TRACE',
  VERBOSE: 'TRACE',
  FINER: 'TRACE',
  FINEST: 'TRACE',
};

const LEVEL_WORDS = Object.keys(LEVEL_ALIASES).join('|');
// An upper-case level word on its own: "ERROR", "[WARN]", "W0301 WARNING:", Celery's "ERROR/MainProcess".
// Case-sensitive, so prose like "no error here" doesn't turn a line red.
const LEVEL_UPPER_RE = new RegExp(`(?:^|[\\s[(|:=<])(${LEVEL_WORDS})(?=$|[\\s\\]):|,>/])`);
// Lower- or mixed-case levels only where the context says it's a level: "level=info", "[warn]", "<debug>"
const LEVEL_CONTEXT_RES = [
  new RegExp(`\\blevel["']?\\s*[=:]\\s*["']?(${LEVEL_WORDS})\\b`, 'i'),
  new RegExp(`[[<(](${LEVEL_WORDS})[\\]>)]`, 'i'),
];
// …or where the message starts with it: "Error: …", .NET's "fail: …", Terraform's "│ Error: …", and zap's
// console format, where a tab follows ("error\thandler.go:42\t…")
const LEVEL_START_RES = [
  new RegExp(`^[\\s│╷╵]*(${LEVEL_WORDS})(?=:\\s|\\s*$)`, 'i'),
  new RegExp(`^(${LEVEL_WORDS.toLowerCase()})(?=\\t)`),
];

/**
 * A timestamp at the start of the line, with the stream and flag that container runtimes add
 * ("2026-10-04T10:00:00.1Z stderr F …"). What follows is the message, so "error: …" or
 * "npm ERR! …" after it is read as at the start of a line.
 */
const LEADING_TIME_RE =
  /^\[?\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?\]?[\t ]+(?:(?:stdout|stderr) [FP] )?/;

const SYSLOG_LEVELS: Record<string, Level> = {
  emerg: 'ERROR',
  alert: 'ERROR',
  crit: 'ERROR',
  error: 'ERROR',
  err: 'ERROR',
  warning: 'WARN',
  warn: 'WARN',
  notice: 'INFO',
  info: 'INFO',
  debug: 'DEBUG',
  trace: 'TRACE',
};

/**
 * Formats that say the level in their own way. They are checked before the level words, because
 * the message after them can have a level word of its own ("LOG:  statement: … ERROR …").
 */
const SHAPES: [RegExp, Record<string, Level>][] = [
  // klog (Kubernetes components): "E1004 10:00:01.000000       1 reflector.go:138] Failed to watch"
  [/^([IWEF])\d{4} \d\d:\d\d:\d\d\.\d{6}\s/, { I: 'INFO', W: 'WARN', E: 'ERROR', F: 'ERROR' }],
  // Serilog: "[10:00:00 INF] Now listening on …"
  [
    /^\[\d\d:\d\d:\d\d(?:\.\d+)? (VRB|DBG|INF|WRN|ERR|FTL)\]/,
    { VRB: 'TRACE', DBG: 'DEBUG', INF: 'INFO', WRN: 'WARN', ERR: 'ERROR', FTL: 'ERROR' },
  ],
  // Monolog (Laravel, Symfony): "production.ERROR: Undefined variable"
  [new RegExp(`(?:^|\\s)[\\w-]+\\.(${LEVEL_WORDS}):`), LEVEL_ALIASES],
  // nginx: "[alert] 1#1: …". ALERT on its own is not a level word: people use it for their own
  // (Settings → your own level words)
  [/\[(alert)\] \d+#\d+: /, SYSLOG_LEVELS],
  // Apache error log: "[core:error]", "[ssl:warn]", "[proxy:trace3]"
  [/\[[\w-]+:(emerg|alert|crit|error|warn|notice|info|debug|trace)\d?\]/, SYSLOG_LEVELS],
  // Redis: "1234:M 04 Oct 2026 10:00:00.123 # WARNING overcommit_memory is set to 0"
  [
    /^\d+:[XCSM] \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d\.\d{3} ([.\-*#]) /,
    { '.': 'DEBUG', '-': 'DEBUG', '*': 'INFO', '#': 'WARN' },
  ],
  // npm: "npm ERR! code ELIFECYCLE", and "npm error" / "npm warn" since npm 10
  [/^npm (ERR!|error|WARN|warn|notice)(?=\s|$)/, { 'ERR!': 'ERROR', error: 'ERROR', WARN: 'WARN', warn: 'WARN', notice: 'INFO' }],
  // GitHub Actions workflow commands: "::error file=app.js,line=1::Missing semicolon"
  [/^::(error|warning|notice|debug)(?=[ :])/, SYSLOG_LEVELS],
  // PHP: "PHP Fatal error:  Uncaught Exception: boom"
  [
    /\bPHP (Fatal error|Parse error|Recoverable fatal error|Warning|Deprecated|Notice):/,
    {
      'Fatal error': 'ERROR',
      'Parse error': 'ERROR',
      'Recoverable fatal error': 'ERROR',
      Warning: 'WARN',
      Deprecated: 'WARN',
      Notice: 'INFO',
    },
  ],
  // PostgreSQL: "LOG:  database system is ready" (its ERROR:, WARNING: and FATAL: are level words)
  [/(?:^|\s)(LOG): {2}/, { LOG: 'INFO' }],
  // MySQL: "0 [Note] [MY-010931] [Server] ready for connections", "0 [System] …"
  [/^\d+ \[(Note|System)\] /, { Note: 'INFO', System: 'INFO' }],
];

/** The shapes that are tied to the start of the line, which are cheap to rule out. */
const START_SHAPES = SHAPES.filter(([re]) => re.source.startsWith('^'));
/** What the other shapes have in them, so that a line without any of it skips them (150k lines add up). */
const SHAPE_HINT_RE = /\.[A-Z]{3,9}:|:[a-z]+\d?\]|\bPHP |LOG: {2}|\[alert\]/;

// Compilers and linters: "main.c:12:5: error: …", "app.ts(12,5): error TS2304: …", "error[E0425]: …",
// and ESLint's "  12:5  error  Missing semicolon"
const DIAGNOSTIC_RES = [
  /(?:^|:\s)(fatal error|error|warning)(?=:\s|\[[A-Z]\d+\]|\s[A-Z]{2,}\d+:)/,
  /^\s+\d+:\d+\s+(error|warning)\s{2,}/,
];
// Access logs (nginx, Apache, Envoy): the status after the request says how it went
const ACCESS_RE = /"(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE|PROPFIND) \S+ HTTP\/\d(?:\.\d)?" (\d)\d\d(?=\s|$)/;
// syslog priority: "<34>1 2026-10-04T10:00:00Z host su …"; the severity is its last three bits
const SYSLOG_PRIORITY_RE = /^<(\d{1,3})>/;
const SYSLOG_SEVERITIES: Level[] = ['ERROR', 'ERROR', 'ERROR', 'ERROR', 'WARN', 'INFO', 'INFO', 'DEBUG'];
// Android logcat: "E/ActivityManager( 123): …" and threadtime "09-29 10:00:00.123  123  456 W Tag: …"
const ANDROID_RE = /^\s*([VDIWEF])\/[\w.$-]+\s*(?:\(\s*\d+\))?\s*:|^\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}\s+\d+\s+\d+\s+([VDIWEF])\s/;
// Single-letter level in brackets near the start: "[W] disk almost full"
const LETTER_RE = /^.{0,40}?\[([VDIWEF])\]\s/;
const LETTER_LEVELS: Record<string, Level> = { V: 'TRACE', D: 'DEBUG', I: 'INFO', W: 'WARN', E: 'ERROR', F: 'ERROR' };

// Python: "Traceback (most recent call last):", and the lines between two chained tracebacks
const TRACEBACK_RE = /^Traceback \(most recent call last\):?\s*$/;
const TRACEBACK_CHAIN_RE = /^(?:During handling of the above exception|The above exception was the direct cause)/;
// Python's default logging format, "WARNING:app.db:slow query"
const PYTHON_LOGGING_RE = /^(?:DEBUG|INFO|WARNING|ERROR|CRITICAL):/;

/** "Traceback (most recent call last):", the head of a Python traceback. */
export function isTracebackHead(text: string): boolean {
  return TRACEBACK_RE.test(text);
}

// Stack trace frames and wrapped exceptions (Java, JS, Python, Go).
const CONTINUATION_RE =
  /^(\s+at\s|\s+\.\.\.\s\d+\s(more|common frames)|Caused by:|Suppressed:|\s+File ".*", line \d+|Traceback \(most recent call last\)|goroutine \d+ \[|\t)/;

// Jenkins pipeline steps, the shell commands it echoes, GitHub Actions groups and GitLab and Azure DevOps
// sections start entries of their own, so a log without timestamps doesn't carry the last level on:
// "[Pipeline] sh", "+ mvn -B test", "::group::Install", "section_start:1700000000:build", "##[section]Starting: Build"
const STEP_RE = /^(?:\[Pipeline\] |\+ |##\[(?:end)?group\]|::(?:end)?group::|section_(?:start|end):\d+:|##\[section\])/;
// a Java exception printed without a level, e.g. by Maven or Jenkins: "java.lang.IllegalStateException: boom"
const EXCEPTION_RE = /^(?:Exception in thread "[^"]*" )?(?:[a-z_$][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error)\b(?::|$)/;

// ISO 8601 and the common "yyyy-MM-dd HH:mm:ss,SSS" / "yyyy/MM/dd HH:mm:ss.SSS" forms.
const TIMESTAMP_RE = /(\d{4})[-/](\d{2})[-/](\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,9}))?(Z|[+-]\d{2}:?\d{2})?/;

export function detectLevel(text: string, custom: CustomLevels | null = null): Level | null {
  const head = text.slice(0, 200);
  if (custom) {
    // the user's words first: they may also look like a built-in one ("NOTICE" meant as WARN)
    const word = custom.word.exec(head)?.[1] ?? /\blevel["']?\s*[=:]\s*["']?([\w.-]+)/i.exec(head)?.[1];
    const level = word ? custom.byName.get(word.toLowerCase()) : undefined;
    if (level) return level;
  }
  const first = <T>(found: (T | null)[]) => found.find((match) => match !== null) ?? null;
  // the message, without a timestamp in front of it
  const message = head.replace(LEADING_TIME_RE, '');
  for (const [re, levels] of SHAPE_HINT_RE.test(message) ? SHAPES : START_SHAPES) {
    const shape = re.exec(message);
    if (shape) return levels[shape[1]];
  }
  const word =
    LEVEL_UPPER_RE.exec(head) ??
    first(LEVEL_CONTEXT_RES.map((re) => re.exec(head))) ??
    first(LEVEL_START_RES.map((re) => re.exec(message)));
  if (word) return LEVEL_ALIASES[word[1].toUpperCase()];
  const diagnostic = first(DIAGNOSTIC_RES.map((re) => re.exec(message)));
  if (diagnostic) return diagnostic[1] === 'warning' ? 'WARN' : 'ERROR';
  const letter = ANDROID_RE.exec(head) ?? LETTER_RE.exec(head);
  if (letter) return LETTER_LEVELS[letter[1] ?? letter[2]];
  // a request path can be long
  const status = ACCESS_RE.exec(text.slice(0, 2000));
  if (status) return status[1] === '5' ? 'ERROR' : status[1] === '4' ? 'WARN' : 'INFO';
  const priority = SYSLOG_PRIORITY_RE.exec(head);
  if (priority && Number(priority[1]) < 192) return SYSLOG_SEVERITIES[Number(priority[1]) % 8];
  return null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// nginx / Apache common log format: [29/Sep/2026:10:00:00 +0000]
const CLF_RE = /(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})(?: ([+-]\d{4}))?/;
// syslog: "Sep 29 10:00:00" at the start (no year), also after a priority: "<34>Sep 29 10:00:00"
const SYSLOG_RE = /^(?:<\d{1,3}>)?([A-Z][a-z]{2}) {1,2}(\d{1,2}) (\d{2}):(\d{2}):(\d{2})\b/;
// PHP "04-Oct-2026 10:00:00" and Redis "04 Oct 2026 10:00:00.123"
const DAY_MONTH_YEAR_RE = /(\d{2})[- ]([A-Z][a-z]{2})[- ](\d{4}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/;
// Apache error log: "[Sun Oct 04 10:00:00.123456 2026]"
const APACHE_RE = /\[(?:[A-Z][a-z]{2} )?([A-Z][a-z]{2}) (\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3})\d*)? (\d{4})\]/;
// java.util.logging: "Oct 04, 2026 10:00:00 AM"
const JUL_RE = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}):(\d{2}) ([AP]M)\b/;
// klog: "E1004 10:00:01.000000" (no year)
const KLOG_RE = /^[IWEF](\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})\d{3}\s/;
// only a time: "10:00:00.123 [main] INFO …" (Logback's default pattern), "[10:00:00 INF] …" (Serilog)
const TIME_ONLY_RE = /^\[?(\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,3})\d*)?(?=[\s\]])/;
// Android logcat threadtime: "09-29 10:00:00.123" at the start (no year)
const MONTH_DAY_RE = /^(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})\b/;
// Unix time at the start of the line, seconds (optionally with a fraction) or millis, 2001–2100
const EPOCH_RE = /^\s*(\d{10}(?:\.\d+)?|\d{13})\b/;

/** Formats without a year are read in the current year; only the gaps between lines matter for those. */
const CURRENT_YEAR = new Date().getUTCFullYear();

function utc(year: number, month: number, day: number, h: number, mi: number, s: number, ms = 0): number | null {
  const time = Date.UTC(year, month, day, h, mi, s, ms);
  return Number.isNaN(time) ? null : time;
}

export function parseTimestamp(text: string): number | null {
  const head = text.slice(0, 80);
  const m = TIMESTAMP_RE.exec(head);
  if (!m) {
    return parseOtherTimestamp(head);
  }
  const [, y, mo, d, h, mi, s, frac = '0', zone] = m;
  const millis = Number(frac.padEnd(3, '0').slice(0, 3));
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}.${String(millis).padStart(3, '0')}${normalizeZone(zone)}`;
  const time = Date.parse(iso);
  // Date.parse rolls 2026-02-30 over to March 2: such a date isn't a timestamp
  if (Number.isNaN(time) || +d > new Date(Date.UTC(+y, +mo, 0)).getUTCDate()) return null;
  return time;
}

function parseOtherTimestamp(head: string): number | null {
  const clf = CLF_RE.exec(head);
  if (clf && MONTHS.includes(clf[2])) {
    const [, d, mon, y, h, mi, s, zone] = clf;
    const time = utc(+y, MONTHS.indexOf(mon), +d, +h, +mi, +s);
    if (time === null || !zone) return time;
    const offset = (zone[0] === '-' ? -1 : 1) * (+zone.slice(1, 3) * 60 + +zone.slice(3)) * 60_000;
    return time - offset;
  }
  const dayFirst = DAY_MONTH_YEAR_RE.exec(head);
  if (dayFirst && MONTHS.includes(dayFirst[2])) {
    const [, d, mon, y, h, mi, s, ms = '0'] = dayFirst;
    return utc(+y, MONTHS.indexOf(mon), +d, +h, +mi, +s, +ms.padEnd(3, '0'));
  }
  const apache = APACHE_RE.exec(head);
  if (apache && MONTHS.includes(apache[1])) {
    const [, mon, d, h, mi, s, ms = '0', y] = apache;
    return utc(+y, MONTHS.indexOf(mon), +d, +h, +mi, +s, +ms.padEnd(3, '0'));
  }
  const jul = JUL_RE.exec(head);
  if (jul && MONTHS.includes(jul[1])) {
    const [, mon, d, y, h, mi, s, half] = jul;
    return utc(+y, MONTHS.indexOf(mon), +d, (+h % 12) + (half === 'PM' ? 12 : 0), +mi, +s);
  }
  const klog = KLOG_RE.exec(head);
  if (klog) {
    const [, mo, d, h, mi, s, ms] = klog;
    return utc(CURRENT_YEAR, +mo - 1, +d, +h, +mi, +s, +ms);
  }
  const syslog = SYSLOG_RE.exec(head);
  if (syslog && MONTHS.includes(syslog[1])) {
    const [, mon, d, h, mi, s] = syslog;
    return utc(CURRENT_YEAR, MONTHS.indexOf(mon), +d, +h, +mi, +s);
  }
  const monthDay = MONTH_DAY_RE.exec(head);
  if (monthDay) {
    const [, mo, d, h, mi, s, ms] = monthDay;
    return utc(CURRENT_YEAR, +mo - 1, +d, +h, +mi, +s, +ms);
  }
  const epoch = EPOCH_RE.exec(head);
  if (epoch) {
    const value = Number(epoch[1]);
    const millis = epoch[1].length === 13 ? value : value * 1000;
    return millis >= 978_307_200_000 && millis < 4_102_444_800_000 ? Math.round(millis) : null;
  }
  return null;
}

/** Millis since midnight for a line that starts with a time and no date; null for any other line. */
export function parseTimeOfDay(text: string): number | null {
  const m = TIME_ONLY_RE.exec(text.slice(0, 20));
  if (!m) return null;
  const [, h, mi, s, ms = '0'] = m;
  if (+h > 23 || +mi > 59 || +s > 60) return null;
  return ((+h * 60 + +mi) * 60 + +s) * 1000 + +ms.padEnd(3, '0');
}

function normalizeZone(zone: string | undefined): string {
  if (!zone) {
    return 'Z'; // no zone: compare lines consistently, the absolute value doesn't matter for gaps
  }
  if (zone === 'Z') {
    return zone;
  }
  return zone.includes(':') ? zone : `${zone.slice(0, 3)}:${zone.slice(3)}`;
}

/** Parses a JSON log record such as {"@timestamp": "...", "level": "INFO", "message": "..."}. */
export function parseJsonRecord(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return null;
  }
  try {
    const value = JSON.parse(trimmed);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

const JSON_LEVEL_KEYS = ['level', 'severity', 'lvl', 'log.level', 'levelname'];
const JSON_TIME_KEYS = ['@timestamp', 'timestamp', 'time', 'ts', 'datetime'];
// "log" is the line itself in Docker's json-file logs and in Fluent Bit records; "short_message" is GELF's
const JSON_MESSAGE_KEYS = ['message', 'msg', 'text', 'event', 'log', 'short_message'];
// MongoDB's own keys: {"t": {"$date": "…"}, "s": "I", "c": "NETWORK", "msg": "Connection accepted"}
const MONGO_LEVELS: Record<string, Level> = { F: 'ERROR', E: 'ERROR', W: 'WARN', I: 'INFO' };

function mongoTime(record: Record<string, unknown>): string | null {
  const t = record.t;
  const date = t && typeof t === 'object' ? (t as Record<string, unknown>).$date : undefined;
  return typeof date === 'string' && typeof record.s === 'string' ? date : null;
}

function mongoLevel(record: Record<string, unknown>): Level | null {
  if (mongoTime(record) === null) return null;
  const severity = record.s as string;
  return MONGO_LEVELS[severity] ?? (/^D[1-5]?$/.test(severity) ? 'DEBUG' : null);
}

/** The first of these keys the record has, with its value. */
function pickEntry(record: Record<string, unknown>, keys: string[]): [string, unknown] | undefined {
  for (const key of keys) {
    if (Object.hasOwn(record, key) && record[key] !== undefined) return [key, record[key]];
  }
  return undefined;
}

function pick(record: Record<string, unknown>, keys: string[]): unknown {
  return pickEntry(record, keys)?.[1];
}

/** The message: the first of the message keys that holds text ({"event": {...}} is a field, not a message). */
function pickMessage(record: Record<string, unknown>): [string, string] | undefined {
  for (const key of JSON_MESSAGE_KEYS) {
    const value = record[key];
    if (Object.hasOwn(record, key) && typeof value === 'string') return [key, value];
  }
  return undefined;
}

/** Renders a JSON record as "time LEVEL message {other fields}" so it reads like a plain log line. */
export function formatJsonRecord(record: Record<string, unknown>): string {
  // pino and zap write epoch numbers and numeric levels; show them as a date and a level name
  const mongo = mongoTime(record);
  const timeEntry = mongo ? undefined : pickEntry(record, JSON_TIME_KEYS);
  const rawTime = mongo ?? timeEntry?.[1];
  const millis = typeof rawTime === 'number' ? jsonTime(record) : null;
  const time = millis !== null ? new Date(millis).toISOString() : rawTime;
  const levelEntry = mongo ? undefined : pickEntry(record, JSON_LEVEL_KEYS);
  const rawLevel = mongo ? (mongoLevel(record) ?? record.s) : levelEntry?.[1];
  const level = typeof rawLevel === 'number' ? (jsonLevel(record) ?? rawLevel) : rawLevel;
  const messageEntry = pickMessage(record);
  // a row is one line: Docker's "log" ends with a line break, and a message can have a stack trace in it
  const message = messageEntry?.[1].trimEnd().replace(/\r?\n/g, ' ⏎ ');
  const rest: Record<string, unknown> = {};
  // only the keys shown in front: {"message": "hi", "severity": "high", "level": "info"} keeps severity
  const used = new Set([timeEntry?.[0], levelEntry?.[0], messageEntry?.[0], ...(mongo ? ['t', 's'] : [])]);
  for (const [key, value] of Object.entries(record)) {
    if (!used.has(key)) {
      rest[key] = value;
    }
  }
  const parts = [time, level, message]
    .filter((p) => p !== undefined)
    .map((p) => (typeof p === 'object' ? JSON.stringify(p) : String(p)));
  if (Object.keys(rest).length > 0) {
    parts.push(JSON.stringify(rest));
  }
  return parts.join(' ');
}

function jsonLevel(record: Record<string, unknown>, custom: CustomLevels | null = null): Level | null {
  const value = pick(record, JSON_LEVEL_KEYS);
  if (typeof value === 'string') {
    // "ALERT" is a severity in Google Cloud's structured logs
    const name = value.toUpperCase();
    return custom?.byName.get(value.toLowerCase()) ?? LEVEL_ALIASES[name] ?? (name === 'ALERT' ? 'ERROR' : null);
  }
  if (typeof value === 'number') {
    // syslog severities 0-7 (GELF): pino and bunyan start at 10
    if (Number.isInteger(value) && value >= 0 && value <= 7) {
      return value <= 3 ? 'ERROR' : value === 4 ? 'WARN' : value === 7 ? 'DEBUG' : 'INFO';
    }
    // pino/bunyan numeric levels
    if (value >= 50) return 'ERROR';
    if (value >= 40) return 'WARN';
    if (value >= 30) return 'INFO';
    if (value >= 20) return 'DEBUG';
    return 'TRACE';
  }
  if (value !== undefined) return null;
  // no level field: MongoDB's "s", or a plain log line wrapped in JSON (Docker's {"log": "… ERROR …"})
  const message = pickMessage(record)?.[1];
  return mongoLevel(record) ?? (message !== undefined ? detectLevel(message, custom) : null);
}

function jsonTime(record: Record<string, unknown>): number | null {
  const value = mongoTime(record) ?? pick(record, JSON_TIME_KEYS);
  if (typeof value === 'number') {
    // seconds (zap: with a fraction), millis, micros or nanos (Go, OpenTelemetry), told apart by size
    const size = Math.abs(value);
    const millis = Math.round(size < 1e12 ? value * 1000 : size < 1e15 ? value : size < 1e18 ? value / 1e3 : value / 1e6);
    // past what a Date can hold, it isn't a time
    return Math.abs(millis) <= 8.64e15 ? millis : null;
  }
  return typeof value === 'string' ? parseTimestamp(value) : null;
}

export function splitLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

const PEM_BEGIN = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/;
const PEM_END = /-----END (?:[A-Z]+ )*PRIVATE KEY-----/;

/** Where a JSON value is while it's read line by line: bracket depth and whether inside a string. */
interface JsonScan {
  depth: number;
  inString: boolean;
  escaped: boolean;
}

function scanJson(text: string, scan: JsonScan): void {
  for (const char of text) {
    if (scan.inString) {
      if (scan.escaped) scan.escaped = false;
      else if (char === '\\') scan.escaped = true;
      else if (char === '"') scan.inString = false;
    } else if (char === '"') scan.inString = true;
    else if (char === '{' || char === '[') scan.depth++;
    else if (char === '}' || char === ']') scan.depth--;
  }
}

/** A JSON object printed over several lines, e.g. by JSON.stringify(record, null, 2). */
interface JsonBlock {
  head: LogLine;
  /** The JSON starts here in the head line; 0 when the whole entry is the JSON record. */
  start: number;
  body: LogLine[];
  raw: string[];
  scan: JsonScan;
  /** Parser state right after the head, to replay the body as ordinary lines if it isn't JSON. */
  levelAfterHead: Level | null;
  timeBeforeHead: number | null;
  timeAfterHead: number | null;
}

const DAY_MS = 86_400_000;

/** A pretty-printed record longer than this is more likely an unbalanced brace than JSON. */
const MAX_JSON_BLOCK_LINES = 5000;

/**
 * Parses lines one chunk at a time. It keeps the state that crosses chunk borders (the
 * level of the current entry, the previous timestamp, an unfinished multi-line JSON record),
 * so a big log can be parsed in a Web Worker or between animation frames with progress updates.
 */
export class LogParser {
  /** Inside a PEM private key: its body lines don't look like secrets on their own. */
  private inPem = false;
  /**
   * In a Python traceback: 'body' for its indented frames, 'after' once its exception line was read (only
   * blank lines and the lines that chain the next traceback go on with it then).
   */
  private traceback: 'body' | 'after' | null = null;
  /** The open traceback had no log line above it and set the ERROR level itself. */
  private tracebackLevel = false;
  /** "During handling of the above exception…" was read: the next traceback goes on with this one. */
  private tracebackChained = false;
  private currentLevel: Level | null = null;
  private lastTime: number | null = null;
  private count = 0;
  private block: JsonBlock | null = null;
  private readonly custom: CustomLevels | null;
  /** For lines with a time and no date: the day they are on, and the last time of day seen. */
  private day = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  private lastTimeOfDay: number | null = null;

  constructor(options: ParseOptions = {}) {
    this.custom = compileCustomLevels(options.customLevels);
  }

  push(rawLines: string[]): LogLine[] {
    return rawLines.map((raw) => this.next(raw));
  }

  /**
   * A full timestamp, or only a time ("10:00:00.123 [main] INFO …"). Those are put on today's
   * date, so gaps and the timeline work; a time that jumps back by half a day is the next day.
   */
  private readTime(text: string): number | null {
    const time = parseTimestamp(text);
    if (time !== null) return time;
    const ofDay = parseTimeOfDay(text);
    if (ofDay === null) return null;
    if (this.lastTimeOfDay !== null && this.lastTimeOfDay - ofDay > DAY_MS / 2) this.day += DAY_MS;
    this.lastTimeOfDay = ofDay;
    return this.day + ofDay;
  }

  private next(input: string): LogLine {
    // colour codes are taken out first, so everything below reads plain text
    const { text: raw, spans } = parseAnsi(input);
    const line = this.nextPlain(raw);
    if (spans.length > 0 && line.text === raw) line.ansi = spans;
    return line;
  }

  private nextPlain(raw: string): LogLine {
    if (this.block) {
      const line = this.continueBlock(raw);
      if (line) return line;
    }
    const line = this.parseLine(raw);
    if (!line.continuation && !this.inPem) this.maybeOpenBlock(line, raw);
    return line;
  }

  /**
   * Starts a block when a line opens a JSON object that it doesn't close: a line that is just
   * "{", or an entry ending in "{" like "INFO Request body: {".
   */
  private maybeOpenBlock(head: LogLine, raw: string): void {
    const trimmed = raw.trim();
    const wholeRecord = trimmed.startsWith('{');
    if (!wholeRecord && !trimmed.endsWith('{')) return;
    const start = raw.indexOf('{');
    const scan: JsonScan = { depth: 0, inString: false, escaped: false };
    scanJson(raw.slice(start), scan);
    if (scan.depth <= 0) return;
    this.block = {
      head,
      start: wholeRecord ? 0 : start,
      body: [],
      raw: [raw],
      scan,
      levelAfterHead: this.currentLevel,
      // lastTime already counts the head's own timestamp, if it had one
      timeBeforeHead: head.time === null ? this.lastTime : head.gap === null ? null : head.time - head.gap,
      timeAfterHead: this.lastTime,
    };
  }

  /** Adds a line to the open block, or returns null after giving the block up. */
  private continueBlock(raw: string): LogLine | null {
    const block = this.block!;
    // pretty-printed JSON is indented until its closing bracket; anything else at the start of
    // a line is a new entry, so the "{" wasn't the start of a record after all
    if ((!/^[\s}\]]/.test(raw) && raw !== '') || block.body.length >= MAX_JSON_BLOCK_LINES) {
      this.abandonBlock();
      return null;
    }
    scanJson(raw, block.scan);
    const line: LogLine = {
      number: ++this.count,
      text: raw,
      level: block.head.level,
      continuation: true,
      inherited: undefined,
      time: null,
      gap: null,
      json: null,
      secret: hasSecret(raw),
      secretBlock: false,
      source: null,
      ansi: null,
    };
    block.body.push(line);
    block.raw.push(raw);
    if (block.scan.depth <= 0) this.closeBlock();
    return line;
  }

  private closeBlock(): void {
    const block = this.block!;
    this.block = null;
    const text = block.raw.join('\n').slice(block.start);
    let record: Record<string, unknown> | null = null;
    try {
      const value = JSON.parse(text);
      if (value && typeof value === 'object' && !Array.isArray(value)) record = value;
    } catch {
      // not JSON (e.g. a JavaScript object printed by console.log): still one entry, no fields
    }
    const head = block.head;
    if (record) {
      head.json = record;
      if (block.start === 0) {
        // the record is the whole entry: take its level, time and message like a one-line JSON log
        head.text = formatJsonRecord(record);
        head.secret = hasSecret(head.text);
        head.inherited = undefined;
        head.level = jsonLevel(record, this.custom) ?? head.level;
        const time = jsonTime(record);
        if (time !== null) {
          head.time = time;
          head.gap = block.timeBeforeHead !== null ? time - block.timeBeforeHead : null;
          this.lastTime = time;
        }
      }
    }
    for (const line of block.body) line.level = head.level;
    this.currentLevel = head.level;
  }

  /** The "{" didn't start a record: parse the lines read since then as ordinary lines. */
  private abandonBlock(): void {
    const block = this.block!;
    this.block = null;
    this.currentLevel = block.levelAfterHead;
    this.lastTime = block.timeAfterHead;
    const count = this.count;
    for (const line of block.body) {
      this.count = line.number - 1;
      Object.assign(line, this.parseLine(line.text), { ansi: line.ansi });
    }
    this.count = count;
  }

  private parseLine(raw: string): LogLine {
    if (this.inPem) {
      const body = !PEM_END.test(raw);
      this.inPem = body;
      // the key belongs to the entry that printed it
      return {
        number: ++this.count,
        text: raw,
        level: this.currentLevel,
        continuation: true,
        inherited: undefined,
        time: null,
        gap: null,
        json: null,
        secret: body,
        secretBlock: body,
        source: null,
        ansi: null,
      };
    }
    if (PEM_BEGIN.test(raw) && !PEM_END.test(raw)) {
      this.inPem = true;
    }

    // a pod's lines are read without the "[pod/…]" prefix, which stays in the shown text
    const { source, rest } = splitSource(raw);
    const json = parseJsonRecord(rest);
    let continuation = json === null && CONTINUATION_RE.test(rest);
    let inherited = false;

    let level: Level | null;
    let time: number | null = null;
    // a JSON record is a new entry, and so is a traceback right after another one that it doesn't chain to
    if (
      this.traceback !== null &&
      (json !== null || (this.traceback === 'after' && !this.tracebackChained && TRACEBACK_RE.test(rest)))
    ) {
      this.endTraceback();
    }
    if (json === null && TRACEBACK_RE.test(rest)) {
      // a traceback printed without a log line above it ("Traceback (most recent call last):" on its own)
      // is an error entry of its own
      this.tracebackChained = false;
      if (this.currentLevel === null) {
        this.currentLevel = 'ERROR';
        this.tracebackLevel = true;
        continuation = false;
      }
      this.traceback = 'body';
      level = this.currentLevel;
    } else if (this.traceback !== null && json === null && this.continuesTraceback(rest)) {
      continuation = true;
      level = this.currentLevel;
    } else if (continuation) {
      level = this.currentLevel;
    } else {
      level = json ? jsonLevel(json, this.custom) : detectLevel(rest, this.custom);
      time = json ? jsonTime(json) : this.readTime(rest);
      // a line without its own level but with a timestamp starts a new, unknown-level entry
      if (level !== null || time !== null) {
        this.currentLevel = level;
      } else if (STEP_RE.test(rest)) {
        this.currentLevel = level = null;
      } else if (this.currentLevel === null && EXCEPTION_RE.test(rest)) {
        // outside any entry with a level (after a WARN line it stays part of that warning)
        this.currentLevel = level = 'ERROR';
      } else {
        level = this.currentLevel;
        inherited = level !== null;
      }
    }

    const gap = time !== null && this.lastTime !== null ? time - this.lastTime : null;
    if (time !== null) {
      this.lastTime = time;
    }

    const formatted = json ? formatJsonRecord(json) : rest;
    const text = source !== null ? raw.slice(0, raw.length - rest.length) + formatted : formatted;
    const line: LogLine = {
      number: ++this.count,
      text,
      level,
      continuation,
      // set on every line (undefined or true), so all lines have one shape for the engine
      inherited: inherited || undefined,
      time,
      gap,
      json,
      secret: hasSecret(text),
      secretBlock: false,
      source,
      ansi: null,
    };
    return line;
  }

  /**
   * Whether a line goes on with the open Python traceback: its indented frames and code, blank lines, the
   * lines that chain two tracebacks, and the exception line ("TimeoutError: gateway"), which ends it.
   */
  private continuesTraceback(text: string): boolean {
    if (text === '') return true;
    if (TRACEBACK_CHAIN_RE.test(text)) {
      this.tracebackChained = true;
      return true;
    }
    if (this.traceback === 'body') {
      if (/^\s/.test(text)) return true;
      // the exception line, unless it is a new entry: one with a time of its own, or Python's own logging
      // format ("INFO:app:next request")
      if (
        /^[A-Za-z_][\w.]*(?::|$)/.test(text) &&
        !PYTHON_LOGGING_RE.test(text) &&
        parseTimestamp(text) === null &&
        parseTimeOfDay(text) === null
      ) {
        this.traceback = 'after';
        return true;
      }
    }
    this.endTraceback();
    return false;
  }

  private endTraceback(): void {
    this.traceback = null;
    // the level a lone traceback set stays with it, not with the lines after it
    if (this.tracebackLevel) this.currentLevel = null;
    this.tracebackLevel = false;
    this.tracebackChained = false;
  }
}

export function parseLog(text: string, options: ParseOptions = {}): LogLine[] {
  return new LogParser(options).push(splitLines(text));
}

/** Heuristic used to decide whether a plain-text page is a log worth opening in the viewer. */
export function looksLikeLog(text: string): boolean {
  const sample = text.slice(0, 50_000).split('\n').slice(0, 300);
  if (sample.length < 3) {
    return false;
  }
  let hits = 0;
  for (const raw of sample) {
    const line = stripAnsi(raw);
    if (detectLevel(line) || parseTimestamp(line) || parseJsonRecord(line)) {
      hits++;
    }
  }
  return hits / sample.length >= 0.3;
}

/** No line has a level or a time: the viewer says this page may not be a log. */
export function lacksLogSignals(lines: LogLine[]): boolean {
  if (lines.length === 0) return false;
  for (const line of lines) {
    if (line.level !== null || line.time !== null) return false;
  }
  return true;
}

export interface FilterOptions {
  levels: Set<Level>;
  /** Show lines whose level couldn't be detected. */
  includeUnknown: boolean;
  query: string;
  regex: boolean;
  caseSensitive: boolean;
  /** How many lines before and after each search match to include (like grep -C). */
  context?: number;
  /** Match mask from the background regex worker: 1 for a match, 0 for not. */
  mask?: Uint8Array;
}

/** Builds the search predicate; throws SyntaxError for an invalid regex so the UI can show it. */
export function buildMatcher(
  options: Pick<FilterOptions, 'query' | 'regex' | 'caseSensitive'>,
): ((text: string) => boolean) | null {
  if (!options.query) {
    return null;
  }
  if (options.regex) {
    const re = new RegExp(options.query, options.caseSensitive ? '' : 'i');
    return (text) => re.test(text);
  }
  const needle = options.caseSensitive ? options.query : options.query.toLowerCase();
  return (text) => (options.caseSensitive ? text : text.toLowerCase()).includes(needle);
}

export function filterLines(lines: LogLine[], options: FilterOptions): LogLine[] {
  const matcher = buildMatcher(options);
  const context = Math.max(0, Math.floor(options.context ?? 0));

  const isMatch = (line: LogLine): boolean => {
    const levelOk = line.level === null ? options.includeUnknown : options.levels.has(line.level);
    if (!levelOk) return false;
    if (options.mask) return options.mask[line.number - 1] === 1;
    return matcher === null || matcher(line.text);
  };

  if (context === 0 || (!options.query && !options.mask)) {
    return lines.filter(isMatch);
  }

  const matchIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (isMatch(lines[i])) {
      matchIndices.push(i);
    }
  }

  if (matchIndices.length === 0) {
    return [];
  }

  const groups: Array<{ from: number; to: number }> = [];
  let curFrom = Math.max(0, matchIndices[0] - context);
  let curTo = Math.min(lines.length - 1, matchIndices[0] + context);

  for (let k = 1; k < matchIndices.length; k++) {
    const idx = matchIndices[k];
    const from = Math.max(0, idx - context);
    const to = Math.min(lines.length - 1, idx + context);

    if (from <= curTo + 1) {
      curTo = Math.max(curTo, to);
    } else {
      groups.push({ from: curFrom, to: curTo });
      curFrom = from;
      curTo = to;
    }
  }
  groups.push({ from: curFrom, to: curTo });

  const matchSet = new Set(matchIndices);
  const result: LogLine[] = [];

  for (let g = 0; g < groups.length; g++) {
    const group = groups[g];
    for (let i = group.from; i <= group.to; i++) {
      const line = lines[i];
      const isDirectMatch = matchSet.has(i);
      const isGap = g > 0 && i === group.from;

      result.push({
        ...line,
        isContext: !isDirectMatch,
        ...(isGap ? { gapAbove: true } : {}),
      });
    }
  }

  return result;
}

export interface CollapsedLine extends LogLine {
  /** How many identical consecutive lines (ignoring timestamps and numbers) this row stands for. */
  repeat: number;
}

/**
 * Normalizes a line so repeats that differ only in timestamps, thread names ("[main]",
 * "[http-nio-8080-exec-2]"), ids or counters are treated as equal.
 */
export function signature(text: string): string {
  return (
    text
      .replace(TIMESTAMP_RE, '')
      .replace(/\[[^[\]]*\]/g, '[]')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
      // hex IDs, hashes and commit SHAs (key 9f2c, sha 41aa0be): letters and digits both, so words stay
      .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{4,}\b/gi, '<hex>')
      .replace(/\d+/g, '#')
      .trim()
  );
}

/**
 * Calls back with each line and whether it starts an entry, for hiding lines: a stack trace goes with its
 * entry, and in a log with timestamps so does a line without one ("java.lang.IllegalStateException: …" under
 * an error). Error groups go further (see groupErrors).
 */
export function eachEntry(lines: readonly LogLine[], visit: (line: LogLine, starts: boolean) => void): void {
  let timed = false;
  for (const line of lines) {
    const starts = !line.continuation && (line.time !== null || !timed);
    if (starts) timed = line.time !== null;
    visit(line, starts);
  }
}

/**
 * Collapses consecutive repeated entries. An entry is a line plus its continuation lines (a stack
 * trace), so six identical errors with the same trace become one entry marked ×6.
 */
export function collapseRepeats(
  lines: LogLine[],
  signatureOf: (line: LogLine) => string = (line) => signature(line.text),
): CollapsedLine[] {
  const entries: LogLine[][] = [];
  for (const line of lines) {
    const current = entries[entries.length - 1];
    if (line.continuation && current) current.push(line);
    else entries.push([line]);
  }

  const result: CollapsedLine[] = [];
  let previousSignature: string | null = null;
  let previousHead: CollapsedLine | null = null;
  for (const entry of entries) {
    const sig = entry.map(signatureOf).join('\n');
    if (previousHead && sig === previousSignature) {
      previousHead.repeat++;
      continue;
    }
    const collapsed = entry.map((line) => ({ ...line, repeat: 1 }));
    // a loop, not push(...collapsed): one entry can have 200k lines, past what a call takes as arguments
    for (const line of collapsed) result.push(line);
    previousHead = collapsed[0];
    previousSignature = sig;
  }
  return result;
}

export function countByLevel(lines: LogLine[]): Record<Level | 'UNKNOWN', number> {
  const counts = { ERROR: 0, WARN: 0, INFO: 0, DEBUG: 0, TRACE: 0, UNKNOWN: 0 };
  for (const line of lines) {
    counts[line.level ?? 'UNKNOWN']++;
  }
  return counts;
}

/** "+250ms", "+5.5s", "+2m5s", "+1.5h"; an out-of-order log gives a negative gap ("−3.0s"). */
export function formatGap(ms: number): string {
  if (!Number.isFinite(ms)) return '';
  const sign = ms < 0 ? '−' : '+';
  const abs = Math.abs(Math.round(ms));
  if (abs < 1000) return `${sign}${abs}ms`;
  const tenths = Math.floor(abs / 100); // truncate, so 59 999 ms doesn't round up to "60.0s"
  if (tenths < 600) return `${sign}${(tenths / 10).toFixed(1)}s`;
  const seconds = Math.floor(abs / 1000);
  if (seconds < 3600) return `${sign}${Math.floor(seconds / 60)}m${seconds % 60}s`;
  return `${sign}${(Math.floor(abs / 360_000) / 10).toFixed(1)}h`;
}
