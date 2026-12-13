/** POSIX `shlex.split` (comments off) so workbench lines tokenize exactly as in the Python build. */

export class ShlexError extends Error {}

const WS = new Set([" ", "\t", "\r", "\n"]);

export function shlexSplit(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let has = false; // a token has started (so '' yields an empty word)
  const chars = [...text];
  let state: "plain" | "single" | "double" = "plain";
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (state === "single") {
      if (c === "'") state = "plain";
      else cur += c;
    } else if (state === "double") {
      if (c === '"') state = "plain";
      else if (c === "\\") {
        const n = chars[++i];
        if (n === undefined) throw new ShlexError("No escaped character");
        // only " and \ lose their backslash inside double quotes
        cur += n === '"' || n === "\\" ? n : `\\${n}`;
      } else cur += c;
    } else if (WS.has(c)) {
      if (has) {
        out.push(cur);
        cur = "";
        has = false;
      }
    } else if (c === "'") {
      state = "single";
      has = true;
    } else if (c === '"') {
      state = "double";
      has = true;
    } else if (c === "\\") {
      const n = chars[++i];
      if (n === undefined) throw new ShlexError("No escaped character");
      cur += n;
      has = true;
    } else {
      cur += c;
      has = true;
    }
  }
  if (state !== "plain") throw new ShlexError("No closing quotation");
  if (has) out.push(cur);
  return out;
}

/** Inverse of shlexSplit for tests (Python shlex.join / quote). */
export function shlexQuote(word: string): string {
  if (word === "") return "''";
  if (/^[\w@%+=:,./-]+$/.test(word)) return word;
  return `'${word.replaceAll("'", `'"'"'`)}'`;
}
