/** A command owns its result; the outer dispatcher owns output and exit. */

export interface ParseDiagnostic {
  kind: "invalid_value" | "missing" | "conflict" | "unknown";
  option?: string;
  expected?: string;
  suggestion?: string;
}

/** Only throw with fixed, safe-to-display messages. */
export class UsageError extends Error {
  readonly diagnostic?: ParseDiagnostic;
  constructor(message: string, diagnostic?: ParseDiagnostic) {
    super(message);
    this.diagnostic = diagnostic;
  }
}

export type Display = string | (() => string);

export interface ReportArtifact {
  path: string;
  format: string;
}

export interface Result {
  data: unknown;
  display: Display;
  code: number;
  error: string;
  reports?: ReportArtifact[];
}

export function result(
  data: unknown,
  display: Display = "",
  code = 0,
  reports?: ReportArtifact[],
): Result {
  return reports && reports.length > 0
    ? { data, display, code, error: "", reports }
    : { data, display, code, error: "" };
}

export function failure(code: number, message: string): Result {
  return {
    data: { schema_version: "1.0", error: message, code },
    display: "",
    code,
    error: message,
  };
}

/**
 * Strip unsafe control characters while preserving `\n`, `\t`, valid CSI SGR
 * color sequences (`\x1b[...m`), and OSC 8 hyperlinks (`\x1b]8;;...\x07`).
 */
export function printable(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; ) {
    if (text.charCodeAt(i) === 0x1b && text[i + 1] === "[") {
      let j = i + 2;
      while (j < text.length && /[0-9;]/.test(text[j]!)) j++;
      if (j < text.length && text[j] === "m") {
        out += text.slice(i, j + 1);
        i = j + 1;
        continue;
      }
    }
    if (text.charCodeAt(i) === 0x1b && text.startsWith("]8;;", i + 1)) {
      const end = text.indexOf("\x07", i + 5);
      if (end > i) {
        out += text.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    i += ch.length;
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
