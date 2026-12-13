/** Fixture shared by the TS/Python cross-check tests. Keep in sync with skills_report_ref.py. */
import {
  AuditRun,
  Finding,
  ImpactAssessment,
  ReviewStatus,
  SkillAudit,
  SourceAssessment,
  SourceStatus,
} from "../../src/modules/skills/models.ts";
import { parseCisco, parseNvidia } from "../../src/modules/skills/parsers.ts";
import { fixtureBytes } from "../skills-helpers.ts";

export function buildCrossRun(inventoryOnly: boolean): AuditRun {
  const cisco = parseCisco(fixtureBytes("cisco_info.json"), 0, {
    evidence_path: "artifacts/raw/a/cisco.json",
    evidence_sha256: "sha-a",
    engine_version: "2.3.3",
    rules_fingerprint: "r1",
  });
  cisco.suppressed.push(
    new Finding({
      engine: "cisco",
      rule_id: "SUPPRESSED_RULE",
      category: "cat",
      severity: "LOW",
      title: "suppressed <b>thing</b>|x",
      file: "SKILL.md",
      line: 2,
      snippet: "s",
    }),
  );
  for (const f of [...cisco.findings, ...cisco.suppressed]) f.ensureFingerprint("hash-a");
  const nvidia = parseNvidia(fixtureBytes("nvidia_critical_partial.json"), 1, {
    evidence_path: "artifacts/raw/b/nvidia.json",
    evidence_sha256: "sha-b",
    engine_version: "2.13.9",
    rules_fingerprint: "r2",
  });
  for (const f of nvidia.findings) f.ensureFingerprint("hash-b");
  const first = nvidia.findings[0] as Finding;
  first.review_status = ReviewStatus.CONFIRMED_RISK;
  first.metadata.review_stale_reason = 'stale <x>, "q"';
  const outside = parseCisco(fixtureBytes("cisco_low_info.json"), 0, {
    evidence_path: "/outside/dir/c.json",
    evidence_sha256: "sha-c",
    engine_version: "2.3.3",
    rules_fingerprint: "r1",
  });
  for (const f of outside.findings) f.ensureFingerprint("hash-c");
  const skills = [
    new SkillAudit({
      asset_id: "a",
      name: "<script>alert(1)</script>|pipe `tick` [x]",
      path: "/tmp/<b>a</b>",
      content_hash: "hash-a",
      agents: ["<img src=x>", "Zed"],
      aliases: ["/tmp/a", "/tmp/a2"],
      categories: ["用户目录候选", "b,c"],
      source: new SourceAssessment({
        status: SourceStatus.ADVISORY,
        advisories: ["missing license <x>"],
      }),
      impact: new ImpactAssessment({
        impacted_agents: ["<img src=x>"],
        aliases: ["/tmp/a"],
        shared: true,
      }),
      engines: inventoryOnly ? {} : { cisco },
    }),
    new SkillAudit({
      asset_id: "b",
      name: "critical",
      path: "/tmp/b",
      content_hash: "hash-b",
      agents: ["AgentB"],
      aliases: ["/tmp/b"],
      categories: [],
      source: new SourceAssessment({
        status: SourceStatus.VERIFIED_LOCAL,
        reasons: ["r1", "r|2"],
      }),
      impact: new ImpactAssessment({ impacted_agents: ["AgentB"], aliases: ["/tmp/b"] }),
      engines: inventoryOnly ? {} : { nvidia },
    }),
    new SkillAudit({
      asset_id: "c",
      name: '=HYPERLINK("http://x")',
      path: "/tmp/c\nline2",
      content_hash: null,
      agents: [],
      aliases: [],
      categories: [],
      source: new SourceAssessment({ status: SourceStatus.UNKNOWN }),
      impact: new ImpactAssessment({}),
      engines: {},
    }),
    new SkillAudit({
      asset_id: "d",
      name: "Éclair 汉字",
      path: "/tmp/d",
      content_hash: "hash-d",
      agents: ["Ag,ent"],
      aliases: [],
      categories: ["+plus"],
      source: new SourceAssessment({ status: SourceStatus.VERIFIED_LOCAL }),
      impact: new ImpactAssessment({ impacted_agents: ["Ag,ent"] }),
      engines: inventoryOnly ? {} : { cisco: outside },
    }),
  ];
  return new AuditRun({
    run_id: "run-<test>",
    started_at: "2026-01-01T00:00:00+00:00",
    finished_at: inventoryOnly ? null : "2026-01-01T00:00:01+00:00",
    scope: "test & scope",
    skills,
    engine_versions: { nvidia: "2.13.9", cisco: "2.3.3" },
    rules_fingerprints: { cisco: "r1", nvidia: "r2" },
    cache_enabled: !inventoryOnly,
    cache_hits: 1,
    inventory_only: inventoryOnly,
    coverage: [
      { agent: "A", path: "/tmp/a", status: "OK", skills: 1, warnings: ["w1", "w|2"] },
      { agent: "B<", path: "/tmp/b", status: "ERR\nx", skills: 0, warnings: [] },
    ],
  });
}
