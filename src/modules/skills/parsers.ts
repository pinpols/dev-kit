/**
 * Dedicated parsers for the two supported scanners (port of parsers.py).
 *
 * Each parser reads bytes plus the real exit code. It never invents findings,
 * never maps an unknown severity to NONE, and keeps parse errors auditable.
 */
import {
  Completeness,
  type Dict,
  EngineResult,
  Finding,
  maxSeverity,
  pyRepr,
  pyStr,
  pyTruthy,
  severityFrom,
  TaskStatus,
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

const isDict = (v: unknown): v is Dict => typeof v === "object" && v !== null && !Array.isArray(v);

/** dict.get(key) -> None when missing. */
function get(obj: Dict, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : null;
}

/** Python `a or b or c` over JSON values; returns the first truthy, else last. */
function pyOr(...values: unknown[]): unknown {
  for (const v of values) if (pyTruthy(v)) return v;
  return values[values.length - 1];
}

function decode(raw: Uint8Array): [Dict | null, string] {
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

function markParseFailure(result: EngineResult, message: string, status: TaskStatus): EngineResult {
  result.status = status;
  result.completeness = Completeness.FAILED;
  result.completeness_detail = message;
  result.error = message;
  return result;
}

interface FindingArgs {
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

function makeFinding(a: FindingArgs): Finding {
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

function baseResult(
  engine: string,
  displayName: string,
  opts: ParseOptions,
  exitCode: number | null,
) {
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

// ---------------------------------------------------------------------------
// Cisco
// ---------------------------------------------------------------------------

export function parseCisco(
  raw: Uint8Array,
  exitCode: number | null,
  opts: ParseOptions = {},
): EngineResult {
  const evidencePath = opts.evidence_path ?? "";
  const result = baseResult("cisco", "Cisco Skill Scanner", opts, exitCode);
  const [decoded, error] = decode(raw);
  if (decoded === null) return markParseFailure(result, error, TaskStatus.PARSE_ERROR);
  let data: Dict = decoded;

  // A scan-all report may be passed by mistake. Only accept a single,
  // unambiguous result; otherwise degrade instead of guessing.
  if (Object.hasOwn(data, "scan_results")) {
    const results = get(data, "scan_results");
    if (!Array.isArray(results) || results.length !== 1 || !isDict(results[0])) {
      return markParseFailure(
        result,
        "received a multi-skill Cisco report where one skill result was required",
        TaskStatus.SCHEMA_MISMATCH,
      );
    }
    data = results[0];
  }

  const required = ["skill_name", "is_safe", "max_severity", "findings"];
  const missing = required.filter((key) => !Object.hasOwn(data, key));
  if (missing.length) {
    return markParseFailure(
      result,
      `Cisco JSON missing required field(s): ${missing.join(", ")}`,
      TaskStatus.SCHEMA_MISMATCH,
    );
  }
  const rawFindings = get(data, "findings");
  if (!Array.isArray(rawFindings)) {
    return markParseFailure(
      result,
      "Cisco findings field is not a list",
      TaskStatus.SCHEMA_MISMATCH,
    );
  }
  if (exitCode === 2) {
    return markParseFailure(
      result,
      "Cisco scanner configuration error (exit 2)",
      TaskStatus.CONFIG_ERROR,
    );
  }
  if (exitCode === 130) {
    return markParseFailure(result, "Cisco scan interrupted", TaskStatus.INTERRUPTED);
  }
  if (exitCode !== 0 && exitCode !== 1 && exitCode !== null) {
    return markParseFailure(
      result,
      `unexpected Cisco exit code ${exitCode} with a parseable report`,
      TaskStatus.EXIT_ERROR,
    );
  }

  result.engine_safe_flag = pyTruthy(get(data, "is_safe"));
  result.engine_summary_severity = severityFrom(get(data, "max_severity")) || "UNKNOWN";
  const declaredCount = get(data, "findings_count");
  if (Number.isInteger(declaredCount) && declaredCount !== rawFindings.length) {
    result.engine_warnings.push(
      `findings_count=${declaredCount} 与 findings 数组长度 ${rawFindings.length} 不一致`,
    );
  }

  const findings: Finding[] = [];
  for (const item of rawFindings) {
    if (!isDict(item)) {
      result.engine_warnings.push("Cisco findings 中存在非对象条目，已跳过并降低完整性");
      result.completeness = Completeness.PARTIAL;
      continue;
    }
    let severity = severityFrom(get(item, "severity"));
    if (severity === null || severity === "UNKNOWN") {
      const ruleId = Object.hasOwn(item, "rule_id") ? item.rule_id : "?";
      result.engine_warnings.push(
        `Cisco 规则 ${pyStr(ruleId)} 返回未知严重度 ${pyRepr(get(item, "severity"))}`,
      );
      severity = "UNKNOWN";
      result.completeness = Completeness.PARTIAL;
    }
    const meta = get(item, "metadata");
    findings.push(
      makeFinding({
        engine: "cisco",
        rule_id: pyStr(pyOr(get(item, "rule_id"), get(item, "id"), "")),
        category: pyStr(pyOr(get(item, "category"), "unknown")),
        severity,
        title: pyStr(pyOr(get(item, "title"), get(item, "description"), get(item, "rule_id"), "")),
        description: pyStr(pyOr(get(item, "description"), "")),
        file: pyStr(pyOr(get(item, "file_path"), "")),
        line: get(item, "line_number"),
        snippet: pyStr(pyOr(get(item, "snippet"), "")),
        remediation: pyStr(pyOr(get(item, "remediation"), "")),
        analyzer: pyStr(pyOr(get(item, "analyzer"), "")),
        evidence_ref: evidencePath,
        metadata: {
          engine_finding_id: get(item, "id"),
          engine_rule_id: get(item, "rule_id"),
          engine_metadata: isDict(meta) ? meta : {},
        },
      }),
    );
  }
  result.findings = findings;

  const suppressed = get(data, "suppressed_findings");
  for (const item of pyTruthy(suppressed) ? (suppressed as unknown[]) : []) {
    if (!isDict(item)) continue;
    result.suppressed.push(
      makeFinding({
        engine: "cisco",
        rule_id: pyStr(pyOr(get(item, "rule_id"), get(item, "id"), "")),
        category: pyStr(pyOr(get(item, "category"), "unknown")),
        severity: severityFrom(get(item, "severity")) || "UNKNOWN",
        title: pyStr(pyOr(get(item, "title"), get(item, "description"), "")),
        file: pyStr(pyOr(get(item, "file_path"), "")),
        line: get(item, "line_number"),
        snippet: pyStr(pyOr(get(item, "snippet"), "")),
        evidence_ref: evidencePath,
        metadata: { suppressed: true },
      }),
    );
  }

  const analyzersFailed = get(data, "analyzers_failed");
  if (Array.isArray(analyzersFailed) && analyzersFailed.length) {
    result.engine_warnings.push(`Cisco 自述 ${analyzersFailed.length} 个分析器失败`);
    result.completeness = Completeness.PARTIAL;
    result.completeness_detail = `分析器失败: ${analyzersFailed
      .slice(0, 10)
      .map((x) => (isDict(x) ? pyStr(Object.hasOwn(x, "analyzer") ? x.analyzer : x) : pyStr(x)))
      .join(", ")}`;
  }

  if (exitCode === 1) {
    // DevKit never passes --fail-on-* flags. A parseable report plus exit 1 is
    // a completed scan with an explicit exit record; analyzer failures or
    // unknown severities above still keep PARTIAL.
    result.status = TaskStatus.OK;
    result.engine_warnings.push(
      "Cisco 退出码 1 且存在可解析报告；DevKit 未启用 gate，按完成处理并保留 exit=1",
    );
    if (result.completeness === Completeness.NOT_RUN) result.completeness = Completeness.COMPLETE;
    result.completeness_detail = result.completeness_detail || "退出码 1；需人工核对原始日志";
  } else {
    result.status = TaskStatus.OK;
    if (result.completeness === Completeness.NOT_RUN) result.completeness = Completeness.COMPLETE;
  }

  result.finding_max_severity = maxSeverity(findings.map((f) => f.severity));
  const sm = get(data, "scan_metadata");
  const scanMeta: Dict = isDict(sm) ? sm : {};
  result.raw_meta = {
    policy_name: get(scanMeta, "policy_name"),
    policy_version: get(scanMeta, "policy_version"),
    policy_fingerprint_sha256: get(scanMeta, "policy_fingerprint_sha256"),
    analyzers_used: pyOr(get(data, "analyzers_used"), []),
    analyzers_failed: pyOr(analyzersFailed, []),
    timestamp: get(data, "timestamp"),
    skill_name: get(data, "skill_name"),
    stderr: cleanText(opts.stderr ?? "", 500),
  };
  return result;
}

// ---------------------------------------------------------------------------
// NVIDIA
// ---------------------------------------------------------------------------

export function parseNvidia(
  raw: Uint8Array,
  exitCode: number | null,
  opts: ParseOptions = {},
): EngineResult {
  const evidencePath = opts.evidence_path ?? "";
  const result = baseResult("nvidia", "NVIDIA SkillSpector", opts, exitCode);
  const [data, error] = decode(raw);
  if (data === null) return markParseFailure(result, error, TaskStatus.PARSE_ERROR);

  const missing = ["skill", "risk_assessment", "issues"].filter((key) => !Object.hasOwn(data, key));
  if (missing.length) {
    return markParseFailure(
      result,
      `NVIDIA JSON missing required field(s): ${missing.join(", ")}`,
      TaskStatus.SCHEMA_MISMATCH,
    );
  }
  const risk = get(data, "risk_assessment");
  if (!isDict(risk)) {
    return markParseFailure(
      result,
      "NVIDIA risk_assessment is not an object",
      TaskStatus.SCHEMA_MISMATCH,
    );
  }
  const issues = get(data, "issues");
  if (!Array.isArray(issues)) {
    return markParseFailure(
      result,
      "NVIDIA issues field is not a list",
      TaskStatus.SCHEMA_MISMATCH,
    );
  }

  const executionSuccessful = Object.hasOwn(data, "execution_successful")
    ? data.execution_successful
    : true;
  if (executionSuccessful === false) {
    return markParseFailure(
      result,
      "NVIDIA execution_successful=false; scan did not complete",
      TaskStatus.EXIT_ERROR,
    );
  }
  if (exitCode === 2) {
    return markParseFailure(
      result,
      "NVIDIA scanner execution/configuration error (exit 2)",
      TaskStatus.EXIT_ERROR,
    );
  }
  if (exitCode === 130) {
    return markParseFailure(result, "NVIDIA scan interrupted", TaskStatus.INTERRUPTED);
  }
  if (exitCode !== 0 && exitCode !== 1 && exitCode !== null) {
    return markParseFailure(
      result,
      `unexpected NVIDIA exit code ${exitCode} with a parseable report`,
      TaskStatus.EXIT_ERROR,
    );
  }

  const score = get(risk, "score");
  result.risk_score = Number.isInteger(score) ? (score as number) : null;
  result.engine_summary_severity = severityFrom(get(risk, "severity")) || "UNKNOWN";
  result.recommendation = cleanText(get(risk, "recommendation"), 100) || null;
  result.issue_max_severity = severityFrom(get(risk, "max_issue_severity")) || "UNKNOWN";

  const completeness = get(data, "analysis_completeness");
  const detailParts: string[] = [];
  if (!isDict(completeness)) {
    result.completeness = Completeness.PARTIAL;
    detailParts.push("analysis_completeness 缺失");
  } else {
    const isComplete = get(completeness, "is_complete");
    const statusText = pyStr(pyOr(get(completeness, "status"), ""));
    const coverage = get(completeness, "coverage_percent");
    if (isComplete === false || statusText === "partial" || statusText === "incomplete") {
      result.completeness = Completeness.PARTIAL;
      detailParts.push(
        `NVIDIA 自述覆盖不完整: status=${statusText || "?"}, coverage=${pyStr(coverage)}%`,
      );
    } else if (typeof coverage === "number" && coverage < 100) {
      result.completeness = Completeness.PARTIAL;
      detailParts.push(`覆盖率 ${coverage}% < 100%`);
    }
    if (get(completeness, "execution_successful") === false) {
      result.completeness = Completeness.FAILED;
      detailParts.push("analysis_completeness.execution_successful=false");
    }
    const partial = get(completeness, "partially_inspected_files");
    const uninspected = get(completeness, "entirely_uninspected_files");
    if (pyTruthy(partial) || pyTruthy(uninspected)) {
      detailParts.push(
        `部分检查 ${pyStr(pyOr(partial, 0))} 个文件，未检查 ${pyStr(pyOr(uninspected, 0))} 个文件`,
      );
    }
    const ledger = get(completeness, "ledger_exceptions");
    if (Array.isArray(ledger) && ledger.length) {
      const fatal = ledger.filter((x) => isDict(x) && pyTruthy(get(x, "fatal")));
      detailParts.push(`ledger 例外 ${ledger.length} 条`);
      if (fatal.length) {
        result.completeness = Completeness.PARTIAL;
        detailParts.push(`其中致命例外 ${fatal.length} 条`);
      }
    }
  }

  const findings: Finding[] = [];
  for (const item of issues) {
    if (!isDict(item)) {
      result.engine_warnings.push("NVIDIA issues 中存在非对象条目，已跳过并降低完整性");
      result.completeness = Completeness.PARTIAL;
      continue;
    }
    let severity = severityFrom(get(item, "severity"));
    if (severity === null || severity === "UNKNOWN") {
      const id = Object.hasOwn(item, "id") ? item.id : "?";
      result.engine_warnings.push(
        `NVIDIA 规则 ${pyStr(id)} 返回未知严重度 ${pyRepr(get(item, "severity"))}`,
      );
      severity = "UNKNOWN";
      result.completeness = Completeness.PARTIAL;
    }
    const loc = get(item, "location");
    const location: Dict = isDict(loc) ? loc : {};
    const confidence = get(item, "confidence");
    const tags = get(item, "tags");
    const occurrences = get(item, "occurrences");
    findings.push(
      makeFinding({
        engine: "nvidia",
        rule_id: pyStr(pyOr(get(item, "id"), get(item, "rule_id"), "")),
        category: pyStr(pyOr(get(item, "category"), "unknown")),
        severity,
        title: pyStr(pyOr(get(item, "pattern"), get(item, "category"), get(item, "id"), "")),
        description: pyStr(pyOr(get(item, "explanation"), "")),
        file: pyStr(pyOr(get(location, "file"), "")),
        line: get(location, "start_line"),
        snippet: pyStr(pyOr(get(item, "finding"), get(item, "code_snippet"), "")),
        remediation: pyStr(pyOr(get(item, "remediation"), "")),
        confidence: typeof confidence === "number" ? confidence : null,
        evidence_ref: evidencePath,
        metadata: {
          engine_finding_id: get(item, "finding_id"),
          engine_rule_id: get(item, "id"),
          surface: get(item, "surface"),
          tags: Array.isArray(tags) ? tags : [],
          match_fingerprint: get(item, "match_fingerprint"),
          occurrences: Array.isArray(occurrences) ? occurrences : [],
        },
      }),
    );
  }
  result.findings = findings;

  const suppressedRaw = get(data, "suppressed");
  const suppressedList = pyTruthy(suppressedRaw) ? (suppressedRaw as unknown[]) : [];
  for (const item of suppressedList) {
    if (!isDict(item)) continue;
    const loc = get(item, "location");
    const location: Dict = isDict(loc) ? loc : {};
    result.suppressed.push(
      makeFinding({
        engine: "nvidia",
        rule_id: pyStr(pyOr(get(item, "id"), get(item, "rule_id"), "")),
        category: pyStr(pyOr(get(item, "category"), "unknown")),
        severity: severityFrom(get(item, "severity")) || "UNKNOWN",
        title: pyStr(pyOr(get(item, "pattern"), get(item, "category"), "")),
        file: pyStr(pyOr(get(location, "file"), "")),
        line: get(location, "start_line"),
        snippet: pyStr(pyOr(get(item, "finding"), "")),
        evidence_ref: evidencePath,
        metadata: { suppressed: true },
      }),
    );
  }
  const suppressedCount = get(data, "suppressed_count");
  const suppressedLen = (pyTruthy(suppressedRaw) ? (suppressedRaw as unknown[]) : []).length;
  if (Number.isInteger(suppressedCount) && suppressedCount !== suppressedLen) {
    result.engine_warnings.push(
      `suppressed_count=${suppressedCount} 与 suppressed 数组长度 ${suppressedLen} 不一致`,
    );
  }

  if (result.completeness === Completeness.NOT_RUN) result.completeness = Completeness.COMPLETE;
  result.completeness_detail = detailParts.join("；");

  // With the default command NVIDIA uses exit 1 for risk_score > 50: a
  // completed scan with a high-risk result, not a crash.
  result.status = result.completeness !== Completeness.FAILED ? TaskStatus.OK : TaskStatus.PARTIAL;
  if (exitCode === 1) {
    result.engine_warnings.push(
      "NVIDIA 退出码 1，报告可解析且 execution_successful=true；按完成但高风险处理",
    );
  }

  result.finding_max_severity = maxSeverity(findings.map((f) => f.severity));
  const md = get(data, "metadata");
  const metadata: Dict = isDict(md) ? md : {};
  const skill = get(data, "skill");
  result.raw_meta = {
    skillspector_version: get(metadata, "skillspector_version"),
    llm_requested: get(metadata, "llm_requested"),
    llm_available: get(metadata, "llm_available"),
    meta_analysis_applied: get(metadata, "meta_analysis_applied"),
    filtering_mode: get(metadata, "filtering_mode"),
    analysis_status: isDict(completeness) ? get(completeness, "status") : null,
    coverage_percent: isDict(completeness) ? get(completeness, "coverage_percent") : null,
    timestamp: isDict(skill) ? get(skill, "scanned_at") : null,
    stderr: cleanText(opts.stderr ?? "", 500),
  };
  return result;
}
