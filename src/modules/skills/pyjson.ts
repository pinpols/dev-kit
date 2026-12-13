/**
 * json.loads() compatible with CPython's json module (3.13+ messages):
 * accepts NaN/Infinity/-Infinity, rejects control characters in strings, and
 * reports errors as {msg, lineno, colno} measured in code points.
 */
export class PyJsonError extends Error {
  constructor(
    readonly msg: string,
    readonly pos: number,
    readonly lineno: number,
    readonly colno: number,
  ) {
    super(`${msg}: line ${lineno} column ${colno} (char ${pos})`);
  }
}

const NUMBER = /-?(?:0|[1-9][0-9]*)(\.[0-9]+)?([eE][-+]?[0-9]+)?/y;
const ESCAPES: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

class Fail extends Error {
  constructor(
    readonly msg: string,
    readonly pos: number,
  ) {
    super(msg);
  }
}

function setKey(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

class Scanner {
  constructor(readonly s: string) {}

  skip(i: number): number {
    const s = this.s;
    while (i < s.length && (s[i] === " " || s[i] === "\t" || s[i] === "\n" || s[i] === "\r")) i++;
    return i;
  }

  string(begin: number): [string, number] {
    // begin: index just after the opening quote.
    const s = this.s;
    let out = "";
    let i = begin;
    for (;;) {
      let j = i;
      while (j < s.length) {
        const c = s.charCodeAt(j);
        if (c === 0x22 || c === 0x5c || c < 0x20) break;
        j++;
      }
      if (j >= s.length) throw new Fail("Unterminated string starting at", begin - 1);
      out += s.slice(i, j);
      const term = s[j] as string;
      i = j + 1;
      if (term === '"') return [out, i];
      if (term !== "\\") throw new Fail("Invalid control character at", j);
      if (i >= s.length) throw new Fail("Unterminated string starting at", begin - 1);
      const esc = s[i] as string;
      if (esc !== "u") {
        const mapped = ESCAPES[esc];
        if (mapped === undefined || !Object.hasOwn(ESCAPES, esc)) {
          throw new Fail("Invalid \\escape", i - 1);
        }
        out += mapped;
        i += 1;
      } else {
        const hex = s.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Fail("Invalid \\uXXXX escape", i);
        out += String.fromCharCode(Number.parseInt(hex, 16));
        i += 5;
      }
    }
  }

  value(i: number): [unknown, number] {
    const s = this.s;
    const c = s[i];
    if (c === '"') return this.string(i + 1);
    if (c === "{") return this.object(i + 1);
    if (c === "[") return this.array(i + 1);
    if (c === "n" && s.startsWith("null", i)) return [null, i + 4];
    if (c === "t" && s.startsWith("true", i)) return [true, i + 4];
    if (c === "f" && s.startsWith("false", i)) return [false, i + 5];
    NUMBER.lastIndex = i;
    const m = c !== undefined ? NUMBER.exec(s) : null;
    if (m) return [Number(m[0]), i + m[0].length];
    if (c === "N" && s.startsWith("NaN", i)) return [Number.NaN, i + 3];
    if (c === "I" && s.startsWith("Infinity", i)) return [Number.POSITIVE_INFINITY, i + 8];
    if (c === "-" && s.startsWith("-Infinity", i)) return [Number.NEGATIVE_INFINITY, i + 9];
    throw new Fail("Expecting value", i);
  }

  object(start: number): [Record<string, unknown>, number] {
    const s = this.s;
    const out: Record<string, unknown> = {};
    let i = this.skip(start);
    if (s[i] === "}") return [out, i + 1];
    if (s[i] !== '"') throw new Fail("Expecting property name enclosed in double quotes", i);
    for (;;) {
      const [key, afterKey] = this.string(i + 1);
      i = this.skip(afterKey);
      if (s[i] !== ":") throw new Fail("Expecting ':' delimiter", i);
      i = this.skip(i + 1);
      const [val, afterVal] = this.value(i);
      setKey(out, key, val);
      i = this.skip(afterVal);
      const ch = s[i];
      if (ch === "}") return [out, i + 1];
      if (ch !== ",") throw new Fail("Expecting ',' delimiter", i);
      const comma = i;
      i = this.skip(i + 1);
      if (s[i] === "}") throw new Fail("Illegal trailing comma before end of object", comma);
      if (s[i] !== '"') throw new Fail("Expecting property name enclosed in double quotes", i);
    }
  }

  array(start: number): [unknown[], number] {
    const s = this.s;
    const out: unknown[] = [];
    let i = this.skip(start);
    if (s[i] === "]") return [out, i + 1];
    for (;;) {
      const [val, afterVal] = this.value(i);
      out.push(val);
      i = this.skip(afterVal);
      const ch = s[i];
      if (ch === "]") return [out, i + 1];
      if (ch !== ",") throw new Fail("Expecting ',' delimiter", i);
      const comma = i;
      i = this.skip(i + 1);
      if (s[i] === "]") throw new Fail("Illegal trailing comma before end of array", comma);
    }
  }
}

function toError(text: string, fail: Fail): PyJsonError {
  const before = text.slice(0, fail.pos);
  const pos = Array.from(before).length;
  const nl = before.lastIndexOf("\n");
  const lineno = before.split("\n").length;
  const colno = nl < 0 ? pos + 1 : Array.from(before.slice(nl + 1)).length + 1;
  return new PyJsonError(fail.msg, pos, lineno, colno);
}

export function pyJsonLoads(text: string): unknown {
  const scanner = new Scanner(text);
  try {
    if (text.startsWith("\ufeff")) {
      throw new Fail("Unexpected UTF-8 BOM (decode using utf-8-sig)", 0);
    }
    const [value, end] = scanner.value(scanner.skip(0));
    const rest = scanner.skip(end);
    if (rest !== text.length) throw new Fail("Extra data", rest);
    return value;
  } catch (error) {
    if (error instanceof Fail) throw toError(text, error);
    if (error instanceof RangeError) throw error;
    throw error;
  }
}
