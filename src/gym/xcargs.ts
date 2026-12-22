/**
 * Split extra xcodebuild arguments the way a POSIX shell would, without
 * expanding anything: quotes group words and are removed, a backslash escapes
 * the next character (outside single quotes), and `$(VAR)` / `${VAR}` / `$VAR`
 * reach xcodebuild unchanged, which expands them itself.
 *
 * `OTHER_SWIFT_FLAGS="$(inherited) -DX" -quiet` becomes
 * `["OTHER_SWIFT_FLAGS=$(inherited) -DX", "-quiet"]`.
 *
 * An array is taken as already split and returned as is (empty items dropped).
 */
export function splitXcargs(xcargs: string | string[] | undefined | null): string[] {
  if (xcargs == null) return [];
  if (Array.isArray(xcargs)) return xcargs.filter((a) => a !== "");

  const args: string[] = [];
  let current = "";
  let inWord = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < xcargs.length; i++) {
    const ch = xcargs[i];

    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\" && i + 1 < xcargs.length && '\\"$`\n'.includes(xcargs[i + 1])) {
        // Inside double quotes a backslash only escapes \ " $ ` and newline
        i++;
        if (xcargs[i] !== "\n") current += xcargs[i];
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
    } else if (ch === "\\") {
      if (i + 1 < xcargs.length) {
        i++;
        if (xcargs[i] !== "\n") current += xcargs[i];
        inWord = true;
      }
    } else if (/\s/.test(ch)) {
      if (inWord) {
        args.push(current);
        current = "";
        inWord = false;
      }
    } else {
      current += ch;
      inWord = true;
    }
  }

  if (quote) {
    throw new Error(`Unterminated ${quote} quote in xcargs: ${xcargs}`);
  }
  if (inWord) args.push(current);
  return args;
}
