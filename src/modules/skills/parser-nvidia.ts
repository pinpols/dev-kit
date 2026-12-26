/** Dedicated parser for NVIDIA SkillSpector JSON artifacts. */
import {
  Completeness,
  type Dict,
  type EngineResult,
  type Finding,
  maxSeverity,
  pyRepr,
  pyStr,
  pyTruthy,
  severityFrom,
  TaskStatus,
} from "./models.ts";
import {
  baseResult,
  cleanText,
  decode,
  get,
  isDict,
  makeFinding,
  markParseFailure,
  type ParseOptions,
  pyOr,
} from "./parsers-common.ts";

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
