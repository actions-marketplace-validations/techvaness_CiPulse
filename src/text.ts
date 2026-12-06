/**
 * Replaces control characters (C0 except tab and newline, DEL, C1) with `?`. Findings carry repository data
 * such as file names, which on Linux may hold escape sequences that would rewrite a user's terminal.
 */
export function printable(text: string): string;
export function printable(text: string | undefined): string | undefined;
export function printable(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  let out = '';
  for (const c of text) {
    const n = c.charCodeAt(0);
    out += (n < 32 && n !== 9 && n !== 10) || (n >= 127 && n <= 159) ? '?' : c;
  }
  return out;
}

/** `plural(1, 'file')` is `1 file`, `plural(2, 'file')` is `2 files`. */
export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
