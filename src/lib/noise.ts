/**
 * "CI noise": the lines that package managers and Docker print by the hundred while they download
 * things. One button hides them all. Each pattern is the exact wording of one tool, so a log line
 * that merely talks about downloading stays, and an error is never noise.
 */
import { LogLine, splitSource } from './logs';

// a timestamp that CI writes in front of every line
const LEADING_TIME = /^\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?\]?\s/;

/** Only the start of a line says what it is; a longer one is not read further. */
const MAX_HEAD = 400;

const NOISE: RegExp[] = [
  // docker pull / push: "a2abf6c4d29d: Pull complete"
  /^[0-9a-f]{12}: (?:Pulling fs layer|Waiting|Downloading|Verifying Checksum|Download complete|Extracting|Pull complete|Already exists|Preparing|Pushing|Pushed|Layer already exists|Mounted from )/,
  // BuildKit: "#5 sha256:4abc… 12.58MB / 29.13MB 0.4s", "#5 extracting sha256:…"
  /^#\d+ (?:sha256:[0-9a-f]{6,64} |extracting sha256:)/,
  // npm, yarn and pnpm
  /^npm (?:warn|WARN) deprecated /,
  /^npm notice(?: |$)/,
  /^warning \S+(?: > \S+)*: .{0,200}(?:deprecated|no longer (?:supported|maintained))/,
  /^Progress: resolved \d+, reused \d+, downloaded \d+/,
  // Maven and Gradle
  /^(?:\[INFO\] )?(?:Downloading|Downloaded) from \S+: https?:/,
  /^(?:\[INFO\] )?Progress \(\d+\): /,
  /^Download https?:\/\/\S+$/,
  // pip
  /^\s*(?:Downloading|Using cached) \S+\.(?:whl|tar\.gz|zip|metadata)(?:\s|$)/,
  /^Requirement already satisfied: /,
  /^\s*[━╸╺ ]{10,}\s*\d/,
  // apt and dpkg
  /^(?:Get|Hit|Ign):\d+ https?:\/\//,
  /^Selecting previously unselected package /,
  /^Preparing to unpack \S+\.deb /,
  /^(?:Unpacking|Setting up) \S+ \(\S+\) /,
  /^\(Reading database \.\.\. /,
  // cargo and go
  /^\s*(?:Downloaded|Downloading|Compiling) \S+ v\d+\.\d+\.\S+(?: \(.{1,200}\))?$/,
  /^go: downloading \S+ v\S+$/,
  // git clone and fetch
  /^(?:remote: )?(?:Enumerating|Counting|Compressing|Receiving|Resolving|Writing) (?:objects|deltas): /,
  /^ \* \[new (?:branch|tag|ref)\]\s/,
];

/** Is this line download progress or package-manager chatter? An error or a leaked secret never is. */
export function isNoise(line: LogLine): boolean {
  if (line.level === 'ERROR' || line.secret || line.json) return false;
  const text = splitSource(line.text.slice(0, MAX_HEAD)).rest.replace(LEADING_TIME, '');
  return NOISE.some((pattern) => pattern.test(text));
}

/** The numbers of the noise lines. A step's own heading is kept, so its lines have a place to fold into. */
export function findNoise(lines: readonly LogLine[], headings: { has(line: number): boolean }): Set<number> {
  const noise = new Set<number>();
  for (const line of lines) if (!headings.has(line.number) && isNoise(line)) noise.add(line.number);
  return noise;
}
