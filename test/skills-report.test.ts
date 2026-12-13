import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  AuditRun,
  Disposition,
  type EngineResult,
  Finding,
  ImpactAssessment,
  SkillAudit,
  SourceAssessment,
  SourceStatus,
  Verdict,
} from "../src/modules/skills/models.ts";
import { parseCisco, parseNvidia } from "../src/modules/skills/parsers.ts";
import { createRunDir, csvEscape, mdEscape, writeReports } from "../src/modules/skills/report.ts";
import { buildCrossRun } from "./helpers/skills-report-fixture.ts";
import { fixtureBytes } from "./skills-helpers.ts";

const tmps: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "devkit-report-"));
  tmps.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

/** Minimal RFC 4180 reader (BOM stripped) → list of header-keyed rows. */
function readCsv(path: string): Record<string, string>[] {
  const text = readFileSync(path, "utf8").replace(/^\ufeff/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else field += c;
  }
  const [head = [], ...rest] = rows;
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

function buildRun() {
  const cisco = parseCisco(fixtureBytes("cisco_info.json"), 0, {
    evidence_path: "artifacts/raw/a/cisco.json",
    evidence_sha256: "sha-a",
  });
  for (const f of cisco.findings) f.ensureFingerprint("hash-a");
  cisco.suppressed.push(
    new Finding({
      engine: "cisco",
      rule_id: "SUPPRESSED_RULE",
      category: "cat",
      severity: "LOW",
      title: "suppressed <b>thing</b>",
      file: "SKILL.md",
      line: 2,
      snippet: "s",
    }),
  );
  for (const f of cisco.suppressed) f.ensureFingerprint("hash-a");
  const nvidia = parseNvidia(fixtureBytes("nvidia_critical_partial.json"), 1, {
    evidence_path: "artifacts/raw/b/nvidia.json",
    evidence_sha256: "sha-b",
  });
  for (const f of nvidia.findings) f.ensureFingerprint("hash-b");

  const unsafeName = "<script>alert(1)</script>|pipe";
  const skills = [
    new SkillAudit({
      asset_id: "a",
      name: unsafeName,
      path: "/tmp/<b>a</b>",
      content_hash: "hash-a",
      agents: ["<img src=x>"],
      aliases: ["/tmp/a"],
      categories: ["用户目录候选"],
      source: new SourceAssessment({
        status: SourceStatus.ADVISORY,
        advisories: ["missing license <x>"],
      }),
      impact: new ImpactAssessment({
        impacted_agents: ["<img src=x>"],
        aliases: ["/tmp/a"],
        shared: false,
      }),
      engines: { cisco },
    }),
    new SkillAudit({
      asset_id: "b",
      name: "critical",
      path: "/tmp/b",
      content_hash: "hash-b",
      agents: ["AgentB"],
      aliases: ["/tmp/b"],
      categories: ["用户目录候选"],
      source: new SourceAssessment({ status: SourceStatus.VERIFIED_LOCAL }),
      impact: new ImpactAssessment({
        impacted_agents: ["AgentB"],
        aliases: ["/tmp/b"],
        shared: false,
      }),
      engines: { nvidia },
    }),
  ];
  const run = new AuditRun({
    run_id: "run-test",
    started_at: "2026-01-01T00:00:00+00:00",
    finished_at: "2026-01-01T00:00:01+00:00",
    scope: "test",
    skills,
    engine_versions: { cisco: "2.3.3", nvidia: "2.13.9" },
    rules_fingerprints: { cisco: "r1", nvidia: "r2" },
    cache_enabled: true,
    cache_hits: 1,
    coverage: [{ agent: "A", path: "/tmp/a", status: "OK", skills: 1, warnings: [] }],
  });
  return { run, nvidia, unsafeName };
}

test("report separates axes, escapes and keeps INFO out of risk", () => {
  const { run, nvidia, unsafeName } = buildRun();
  const runDir = createRunDir(tmp());
  writeReports(run, runDir);

  for (const name of [
    "index.html",
    "summary.md",
    "results.csv",
    "findings.csv",
    "coverage.csv",
    "impact.csv",
    "reviews.csv",
    "suppressed.csv",
    "evidence.csv",
    "artifacts/audit.json",
  ]) {
    expect(statSync(join(runDir, name)).isFile()).toBe(true);
  }

  const html = readFileSync(join(runDir, "index.html"), "utf8");
  expect(html).not.toContain("<script>alert(1)</script>");
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).not.toContain("<img src=x>");
  expect(html).toContain("&lt;img src=x&gt;");
  expect(html).toContain("风险等级是检查结果，不是恶意判定");

  const summary = readFileSync(join(runDir, "summary.md"), "utf8");
  expect(summary).not.toContain("<script>");
  expect(summary).toContain("\\|pipe");
  expect(summary).toContain("提示 INFO");
  expect(summary).toContain("被策略抑制");
  expect(summary).toContain("SUPPRESSED_RULE");

  const findings = readCsv(join(runDir, "findings.csv"));
  expect(findings.length).toBe(1 + nvidia.findings.length);
  const infoRows = findings.filter((r) => r.severity === "INFO");
  expect(infoRows.length).toBeGreaterThan(0);
  expect(infoRows[0]?.raw_disposition).toBe(Disposition.ADVISORY);
  expect(infoRows.every((r) => r.raw_disposition !== "RISK")).toBe(true);

  const suppressed = readCsv(join(runDir, "suppressed.csv"));
  expect(suppressed.length).toBe(1);
  expect(suppressed[0]?.rule_id).toBe("SUPPRESSED_RULE");

  const impact = readCsv(join(runDir, "impact.csv"));
  expect(impact.length).toBe(1 + nvidia.findings.length);
  const impactKeys = Object.keys(impact[0] as object);
  for (const key of ["content_hash", "engine", "rule_id", "review_status"]) {
    expect(impactKeys).toContain(key);
  }
  expect(impact.every((r) => r.impacted_agents)).toBe(true);

  const results = readCsv(join(runDir, "results.csv"));
  expect(results.length).toBe(2);
  const risky = results.filter((r) => r.risk_level === "CRITICAL");
  expect(risky.length).toBe(1);
  const infoOnly = results.find((r) => r.skill === unsafeName);
  expect(infoOnly?.risk_level).toBe("NONE");
  expect(infoOnly?.verdict).toBe(Verdict.ADVISORY_ONLY);
  expect(infoOnly?.advisory_count).toBe("1");

  const coverage = readCsv(join(runDir, "coverage.csv"));
  expect(new Set(coverage.map((r) => r.type))).toEqual(new Set(["directory", "engine"]));
  expect(coverage.some((r) => r.engine === "cisco")).toBe(true);

  const evidence = readCsv(join(runDir, "evidence.csv"));
  expect(evidence.length).toBe(2);
  expect(new Set(evidence.map((r) => r.engine))).toEqual(new Set(["cisco", "nvidia"]));
  expect(evidence.every((r) => "evidence_path" in r)).toBe(true);
  expect(evidence.every((r) => r.evidence_sha256)).toBe(true);

  const riskAssets = new Set(
    findings.filter((r) => r.raw_disposition === "RISK").map((r) => r.asset_id),
  );
  expect(riskAssets).toEqual(new Set(["b"]));
  expect(
    new Set(results.filter((r) => r.risk_level === "CRITICAL").map((r) => r.asset_id)),
  ).toEqual(new Set(["b"]));

  const audit = readFileSync(join(runDir, "artifacts", "audit.json"), "utf8");
  expect(audit).toContain('"risk_level": "CRITICAL"');
  expect(audit).toContain('"advisory_count": 1');
});

test("run dir name, permissions, BOM and CRLF", () => {
  const { run } = buildRun();
  const runDir = createRunDir(tmp());
  expect(basename(runDir)).toMatch(/^devkit-skills-\d{8}-\d{6}-[0-9a-f]{4}$/);
  for (const sub of ["artifacts/raw", "artifacts/meta", "logs"]) {
    expect(statSync(join(runDir, sub)).isDirectory()).toBe(true);
  }
  writeReports(run, runDir);
  expect(statSync(runDir).mode & 0o777).toBe(0o700);
  for (const name of readdirSync(runDir).filter((n) => /\.(csv|md|html)$/.test(n))) {
    expect(statSync(join(runDir, name)).mode & 0o777).toBe(0o600);
  }
  const csv = readFileSync(join(runDir, "results.csv"));
  expect([...csv.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(csv.toString("utf8")).toContain("\r\n");
  expect(run.report_path).toBe(join(runDir, "index.html"));
  expect(readdirSync(runDir).some((n) => n.endsWith(".tmp"))).toBe(false);
});

test("escape helpers neutralize formulas, pipes and newlines", () => {
  for (const v of ["=1+1", "+1", "-1", "@x", "\tx", "\rx", "\nx"])
    expect(csvEscape(v)).toBe(`'${v}`);
  expect(csvEscape("safe")).toBe("safe");
  expect(csvEscape(null)).toBe("");
  expect(mdEscape("a|b`c[d]\\e\r\nf\ng<")).toBe("a\\|b\\`c\\[d\\]\\\\e f g&lt;");
  expect(mdEscape(undefined)).toBe("");
});

test("inventory-only report makes no risk claims", () => {
  const { run } = buildRun();
  run.inventory_only = true;
  for (const skill of run.skills) skill.engines = {} as Record<string, EngineResult>;
  const runDir = createRunDir(tmp());
  writeReports(run, runDir);
  const summary = readFileSync(join(runDir, "summary.md"), "utf8");
  expect(summary).toContain("仅盘点");
  expect(summary).not.toContain("| 风险 CRITICAL |");
  expect(readFileSync(join(runDir, "index.html"), "utf8")).toContain("UNSCANNED");
});

// ---- Python cross-check -------------------------------------------------

const FILES = [
  "summary.md",
  "index.html",
  "results.csv",
  "findings.csv",
  "coverage.csv",
  "impact.csv",
  "reviews.csv",
  "suppressed.csv",
  "evidence.csv",
];

// The cross-check needs the frozen Python reference (`uv sync` venv). When it
// is unavailable (e.g. a TS-only checkout) these cases skip instead of fail;
// the TS CI job runs `uv sync --locked` so they execute there.
const REPO_DIR = join(import.meta.dir, "..");
const pyProbe = Bun.spawnSync(
  ["uv", "run", "--no-sync", "python", "-c", "import devkit.modules.skills.report"],
  { cwd: REPO_DIR, stdout: "ignore", stderr: "ignore" },
);
const pyTest = pyProbe.exitCode === 0 ? test : test.skip;

for (const variant of ["full", "inventory"] as const) {
  pyTest(`cross-check: TS reports are byte-identical to Python (${variant})`, () => {
    const pyBase = tmp();
    const proc = Bun.spawnSync(
      ["uv", "run", "--no-sync", "python", "test/helpers/skills_report_ref.py", pyBase, variant],
      { cwd: REPO_DIR, stdout: "pipe", stderr: "pipe" },
    );
    expect(proc.stderr.toString()).toBe("");
    expect(proc.exitCode).toBe(0);
    const pyDir = proc.stdout.toString().trim();

    const tsDir = createRunDir(tmp());
    writeReports(buildCrossRun(variant === "inventory"), tsDir);

    // Run dir names differ only by stamp/suffix and never appear inside files.
    expect(basename(pyDir)).toMatch(/^devkit-skills-\d{8}-\d{6}-[0-9a-f]{4}$/);
    for (const name of FILES) {
      const py = readFileSync(join(pyDir, name));
      const ts = readFileSync(join(tsDir, name));
      expect(ts.toString("utf8"), name).toBe(py.toString("utf8"));
      expect(ts.equals(py), name).toBe(true);
    }
  });
}
