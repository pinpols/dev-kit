import { expect, test } from "bun:test";
import { Completeness, RiskLevel, TaskStatus } from "../src/modules/skills/models.ts";
import { parseCisco, parseNvidia } from "../src/modules/skills/parsers.ts";
import { EXIT_CODES, enc, fixtureBytes, fixtureJson, parseFixture } from "./skills-helpers.ts";

test("repeated parse of same bytes is stable", () => {
  const first = parseFixture("nvidia", "nvidia_critical_partial.json").toDict();
  const second = parseFixture("nvidia", "nvidia_critical_partial.json").toDict();
  expect(first).toEqual(second);
});

test("cisco info is advisory not risk", () => {
  const result = parseFixture("cisco", "cisco_info.json");
  expect(result.status).toBe(TaskStatus.OK);
  expect(result.completeness).toBe(Completeness.COMPLETE);
  expect(result.riskLevel).toBe(RiskLevel.NONE);
  expect(result.findings.length).toBe(1);
  expect(result.advisoryFindings[0]?.rule_id).toBe("MANIFEST_MISSING_LICENSE");
  expect(result.riskFindings).toEqual([]);
  expect(result.engine_safe_flag).toBe(true);
});

test("cisco low plus info keeps risk and advisory separate", () => {
  const result = parseFixture("cisco", "cisco_low_info.json");
  expect(result.riskLevel).toBe(RiskLevel.LOW);
  expect(result.riskFindings.length).toBe(1);
  expect(result.advisoryFindings.length).toBe(1);
  expect(result.finding_max_severity).toBe("LOW");
});

test("cisco clean has no risk", () => {
  const result = parseFixture("cisco", "cisco_clean.json");
  expect(result.riskLevel).toBe(RiskLevel.NONE);
  expect(result.findings).toEqual([]);
  expect(result.completeness).toBe(Completeness.COMPLETE);
});

test("cisco truncated is parse error and unknown risk", () => {
  const result = parseFixture("cisco", "cisco_truncated.json");
  expect(result.status).toBe(TaskStatus.PARSE_ERROR);
  expect(result.completeness).toBe(Completeness.FAILED);
  expect(result.riskLevel).toBe(RiskLevel.UNKNOWN);
  expect(result.error).toContain("invalid JSON");
  expect(result.error).toBe(
    "invalid JSON at line 26 column 7: Expecting property name enclosed in double quotes",
  );
});

test("cisco exit one with report is completed but recorded", () => {
  const result = parseCisco(fixtureBytes("cisco_low_info.json"), 1, { content_hash: "hash" });
  expect(result.status).toBe(TaskStatus.OK);
  expect(result.exit_code).toBe(1);
  expect(result.completeness).toBe(Completeness.COMPLETE);
  expect(result.engine_warnings.some((w) => w.includes("退出码 1"))).toBe(true);
});

test("cisco config error is failed", () => {
  const result = parseCisco(fixtureBytes("cisco_info.json"), 2);
  expect(result.status).toBe(TaskStatus.CONFIG_ERROR);
  expect(result.completeness).toBe(Completeness.FAILED);
  expect(result.riskLevel).toBe(RiskLevel.UNKNOWN);
});

test("cisco missing required field is schema mismatch", () => {
  const result = parseCisco(enc({ findings: [] }), 0);
  expect(result.status).toBe(TaskStatus.SCHEMA_MISMATCH);
  expect(result.error).toContain("skill_name");
});

test("cisco multi skill report is schema mismatch", () => {
  const result = parseCisco(enc({ scan_results: [{ findings: [] }, { findings: [] }] }), 0);
  expect(result.status).toBe(TaskStatus.SCHEMA_MISMATCH);
  expect(result.error).toContain("multi-skill");
});

test("cisco unknown severity degrades completeness", () => {
  const payload = {
    skill_name: "x",
    is_safe: true,
    max_severity: "SAFE",
    findings_count: 1,
    findings: [{ rule_id: "R1", category: "x", severity: "SOMETHING_NEW", title: "new rule" }],
  };
  const result = parseCisco(enc(payload), 0);
  expect(result.findings[0]?.normalizedSeverity).toBe("UNKNOWN");
  expect(result.completeness).toBe(Completeness.PARTIAL);
  expect(result.riskLevel).toBe(RiskLevel.UNKNOWN);
  expect(result.findings[0]?.disposition).toBe("UNKNOWN");
  expect(result.engine_warnings).toContain("Cisco 规则 R1 返回未知严重度 'SOMETHING_NEW'");
});

test("cisco count mismatch is recorded", () => {
  const payload = fixtureJson("cisco_info.json");
  payload.findings_count = 99;
  const result = parseCisco(enc(payload), 0);
  expect(result.engine_warnings.some((w) => w.includes("findings_count=99"))).toBe(true);
});

test("nvidia exit one valid report is high risk not failure", () => {
  const result = parseFixture("nvidia", "nvidia_critical_partial.json");
  expect(result.exit_code).toBe(EXIT_CODES["nvidia_critical_partial.json"] as number);
  expect(result.exit_code).toBe(1);
  expect(result.status).toBe(TaskStatus.OK);
  expect(result.completeness).toBe(Completeness.PARTIAL);
  expect(result.riskLevel).toBe(RiskLevel.CRITICAL);
  expect(result.risk_score).toBe(100);
  expect(result.recommendation).toBe("DO_NOT_INSTALL");
  expect(result.issue_max_severity).toBe("HIGH");
  expect(result.finding_max_severity).toBe("HIGH");
  expect(result.findings.length).toBe(8);
  expect(result.completeness_detail).toContain("覆盖不完整");
});

test("nvidia medium score can contain high findings", () => {
  const result = parseFixture("nvidia", "nvidia_medium_high.json");
  expect(result.riskLevel).toBe(RiskLevel.MEDIUM);
  expect(result.risk_score).toBe(26);
  expect(result.finding_max_severity).toBe("HIGH");
  expect(result.completeness).toBe(Completeness.COMPLETE);
});

test("nvidia low score with high finding keeps band", () => {
  const result = parseFixture("nvidia", "nvidia_low_high.json");
  expect(result.riskLevel).toBe(RiskLevel.LOW);
  expect(result.risk_score).toBe(13);
  expect(result.recommendation).toBe("SAFE");
  expect(result.finding_max_severity).toBe("HIGH");
});

test("nvidia clean is none despite low band", () => {
  const result = parseFixture("nvidia", "nvidia_clean.json");
  expect(result.riskLevel).toBe(RiskLevel.NONE);
  expect(result.risk_score).toBe(0);
  expect(result.findings).toEqual([]);
});

test("nvidia execution failed is exit error", () => {
  const payload = fixtureJson("nvidia_clean.json");
  payload.execution_successful = false;
  const result = parseNvidia(enc(payload), 1);
  expect(result.status).toBe(TaskStatus.EXIT_ERROR);
  expect(result.completeness).toBe(Completeness.FAILED);
  expect(result.riskLevel).toBe(RiskLevel.UNKNOWN);
});

test("nvidia missing risk assessment is schema mismatch", () => {
  const payload = fixtureJson("nvidia_clean.json");
  delete payload.risk_assessment;
  const result = parseNvidia(enc(payload), 0);
  expect(result.status).toBe(TaskStatus.SCHEMA_MISMATCH);
  expect(result.error).toContain("risk_assessment");
});

test("nvidia unknown severity degrades completeness", () => {
  const payload = fixtureJson("nvidia_medium_high.json");
  payload.issues[0].severity = "BRAND_NEW_LEVEL";
  const result = parseNvidia(enc(payload), 0);
  expect(result.findings[0]?.normalizedSeverity).toBe("UNKNOWN");
  expect(result.completeness).toBe(Completeness.PARTIAL);
});

test("nvidia suppressed count mismatch is recorded", () => {
  const payload = fixtureJson("nvidia_clean.json");
  payload.suppressed_count = 3;
  const result = parseNvidia(enc(payload), 0);
  expect(result.engine_warnings.some((w) => w.includes("suppressed_count=3"))).toBe(true);
});

test("nvidia missing completeness is partial", () => {
  const payload = fixtureJson("nvidia_clean.json");
  delete payload.analysis_completeness;
  const result = parseNvidia(enc(payload), 0);
  expect(result.completeness).toBe(Completeness.PARTIAL);
  expect(result.completeness_detail).toContain("analysis_completeness");
});

test("nvidia exit two is execution error", () => {
  const result = parseNvidia(fixtureBytes("nvidia_clean.json"), 2);
  expect(result.status).toBe(TaskStatus.EXIT_ERROR);
  expect(result.completeness).toBe(Completeness.FAILED);
  expect(result.riskLevel).toBe(RiskLevel.UNKNOWN);
});

test("decode errors mirror Python messages", () => {
  const bad = parseCisco(new Uint8Array([0x7b, 0xff]), 0);
  expect(bad.error).toBe(
    "artifact is not valid UTF-8: 'utf-8' codec can't decode byte 0xff in position 1: invalid start byte",
  );
  expect(parseCisco(new Uint8Array(), 0).error).toBe("empty artifact");
  expect(parseCisco(new TextEncoder().encode("[1]"), 0).error).toBe(
    "top-level JSON must be an object, got list",
  );
  expect(parseCisco(new TextEncoder().encode('{"a":1,}'), 0).error).toBe(
    "invalid JSON at line 1 column 7: Illegal trailing comma before end of object",
  );
});
