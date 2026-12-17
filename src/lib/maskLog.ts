import { LogLine, splitLines } from './logs';
import { maskSecrets } from './secrets';

/**
 * A whole log with its secrets masked, for when it leaves the viewer (Compare) with Mask on. The
 * parsed lines know what a pattern can't see in the raw text: the body of a private key that was
 * cut off before its END line, and a token with ANSI colours inside it.
 */
export function maskLog(text: string, lines: readonly LogLine[]): string {
  return splitLines(text)
    .map((raw, i) => {
      const line = lines[i];
      if (line?.secretBlock) return '****';
      const masked = maskSecrets(raw);
      return line?.secret && masked === raw ? maskSecrets(line.text) : masked;
    })
    .join('\n');
}
