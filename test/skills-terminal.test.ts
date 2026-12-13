import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AuditRun,
  Completeness,
  ImpactAssessment,
  SkillAudit,
  SourceAssessment,
  SourceStatus,
  Verdict,
} from "../src/modules/skills/models.ts";
import { parseCisco } from "../src/modules/skills/parsers.ts";
import { showSummary, summaryLines, TerminalProgress } from "../src/ui/skills-terminal.ts";
import { buildCrossRun } from "./helpers/skills-report-fixture.ts";
import { fixtureBytes } from "./skills-helpers.ts";

function buildRun(inventoryOnly: boolean): AuditRun {
  const cisco = parseCisco(fixtureBytes("cisco_info.json"), 0, {
    evidence_path: "artifacts/raw/a/cisco.json",
    evidence_sha256: "sha-a",
    engine_version: "2.3.3",
    rules_fingerprint: "rules",
  });
  for (const f of cisco.findings) f.ensureFingerprint("content-a");
  const skill = new SkillAudit({
    asset_id: "a",
    name: "demo",
    path: "/tmp/demo",
    content_hash: "content-a",
    agents: ["AgentA"],
    aliases: ["/tmp/demo"],
    categories: ["用户目录候选"],
    source: new SourceAssessment({
      status: SourceStatus.ADVISORY,
      advisories: ["SKILL.md 未声明 license"],
    }),
    impact: new ImpactAssessment({ impacted_agents: ["AgentA"], aliases: ["/tmp/demo"] }),
    engines: inventoryOnly ? {} : { cisco },
  });
  return new AuditRun({
    run_id: "run-test",
    started_at: "2026-01-01T00:00:00+00:00",
    finished_at: "2026-01-01T00:00:01+00:00",
    scope: "1 roots / 1 content-unique skills",
    skills: [skill],
    engine_versions: { cisco: "2.3.3" },
    rules_fingerprints: { cisco: "rules" },
    cache_enabled: !inventoryOnly,
    inventory_only: inventoryOnly,
  });
}

test("inventory summary does not claim risk or review", () => {
  const run = buildRun(true);
  const text = summaryLines(run).join("\n");
  expect(text).toContain("仅盘点");
  expect(text).not.toContain("待复核");
  expect(run.reviewCount).toBe(0);
  expect(run.skills[0]?.verdict).toBe(Verdict.AUDIT_INCOMPLETE);
});

test("verbose plain output shows rule, file and fingerprint", () => {
  const out = showSummary(buildRun(false), { plain: true, verbose: true });
  expect(out).toContain("MANIFEST_MISSING_LICENSE");
  expect(out).toContain("SKILL.md");
  expect(out).toContain("fingerprint");
  expect(out).toContain("提示 INFO 1");
  expect(out).toContain("待复核 0");
  expect(out).not.toContain("已复核");
});

test("non-verbose plain output hides details", () => {
  const out = showSummary(buildRun(false), { plain: true, verbose: false });
  expect(out).not.toContain("MANIFEST_MISSING_LICENSE");
  expect(out).not.toContain("fingerprint");
});

test("completeness is visible in the summary", () => {
  const run = buildRun(false);
  expect(run.skills[0]?.completeness).toBe(Completeness.COMPLETE);
  expect(summaryLines(run).join("\n")).toContain("审计完整 1/1");
});

test("rich-style output keeps text labels and the report path", () => {
  const run = buildRun(false);
  run.report_path = "/tmp/r/index.html";
  const out = showSummary(run, { verbose: true });
  expect(out).toContain("demo");
  expect(out).toContain("COMPLETE");
  expect(out).toContain("MANIFEST_MISSING_LICENSE");
  expect(out).toContain("📄 /tmp/r/index.html");
});

test("max_rows truncation note", () => {
  const run = buildRun(false);
  const first = run.skills[0] as SkillAudit;
  run.skills = [first, first, first];
  expect(showSummary(run, { plain: true, maxRows: 1 })).toContain("... 其余 2 个 Skill 见报告");
});

test("TerminalProgress: plain prints one start line to the sink", () => {
  const out: string[] = [];
  const p = new TerminalProgress((t) => out.push(t), { plain: true });
  p.call("start", { skills: 2, total_tasks: 4 });
  p.call("engine_done", {});
  p.call("finish", {});
  p.call("start", { skills: 9, total_tasks: 9 });
  expect(out).toEqual(["开始扫描 2 个 Skill / 4 个任务\n"]);
});

test("TerminalProgress: quiet writes nothing", () => {
  const out: string[] = [];
  for (const plain of [true, false]) {
    const p = new TerminalProgress((t) => out.push(t), { plain, quiet: true });
    p.call("start", { skills: 1, total_tasks: 2 });
    p.call("engine_done", {});
    p.call("finish", {});
  }
  expect(out).toEqual([]);
});

test("TerminalProgress: bar advances then finishes and goes quiet", () => {
  const out: string[] = [];
  const p = new TerminalProgress((t) => out.push(t));
  p.call("start", { skills: 1, total_tasks: 2 });
  p.call("engine_done", {});
  p.call("engine_done", {});
  p.call("finish", {});
  expect(out.length).toBe(4);
  expect(out[0]).toContain("0/2");
  expect(out[2]).toContain("2/2");
  expect(out[3]).toBe("\n");
  expect(p.quiet).toBe(true);
  p.call("start", { total_tasks: 3 });
  expect(out.length).toBe(4);
});

test("cross-check: plain summary matches Python show_summary", () => {
  const code = [
    "import sys",
    "sys.path.insert(0, 'test/helpers')",
    "from skills_report_ref import build",
    "from devkit.modules.skills.terminal import show_summary",
    "run = build(False)",
    "show_summary(run, plain=True, verbose=True)",
    "print('-----')",
    "show_summary(run, plain=True, verbose=False, max_rows=2)",
    "print('-----')",
    "show_summary(build(True), plain=True, verbose=True)",
  ].join("\n");
  const proc = Bun.spawnSync(["uv", "run", "--no-sync", "python", "-c", code], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(proc.stderr.toString()).toBe("");
  expect(proc.exitCode).toBe(0);
  const ts = [
    showSummary(buildCrossRun(false), { plain: true, verbose: true }),
    "-----",
    showSummary(buildCrossRun(false), { plain: true, verbose: false, maxRows: 2 }),
    "-----",
    showSummary(buildCrossRun(true), { plain: true, verbose: true }),
  ].join("\n");
  expect(ts).toBe(proc.stdout.toString().trimEnd());
});
