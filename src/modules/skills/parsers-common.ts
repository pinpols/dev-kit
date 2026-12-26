/**
 * Shared decoding, sanitization, and Finding/EngineResult construction helpers
 * used by the per-scanner parsers (`parser-cisco.ts`, `parser-nvidia.ts`).
 */
import {
  Completeness,
  type Dict,
  EngineResult,
  Finding,
  pyStr,
  pyTruthy,
  type TaskStatus,
} from "./models.ts";
import { PyJsonError, pyJsonLoads } from "./pyjson.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: mirrors the Python patterns
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: mirrors the Python patterns
const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

export function cleanText(value: unknown, limit = 2000): string {
  if (value === null || value === undefined) return "";
  let text = pyStr(value);
  text = text.replace(ANSI_RE, "").replace(CONTROL_RE, "");
  text = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (text.length > limit) {
    const chars = Array.from(text);
    if (chars.length > limit) return `${chars.slice(0, limit - 1).join("")}…`;
  }
  return text;
}

/** Python bytes.decode("utf-8") error text, or null when valid. */
function utf8Error(raw: Uint8Array): string | null {
  const n = raw.length;
  const fail = (start: number, end: number, reason: string) => {
    const where =
      end - start === 1
        ? `byte 0x${(raw[start] as number).toString(16).padStart(2, "0")} in position ${start}`
        : `bytes in position ${start}-${end - 1}`;
    return `'utf-8' codec can't decode ${where}: ${reason}`;
  };
  let i = 0;
  while (i < n) {
    const b = raw[i] as number;
    if (b < 0x80) {
      i++;
      continue;
    }
    let need: number;
    let lo = 0x80;
    let hi = 0xbf;
    if (b >= 0xc2 && b <= 0xdf) need = 1;
    else if (b >= 0xe0 && b <= 0xef) {
      need = 2;
      if (b === 0xe0) lo = 0xa0;
      if (b === 0xed) hi = 0x9f;
    } else if (b >= 0xf0 && b <= 0xf4) {
      need = 3;
      if (b === 0xf0) lo = 0x90;
      if (b === 0xf4) hi = 0x8f;
    } else return fail(i, i + 1, "invalid start byte");
    for (let k = 1; k <= need; k++) {
      if (i + k >= n) return fail(i, n, "unexpected end of data");
      const c = raw[i + k] as number;
      const ok = k === 1 ? c >= lo && c <= hi : c >= 0x80 && c <= 0xbf;
      if (!ok) return fail(i, i + k, "invalid continuation byte");
    }
    i += need + 1;
  }
  return null;
}

function pyTypeName(value: unknown): string {
  if (value === null || value === undefined) return "NoneType";
  if (Array.isArray(value)) return "list";
  if (typeof value === "string") return "str";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "number") return Number.isInteger(value) ? "int" : "float";
  return "dict";
}

export const isDict = (v: unknown): v is Dict =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** dict.get(key) -> None when missing. */
export function get(obj: Dict, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : null;
}

/** Python `a or b or c` over JSON values; returns the first truthy, else last. */
export function pyOr(...values: unknown[]): unknown {
  for (const v of values) if (pyTruthy(v)) return v;
  return values[values.length - 1];
}

export function decode(raw: Uint8Array): [Dict | null, string] {
  if (raw.length === 0) return [null, "empty artifact"];
  const bad = utf8Error(raw);
  if (bad !== null) return [null, `artifact is not valid UTF-8: ${bad}`];
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
  let data: unknown;
  try {
    data = pyJsonLoads(text);
  } catch (error) {
    if (error instanceof PyJsonError) {
      return [null, `invalid JSON at line ${error.lineno} column ${error.colno}: ${error.msg}`];
    }
    throw error;
  }
  if (!isDict(data)) {
    return [null, `top-level JSON must be an object, got ${pyTypeName(data)}`];
  }
  return [data, ""];
}

export function markParseFailure(
  result: EngineResult,
  message: string,
  status: TaskStatus,
): EngineResult {
  result.status = status;
  result.completeness = Completeness.FAILED;
  result.completeness_detail = message;
  result.error = message;
  return result;
}

export interface FindingArgs {
  engine: string;
  rule_id: string;
  category: string;
  severity: string;
  title: string;
  description?: string;
  file?: string;
  line?: unknown;
  snippet?: string;
  remediation?: string;
  confidence?: number | null;
  analyzer?: string;
  evidence_ref?: string;
  metadata?: Dict;
}

export function makeFinding(a: FindingArgs): Finding {
  return new Finding({
    engine: a.engine,
    rule_id: cleanText(a.rule_id, 200) || "UNKNOWN_RULE",
    category: cleanText(a.category, 200) || "unknown",
    severity: a.severity || "UNKNOWN",
    title: cleanText(a.title, 500) || "（引擎未提供标题）",
    description: cleanText(a.description ?? "", 2000),
    file: cleanText(a.file ?? "", 500),
    line: Number.isInteger(a.line) ? (a.line as number) : null,
    snippet: cleanText(a.snippet ?? "", 1000),
    remediation: cleanText(a.remediation ?? "", 2000),
    confidence: a.confidence ?? null,
    analyzer: cleanText(a.analyzer ?? "", 100),
    evidence_ref: a.evidence_ref ?? "",
    metadata: a.metadata ?? {},
  });
}

export interface ParseOptions {
  engine_version?: string;
  rules_fingerprint?: string;
  evidence_path?: string;
  evidence_sha256?: string;
  command?: string[] | null;
  scan_depth?: Dict | null;
  content_hash?: string | null;
  stderr?: string;
}

export function baseResult(
  engine: string,
  displayName: string,
  opts: ParseOptions,
  exitCode: number | null,
): EngineResult {
  return new EngineResult({
    engine,
    display_name: displayName,
    engine_version: opts.engine_version ?? "UNKNOWN",
    rules_fingerprint: opts.rules_fingerprint ?? "UNKNOWN",
    exit_code: exitCode,
    evidence_path: opts.evidence_path ?? "",
    evidence_sha256: opts.evidence_sha256 ?? "",
    command: [...(opts.command ?? [])],
    scan_depth: { ...(opts.scan_depth ?? {}) },
  });
}
