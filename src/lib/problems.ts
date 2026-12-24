/**
 * What compilers and linters complained about in a CI log, by source file: "a.ts(12,5): error TS2304: …",
 * "main.c:12:5: error: …", Go, Rust, Java, Maven, Kotlin, .NET, mypy, ruff, ESLint and GitHub's
 * "::error file=…,line=…". A log prints them as they come; to fix them you go file by file.
 */
import { LEADING_TIME } from './failure';
import { LogLine, splitSource } from './logs';

export interface Problem {
  /** Where in the source file. */
  line: number;
  column: number | null;
  severity: 'error' | 'warning';
  message: string;
  /** The line of the log that says it. */
  at: number;
}

export interface ProblemFile {
  file: string;
  errors: number;
  problems: Problem[];
}

/** A compiler message is short; the rest of a minified line isn't worth reading. */
const MAX_TEXT = 1000;

// a list, not any extension: "db.example.com:5432: error: refused" is a host, not a file
const EXTENSIONS =
  '[cm]?[jt]sx?|vue|svelte|astro|c|cc|cpp|cxx|h|hh|hpp|hxx|mm?|go|rs|pyi?|java|kts?|scala|groovy|gradle|cs|fs|vb|rb|php|swift|dart|' +
  's?css|sass|less|html?|json|ya?ml|toml|xml|tf|sh|sql|proto|lua|exs?|erl|hs|zig|sol|md';
const FILE = `((?:[A-Za-z]:)?[^\\s:()[\\]'"<>|]*[^\\s:()[\\]'"<>|/\\\\]\\.(?:${EXTENSIONS}))`;

const FILE_AT_START = new RegExp(`^${FILE}(?=[:(])`);
const FILE_ALONE = new RegExp(`^${FILE}$`);
const RUST_PLACE = new RegExp(`^--> ${FILE}:(\\d+):(\\d+)$`);

// What follows the file name
/** `(12,5): error TS2304: …`, .NET's `(12,5,12,9): warning CS0168: …` */
const IN_PARENS = /^\((\d+)(?:,(\d+))?(?:,\d+,\d+)?\) ?: (?:fatal )?(error|warning)\b:? ?(.*)$/;
/** `:12:5: error: …`, `:12: error: …`, `:12:5 - error TS2304: …` */
const WITH_LEVEL = /^:(\d+)(?::(\d+))?(?::| -) (?:fatal )?(error|warning)\b:? ?(.*)$/;
/** Maven's `:[12,5] …` */
const MAVEN = /^:\[(\d+)(?:,(\d+))?\] (.*)$/;
/** ruff and flake8 `:12:5: F401 …` */
const LINT_CODE = /^:(\d+):(\d+): ([A-Z]{1,4}\d{2,4} .*)$/;
/** `:12:5: …` with no word for the level, which Go and Kotlin print; Go's log package has no column */
const PLACE_ONLY = /^:(\d+):(\d+):? (.*)$/;
/** Older Kotlin: `: (12, 5): …` */
const KOTLIN_OLD = /^: \((\d+), (\d+)\): (.*)$/;

const ANNOTATION = /^::(error|warning) ([^:]*(?::(?!:)[^:]*)*)::(.*)$/;
const RUST_HEAD = /^(error|warning)(?:\[\w+\])?: (.*)$/;
const ESLINT_ROW = /^(\d+):(\d+)\s+(error|warning)\s+(.*)$/;

/** Where CI services check the code out: the path inside the repository is what you open. */
const CHECKOUT =
  /^(?:\/home\/runner\/work\/[^/]+\/[^/]+\/|\/__w\/[^/]+\/[^/]+\/|\/builds\/[^/]+\/[^/]+\/|[A-Z]:[\\/]a[\\/][^\\/]+[\\/][^\\/]+[\\/]|\.[\\/])/;

type Found = Omit<Problem, 'at'> & { file: string };

function fromAnnotation(text: string): Found | null {
  const match = ANNOTATION.exec(text);
  if (!match) return null;
  const properties = new Map(
    match[2].split(',').map((pair): [string, string] => {
      const at = pair.indexOf('=');
      return [pair.slice(0, at).trim(), pair.slice(at + 1)];
    }),
  );
  const file = properties.get('file');
  const line = Number(properties.get('line'));
  if (!file || !line) return null;
  return {
    file,
    line,
    column: Number(properties.get('col')) || null,
    severity: match[1] as Problem['severity'],
    message: match[3],
  };
}

function fromCompiler(text: string, warned: boolean, kotlin: boolean): Found | null {
  const file = FILE_AT_START.exec(text)?.[1];
  if (!file) return null;
  const rest = text.slice(file.length);
  const levelled = IN_PARENS.exec(rest) ?? WITH_LEVEL.exec(rest);
  const found = (line: string, column: string | undefined, severity: string, message: string): Found => ({
    file,
    line: Number(line),
    column: column ? Number(column) : null,
    severity: severity as Problem['severity'],
    message,
  });
  if (levelled) return found(levelled[1], levelled[2], levelled[3], levelled[4]);
  const plain =
    MAVEN.exec(rest) ??
    LINT_CODE.exec(rest) ??
    (kotlin || file.endsWith('.go') ? PLACE_ONLY.exec(rest) : null) ??
    (kotlin ? KOTLIN_OLD.exec(rest) : null);
  return plain && found(plain[1], plain[2], warned ? 'warning' : 'error', plain[3]);
}

/**
 * The problems of each source file, in the order the log first names the file, files with errors
 * before those with only warnings. One that is printed twice (by the compiler and as an annotation) is listed once.
 */
export function findProblems(lines: LogLine[]): ProblemFile[] {
  const files = new Map<string, ProblemFile>();
  const seen = new Set<string>();
  const add = ({ file: path, ...problem }: Found, at: number) => {
    const file = path.replace(CHECKOUT, '');
    const message = problem.message.replace(/\s+/g, ' ').trim();
    const key = `${file}\n${problem.line}\n${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    let entry = files.get(file);
    if (!entry) files.set(file, (entry = { file, errors: 0, problems: [] }));
    if (problem.severity === 'error') entry.errors++;
    entry.problems.push({ ...problem, message, at });
  };

  // rustc says what is wrong on one line and where on the next; ESLint names the file once, above its rows
  let rust: { severity: Problem['severity']; message: string; at: number } | null = null;
  let eslintFile: string | null = null;
  for (const line of lines) {
    let text = line.text.length > MAX_TEXT ? line.text.slice(0, MAX_TEXT) : line.text;
    if (line.source !== null) text = splitSource(text).rest;
    text = text.replace(LEADING_TIME, '').trim();

    const place = rust && RUST_PLACE.exec(text);
    if (place) add({ ...rust!, file: place[1], line: Number(place[2]), column: Number(place[3]) }, rust!.at);
    rust = null;

    const row = eslintFile && ESLINT_ROW.exec(text);
    if (row) {
      const [, at, column, severity, message] = row;
      add(
        { file: eslintFile!, line: Number(at), column: Number(column), severity: severity as Problem['severity'], message },
        line.number,
      );
      continue;
    }
    eslintFile = FILE_ALONE.exec(text)?.[1] ?? null;
    if (eslintFile) continue;

    const head = RUST_HEAD.exec(text);
    if (head) {
      rust = { severity: head[1] as Problem['severity'], message: head[2], at: line.number };
      continue;
    }
    // what a runner or a build tool puts in front of the compiler's own message
    const prefix = /^(?:##\[(?:error|warning)\]|\[(?:ERROR|WARNING)\] |vet: |[ew]: (?:file:\/\/)?)/.exec(text)?.[0] ?? '';
    const found =
      fromAnnotation(text) ?? fromCompiler(text.slice(prefix.length), /warning|^w:/i.test(prefix), /^[ew]: /.test(prefix));
    if (found) add(found, line.number);
  }
  return [...files.values()].sort((a, b) => Number(b.errors > 0) - Number(a.errors > 0));
}
