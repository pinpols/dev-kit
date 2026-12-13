import { expect, test } from "bun:test";
import {
  Completeness,
  EngineResult,
  type EngineResultInit,
  Finding,
  findingFingerprint,
  ImpactAssessment,
  pySplit,
  ReviewStatus,
  RiskLevel,
  SkillAudit,
  SourceAssessment,
  SourceStatus,
  TaskStatus,
  Verdict,
} from "../src/modules/skills/models.ts";
import { parseCisco, parseNvidia } from "../src/modules/skills/parsers.ts";
import { fixtureBytes } from "./skills-helpers.ts";

function engine(name: string, findings: Finding[], kwargs: Partial<EngineResultInit> = {}) {
  const result = new EngineResult({
    engine: name,
    display_name: name,
    status: TaskStatus.OK,
    completeness: Completeness.COMPLETE,
    findings,
    ...kwargs,
  });
  for (const f of findings) f.ensureFingerprint("content");
  return result;
}

function finding(severity: string, rule = "R1", line = 1): Finding {
  return new Finding({
    engine: "cisco",
    rule_id: rule,
    category: "test",
    severity,
    title: "title",
    file: "SKILL.md",
    line,
    snippet: "match",
  });
}

function skill(engines: Record<string, EngineResult>, kwargs: Partial<SkillAudit> = {}) {
  return new SkillAudit({
    asset_id: "asset",
    name: "demo",
    path: "/tmp/demo",
    content_hash: "content",
    agents: ["A"],
    aliases: ["/tmp/demo"],
    categories: ["用户目录候选"],
    source: new SourceAssessment({ status: SourceStatus.VERIFIED_LOCAL }),
    impact: new ImpactAssessment(),
    engines,
    ...kwargs,
  });
}

test("info only is advisory not risk", () => {
  const audit = skill({ cisco: engine("cisco", [finding("INFO")]) });
  expect(audit.riskLevel).toBe(RiskLevel.NONE);
  expect(audit.advisoryCount).toBe(1);
  expect(audit.unreviewedCount).toBe(0);
  expect(audit.verdict).toBe(Verdict.ADVISORY_ONLY);
  expect(audit.reviewRequired).toBe(false);
});

test("clean both engines is no risk reported", () => {
  const audit = skill({
    cisco: engine("cisco", []),
    nvidia: engine("nvidia", [], { risk_score: 0, completeness: Completeness.COMPLETE }),
  });
  expect(audit.riskLevel).toBe(RiskLevel.NONE);
  expect(audit.divergent).toBe(false);
  expect(audit.verdict).toBe(Verdict.NO_RISK_REPORTED);
});

test("dual engine divergence requires review not pass", () => {
  const cisco = parseCisco(fixtureBytes("cisco_clean.json"), 0, { content_hash: "content" });
  const nvidia = parseNvidia(fixtureBytes("nvidia_critical_partial.json"), 1, {
    content_hash: "content",
  });
  for (const item of [...cisco.findings, ...nvidia.findings]) item.ensureFingerprint("content");
  const audit = skill({ cisco, nvidia });
  expect(audit.divergent).toBe(true);
  expect(audit.reviewRequired).toBe(true);
  expect(audit.verdict).toBe(Verdict.REVIEW_REQUIRED);
  expect(audit.riskLevel).toBe(RiskLevel.CRITICAL);
  expect(audit.completeness).toBe(Completeness.PARTIAL);
});

test("parse failure is audit incomplete", () => {
  const failed = new EngineResult({
    engine: "cisco",
    display_name: "Cisco",
    status: TaskStatus.PARSE_ERROR,
    completeness: Completeness.FAILED,
  });
  const audit = skill({ cisco: failed });
  expect(audit.riskLevel).toBe(RiskLevel.UNKNOWN);
  expect(audit.completeness).toBe(Completeness.FAILED);
  expect(audit.verdict).toBe(Verdict.AUDIT_INCOMPLETE);
  expect(audit.reviewRequired).toBe(true);
});

test("false positive removes effective risk but keeps raw finding", () => {
  const result = engine("cisco", [finding("HIGH")]);
  (result.findings[0] as Finding).review_status = ReviewStatus.FALSE_POSITIVE;
  const audit = skill({ cisco: result });
  expect(audit.findings.length).toBe(1);
  expect(audit.riskFindings).toEqual([]);
  expect(audit.reviewRequired).toBe(false);
});

const fp = (o: Partial<Parameters<typeof findingFingerprint>[0]> = {}) =>
  findingFingerprint({
    engine: "cisco",
    rule_id: "R1",
    file: "SKILL.md",
    line: 3,
    match: "m",
    content_hash: "x",
    ...o,
  });

test("fingerprint stable across order and ignores severity", () => {
  expect(fp({ match: "a  b" })).toBe(fp({ match: "a b" }));
});

test("fingerprint changes with content rule file and line", () => {
  const base = fp();
  expect(base).not.toBe(fp({ content_hash: "y" }));
  expect(base).not.toBe(fp({ rule_id: "R2" }));
  expect(base).not.toBe(fp({ file: "other.md" }));
  expect(base).not.toBe(fp({ line: 4 }));
});

test("fingerprint equals Python json.dumps sha256", () => {
  // python: sha256(json.dumps({...}, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
  expect(
    findingFingerprint({
      engine: "cisco",
      rule_id: "R1",
      file: "a\\b.md",
      line: null,
      match: "中文  x\u00a0y\u3000z",
      content_hash: null,
    }),
  ).toBe("6887837d5ac40477f017398d791cbcb1a3b1e7ccbc3f5df19d2702e982522315");
});

test("pySplit matches Python str.split()", () => {
  expect(pySplit("  a\u0085b\u00a0c\ufeffd\x1ce  ")).toEqual(["a", "b", "c\ufeffd", "e"]);
});

test("shared impact raises review priority for medium", () => {
  const result = engine("nvidia", [finding("MEDIUM")], { engine_summary_severity: "MEDIUM" });
  const audit = skill(
    { nvidia: result },
    { impact: new ImpactAssessment({ shared: true, impacted_agents: ["A", "B"] }) },
  );
  expect(audit.reviewRequired).toBe(true);
  expect(audit.verdict).toBe(Verdict.REVIEW_REQUIRED);
});

test("partial coverage is review required", () => {
  const result = engine("nvidia", [finding("LOW")], { completeness: Completeness.PARTIAL });
  const audit = skill({ nvidia: result });
  expect(audit.reviewRequired).toBe(true);
  expect(audit.verdict).toBe(Verdict.REVIEW_REQUIRED);
});

test("failed completeness forces unknown risk even with findings", () => {
  const result = engine("nvidia", [finding("LOW")], {
    status: TaskStatus.PARTIAL,
    completeness: Completeness.FAILED,
  });
  const audit = skill({ nvidia: result });
  expect(result.riskLevel).toBe(RiskLevel.UNKNOWN);
  expect(audit.riskLevel).toBe(RiskLevel.UNKNOWN);
  expect(audit.reviewRequired).toBe(true);
});

test("unknown severity forces unknown risk", () => {
  const result = engine("cisco", [finding("SOMETHING")]);
  const audit = skill({ cisco: result });
  expect(result.riskLevel).toBe(RiskLevel.UNKNOWN);
  expect(audit.riskLevel).toBe(RiskLevel.UNKNOWN);
  expect(audit.reviewRequired).toBe(true);
});

test("inventory only asset is not a review item", () => {
  const asset = skill(
    {},
    {
      impact: new ImpactAssessment({
        impacted_agents: ["A", "B"],
        aliases: ["/tmp/demo", "/tmp/other/demo"],
        shared: true,
      }),
    },
  );
  expect(asset.riskLevel).toBe(RiskLevel.UNKNOWN);
  expect(asset.completeness).toBe(Completeness.NOT_RUN);
  expect(asset.reviewRequired).toBe(false);
  expect(asset.verdict).toBe(Verdict.AUDIT_INCOMPLETE);
});

test("critical finding cannot be downgraded by nvidia band", () => {
  const result = engine("nvidia", [finding("CRITICAL")], {
    engine_summary_severity: "LOW",
    risk_score: 13,
  });
  expect(result.riskLevel).toBe(RiskLevel.CRITICAL);
});

test("toDict/fromDict round trip", () => {
  const audit = skill({ cisco: engine("cisco", [finding("HIGH")]) });
  const dict = audit.toDict();
  expect(SkillAudit.fromDict(dict).toDict()).toEqual(dict);
  expect(Object.keys(dict).slice(0, 4)).toEqual(["asset_id", "name", "path", "content_hash"]);
});
