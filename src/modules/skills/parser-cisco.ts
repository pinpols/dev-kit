/** Dedicated parser for Cisco Skill Scanner JSON artifacts. */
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
