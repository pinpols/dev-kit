/** A command owns its result; the outer dispatcher owns output and exit. */

/** Only throw with fixed, safe-to-display messages. */
export class UsageError extends Error {}

export type Display = string | (() => string);

export interface Result {
  data: unknown;
  display: Display;
  code: number;
  error: string;
}

export function result(data: unknown, display: Display = "", code = 0): Result {
  return { data, display, code, error: "" };
}

export function failure(code: number, message: string): Result {
  return {
    data: { schema_version: "1.0", error: message, code },
    display: "",
    code,
    error: message,
  };
}

/** Python's str.isprintable() for the characters we care about. */
export function printable(text: string): string {
  let out = "";
  for (const ch of text) {
    if (ch === "\n" || ch === "\t") out += ch;
    else if (/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u.test(ch)) continue;
    else if (/\p{Z}/u.test(ch) && ch !== " ") continue;
    else out += ch;
  }
  return out;
}

/** JSON like Python's json.dumps(ensure_ascii=False, indent=2, default=str). */
export function toJson(data: unknown): string {
  return JSON.stringify(data, (_k, v) => (v === undefined ? null : v), 2);
}
