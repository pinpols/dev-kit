/**
 * Python-compatible value helpers shared by the domain models and parsers.
 * Pure functions only: no I/O and no imports from models.ts (avoids a cycle).
 */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Dict = Record<string, any>;

export const SEVERITY_ORDER: Readonly<Record<string, number>> = {
  NONE: 0,
  INFO: 1,
  LOW: 2,
  MEDIUM: 3,
  HIGH: 4,
  CRITICAL: 5,
  UNKNOWN: 6,
};

export const RISK_ORDER: Readonly<Record<string, number>> = { ...SEVERITY_ORDER };

export function pyReprString(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of text) {
    const code = ch.codePointAt(0) as number;
    if (ch === "\\") out += "\\\\";
    else if (ch === quote) out += `\\${quote}`;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, "0")}`;
    else out += ch;
  }
  return out + quote;
}

/** Python repr() for the JSON-ish values that reach parsers and from_dict. */
export function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "string") return pyReprString(value);
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(", ")}]`;
  if (typeof value === "object") {
    const items = Object.entries(value as Dict).map(([k, v]) => `${pyReprString(k)}: ${pyRepr(v)}`);
    return `{${items.join(", ")}}`;
  }
  return String(value);
}

/** Python str(x) for the JSON-ish values that reach fromDict. */
export function pyStr(value: unknown): string {
  return typeof value === "string" ? value : pyRepr(value);
}

/** Python truthiness for JSON-ish values. */
export function pyTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0 || value === "") {
    return false;
  }
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

/** Python `str(data.get(key, default))`. */

export function severityFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = pyStrip(value).toUpperCase();
  if (["NONE", "SAFE", "CLEAN", "PASS", "OK"].includes(token)) return "NONE";
  if (["INFO", "INFORMATIONAL", "NOTE", "NOTICE"].includes(token)) return "INFO";
  if (token === "MODERATE") return "MEDIUM";
  if (token === "SEVERE") return "HIGH";
  if (token === "CRIT" || token === "BLOCKER") return "CRITICAL";
  if (Object.hasOwn(SEVERITY_ORDER, token)) return token;
  return "UNKNOWN";
}

// Python str.split()/strip() whitespace set.
export const PY_WS =
  "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const WS_RUN = new RegExp(`[${PY_WS}]+`, "u");
const WS_EDGE = new RegExp(`^[${PY_WS}]+|[${PY_WS}]+$`, "gu");

/** Python str.strip() with no arguments. */
export function pyStrip(text: string): string {
  return text.replace(WS_EDGE, "");
}

/** Python str.split() with no arguments. */
export function pySplit(text: string): string[] {
  return pyStrip(text) === "" ? [] : pyStrip(text).split(WS_RUN);
}

export function maxSeverity(values: Iterable<string>): string {
  let best = "NONE";
  for (const value of values) {
    const normalized = severityFrom(value) ?? "UNKNOWN";
    if ((SEVERITY_ORDER[normalized] as number) > (SEVERITY_ORDER[best] as number)) {
      best = normalized;
    }
  }
  return best;
}

/**
 * Stable per-finding identity.
 *
 * Deliberately excludes skill name, report order and severity. The content
 * hash ties the review to exact bytes.
 */
