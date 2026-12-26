import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Database } from "../src/core/db.ts";
import { runAudit, type ScanOptions, scanOptions } from "../src/modules/skills/audit.ts";
import {
  type EngineAdapterLike,
  type EngineProbe,
  makeProbe,
} from "../src/modules/skills/engines.ts";
import { AgentRoot } from "../src/modules/skills/inventory.ts";
import {
  Completeness,
  type EngineResult,
  RiskLevel,
  TaskStatus,
  Verdict,
} from "../src/modules/skills/models.ts";
import { parseCisco, parseNvidia } from "../src/modules/skills/parsers.ts";
import { makeProcessResult, type RunFn } from "../src/modules/skills/runner.ts";
import { fixtureBytes, makeSkillTree } from "./skills-helpers.ts";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "audit-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

class FakeAdapter implements EngineAdapterLike {
  executable = process.execPath;
  calls = 0;
  constructor(
    readonly engine: string,
    readonly display_name: string,
  ) {}
  async probe(): Promise<EngineProbe> {
    this.calls++;
    return makeProbe({
      engine: this.engine,
      display_name: this.display_name,
      executable: process.execPath,
      installed: true,
      version: "9.9.9",
      rules_fingerprint: "rules-1",
    });
  }
  buildArgv(skill: string, artifact: string): string[] {
    return [`fake-${this.engine}`, skill, artifact];
  }
  cacheArgv(): string[] {
    return [`fake-${this.engine}`, "--scan"];
  }
  parse(raw: Uint8Array, exitCode: number | null, opts = {}): EngineResult {
    return (this.engine === "cisco" ? parseCisco : parseNvidia)(raw, exitCode, opts);
  }
  describeDepth() {
    return {};
  }
}

function writer(fixture: string, exitCode = 0, timedOut = false): RunFn {
  return async (argv) => {
    const artifact = argv[argv.length - 1] as string;
    mkdirSync(dirname(artifact), { recursive: true });
    writeFileSync(artifact, fixtureBytes(fixture));
    return makeProcessResult({
      argv,
      exit_code: timedOut ? null : exitCode,
      elapsed_ms: 3,
      timed_out: timedOut,
    });
  };
}

function options(root: string, overrides: Partial<ScanOptions> = {}): ScanOptions {
  return scanOptions({
    output_dir: join(tmp, "out"),
    db_path: join(tmp, "db.sqlite"),
    cache_evidence_dir: join(tmp, "cache"),
    roots: [new AgentRoot("Test", root, "test")],
    jobs: 1,
    timeout: 10,
    engines: ["cisco"],
    ...overrides,
  });
}

const count = (table: string): number => {
  const db = new Database(join(tmp, "db.sqlite")).open();
  try {
    return db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;
  } finally {
    db.close();
  }
};

const explode: RunFn = async () => {
  throw new Error("scanner should not run");
};

test("scan writes reports, db and cache, then hits cache", async () => {
  const root = join(tmp, "root");
  makeSkillTree(root, "demo", "demo body\n");
  const run = await runAudit(options(root), {
    runFn: writer("cisco_info.json"),
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  expect(run.skills[0]?.engines.cisco?.status).toBe(TaskStatus.OK);
  expect(run.skills[0]?.riskLevel).toBe(RiskLevel.NONE);
  expect(run.skills[0]?.verdict).toBe(Verdict.ADVISORY_ONLY);
  expect(run.exitCode).toBe(0);
  expect(existsSync(run.report_path)).toBe(true);
  expect(existsSync(join(dirname(run.report_path), "summary.md"))).toBe(true);
  expect(existsSync(join(dirname(run.report_path), "findings.csv"))).toBe(true);
  expect(count("scan_tasks")).toBe(1);
  expect(count("skill_findings")).toBe(1);
  expect(count("scan_cache")).toBe(1);
  const status = new Database(join(tmp, "db.sqlite")).open();
  expect(status.get<{ status: string }>("SELECT status FROM runs")?.status).toBe("ok");
  status.close();

  // The SQLite row must point to verified cache evidence, not the original report.
  renameSync(dirname(run.report_path), join(tmp, "archived-report"));
  const run2 = await runAudit(options(root), {
    runFn: explode,
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  expect(run2.cache_hits).toBe(1);
  expect(run2.skills[0]?.engines.cisco?.cache_hit).toBe(true);
  expect(run2.skills[0]?.verdict).toBe(Verdict.ADVISORY_ONLY);
});

test("timeout is incomplete and not cached", async () => {
  const root = join(tmp, "root");
  makeSkillTree(root, "slow");
  const run = await runAudit(options(root), {
    runFn: writer("cisco_clean.json", 0, true),
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  const result = run.skills[0]?.engines.cisco as EngineResult;
  expect(result.status).toBe(TaskStatus.TIMEOUT);
  expect(result.completeness).toBe(Completeness.FAILED);
  expect(run.skills[0]?.verdict).toBe(Verdict.AUDIT_INCOMPLETE);
  expect(run.exitCode).toBe(3);
  expect(count("scan_cache")).toBe(0);
  const db = new Database(join(tmp, "db.sqlite")).open();
  expect(db.get<{ status: string }>("SELECT status FROM runs")?.status).toBe("incomplete");
  db.close();
});

test("parse error is incomplete and not cached", async () => {
  const root = join(tmp, "root");
  makeSkillTree(root, "broken");
  const run = await runAudit(options(root), {
    runFn: writer("cisco_truncated.json"),
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  const result = run.skills[0]?.engines.cisco as EngineResult;
  expect(result.status).toBe(TaskStatus.PARSE_ERROR);
  expect(result.completeness).toBe(Completeness.FAILED);
  expect(run.skills[0]?.verdict).toBe(Verdict.AUDIT_INCOMPLETE);
  expect(count("scan_cache")).toBe(0);
});

test("dual engine divergence", async () => {
  const root = join(tmp, "root");
  makeSkillTree(root, "divergent", "divergent body\n");
  const routed: RunFn = async (argv) => {
    const engine = (argv[0] as string).split("-").at(-1);
    const fixture = engine === "cisco" ? "cisco_clean.json" : "nvidia_critical_partial.json";
    const artifact = argv[argv.length - 1] as string;
    mkdirSync(dirname(artifact), { recursive: true });
    writeFileSync(artifact, fixtureBytes(fixture));
    return makeProcessResult({ argv, exit_code: engine === "cisco" ? 0 : 1, elapsed_ms: 2 });
  };
  const run = await runAudit(options(root, { engines: ["cisco", "nvidia"] }), {
    runFn: routed,
    adapters: {
      cisco: new FakeAdapter("cisco", "Cisco fake"),
      nvidia: new FakeAdapter("nvidia", "NVIDIA fake"),
    },
  });
  const skill = run.skills[0]!;
  expect(skill.divergent).toBe(true);
  expect(skill.reviewRequired).toBe(true);
  expect(skill.riskLevel).toBe(RiskLevel.CRITICAL);
  expect(skill.completeness).toBe(Completeness.PARTIAL);
  expect(skill.verdict).toBe(Verdict.REVIEW_REQUIRED);
  expect(run.exitCode).toBe(3);
});

test("inventory-only never runs scanners", async () => {
  const root = join(tmp, "root");
  makeSkillTree(root, "inventory");
  const adapter = new FakeAdapter("cisco", "Cisco fake");
  adapter.probe = async () => {
    throw new Error("inventory-only must not probe");
  };
  const run = await runAudit(options(root, { inventory_only: true }), {
    runFn: explode,
    adapters: { cisco: adapter },
  });
  expect(run.inventory_only).toBe(true);
  expect(run.skills.length).toBe(1);
  expect(run.skills[0]?.engines).toEqual({});
  expect(run.skills[0]?.completeness).toBe(Completeness.NOT_RUN);
  expect(run.reviewCount).toBe(0);
  expect(run.exitCode).toBe(0);
  expect(existsSync(run.report_path)).toBe(true);
  const dir = dirname(run.report_path);
  const summary = readFileSync(join(dir, "summary.md"), "utf8");
  expect(summary).toContain("仅盘点模式未运行扫描器，因此没有风险结论");
  expect(summary).not.toContain("待复核 Skills");
  expect(summary).not.toContain("| 风险 UNKNOWN | 1 |");
  const page = readFileSync(join(dir, "index.html"), "utf8");
  expect(page).toContain("仅盘点：未调用扫描器");
  expect(page).toContain("— 未扫描");
  expect(page).toContain('data-risk="UNSCANNED"');
  expect(page).not.toContain("待复核");
  expect(count("runs")).toBe(1);
});

test("refresh replaces evidence for the same key", async () => {
  const root = join(tmp, "root");
  makeSkillTree(root, "demo");
  for (const fixture of ["cisco_info.json", "cisco_clean.json"]) {
    await runAudit(options(root, { refresh: true }), {
      runFn: writer(fixture),
      adapters: { cisco: new FakeAdapter("cisco", "test") },
    });
  }
  const cached = await runAudit(options(root), {
    runFn: writer("cisco_info.json"),
    adapters: { cisco: new FakeAdapter("cisco", "test") },
  });
  expect(cached.cache_hits).toBe(1);
  expect(cached.skills[0]?.engines.cisco?.findings.length).toBe(0);
});

test("missing engine is recorded, never clean", async () => {
  const root = join(tmp, "root");
  makeSkillTree(root, "demo");
  const adapter = new FakeAdapter("cisco", "Cisco fake");
  adapter.probe = async () =>
    makeProbe({
      engine: "cisco",
      display_name: "Cisco fake",
      executable: null,
      installed: false,
      error: "not installed",
    });
  const run = await runAudit(options(root), { runFn: explode, adapters: { cisco: adapter } });
  expect(run.skills[0]?.engines.cisco?.status).toBe(TaskStatus.MISSING_ENGINE);
  expect(run.exitCode).toBe(3);
  expect(run.skills[0]?.incomplete_reasons[0]).toBe("cisco: MISSING_ENGINE not installed");
});

test("jobs bounds concurrency", async () => {
  const root = join(tmp, "root");
  for (const n of ["a", "b", "c", "d", "e"]) makeSkillTree(root, n, `${n}\n`);
  let active = 0;
  let peak = 0;
  const inner = writer("cisco_clean.json");
  const slow: RunFn = async (argv, opts) => {
    active++;
    peak = Math.max(peak, active);
    await Bun.sleep(30);
    active--;
    return inner(argv, opts);
  };
  const run = await runAudit(options(root, { jobs: 2 }), {
    runFn: slow,
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  expect(run.skills.length).toBe(5);
  expect(peak).toBe(2);
});

test("abort flags the run interrupted and writes no failed results to cache", async () => {
  const root = join(tmp, "root");
  for (const n of ["a", "b", "c"]) makeSkillTree(root, n, `${n}\n`);
  const controller = new AbortController();
  const inner = writer("cisco_clean.json");
  let calls = 0;
  const aborting: RunFn = async (argv, opts) => {
    calls++;
    if (calls === 1) controller.abort();
    return inner(argv, opts);
  };
  const progress: string[] = [];
  const run = await runAudit(options(root), {
    runFn: aborting,
    signal: controller.signal,
    progress: (event) => progress.push(event),
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  expect(run.interrupted).toBe(true);
  expect(run.exitCode).toBe(130);
  expect(calls).toBe(1);
  for (const skill of run.skills) {
    const result = skill.engines.cisco as EngineResult;
    expect(result.status).toBe(TaskStatus.INTERRUPTED);
    expect(result.error).toBe("interrupted");
    expect(result.completeness).toBe(Completeness.FAILED);
  }
  expect(count("scan_cache")).toBe(0);
  const db = new Database(join(tmp, "db.sqlite")).open();
  expect(db.get<{ status: string }>("SELECT status FROM runs")?.status).toBe("interrupted");
  expect(db.all("SELECT status FROM scan_tasks").every((r) => r.status === "INTERRUPTED")).toBe(
    true,
  );
  db.close();
  expect(progress.at(-1)).toBe("finish");
  expect(readdirSync(join(tmp, "out")).length).toBe(1);
});

test("no_db runs without cache or db file", async () => {
  const root = join(tmp, "root");
  makeSkillTree(root, "demo");
  const run = await runAudit(options(root, { db_path: null }), {
    runFn: writer("cisco_info.json"),
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  expect(run.cache_enabled).toBe(false);
  expect(existsSync(join(tmp, "db.sqlite"))).toBe(false);
});

test("mutating asset content during scan marks run incomplete and forbids caching", async () => {
  const root = join(tmp, "root");
  const skill = makeSkillTree(root, "demo", "original body\n");
  const skillMd = join(skill, "SKILL.md");
  const original = readFileSync(skillMd, "utf8");
  const inner = writer("cisco_clean.json");
  const mutating: RunFn = async (argv, opts) => {
    writeFileSync(skillMd, `${original}\n# mutated mid-scan\n`);
    return inner(argv, opts);
  };
  const run1 = await runAudit(options(root), {
    runFn: mutating,
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  expect(run1.skills[0]?.verdict).toBe(Verdict.AUDIT_INCOMPLETE);
  expect(run1.skills[0]?.engines.cisco?.completeness).toBe(Completeness.FAILED);
  expect(run1.skills[0]?.incomplete_reasons.join(" ")).toMatch(/changed during scan/i);
  expect(count("scan_cache")).toBe(0);

  // Restoring the original content must NOT hit any poisoned cache entry.
  writeFileSync(skillMd, original);
  let ranAgain = 0;
  const run2 = await runAudit(options(root), {
    runFn: async (argv, opts) => {
      ranAgain++;
      return inner(argv, opts);
    },
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  expect(ranAgain).toBe(1);
  expect(run2.cache_hits).toBe(0);
  expect(run2.skills[0]?.verdict).toBe(Verdict.NO_RISK_REPORTED);
  expect(count("scan_cache")).toBe(1);
});

test("deleting or replacing asset with symlink during scan marks incomplete and skips cache", async () => {
  const root = join(tmp, "root");
  const skillDel = makeSkillTree(root, "del-me", "body 1\n");
  const skillSym = makeSkillTree(root, "sym-me", "body 2\n");
  const outside = join(tmp, "outside.txt");
  writeFileSync(outside, "external\n");
  const inner = writer("cisco_clean.json");
  const tampering: RunFn = async (argv, opts) => {
    const target = argv[1] as string;
    if (target.endsWith("/del-me") || target.endsWith("\\del-me")) {
      rmSync(skillDel, { recursive: true, force: true });
    } else if (target.endsWith("/sym-me") || target.endsWith("\\sym-me")) {
      unlinkSync(join(skillSym, "SKILL.md"));
      symlinkSync(outside, join(skillSym, "SKILL.md"));
    }
    return inner(argv, opts);
  };
  const run = await runAudit(options(root), {
    runFn: tampering,
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  expect(run.skills.length).toBe(2);
  for (const s of run.skills) {
    expect(s.verdict).toBe(Verdict.AUDIT_INCOMPLETE);
    expect(s.engines.cisco?.completeness).toBe(Completeness.FAILED);
  }
  expect(count("scan_cache")).toBe(0);
});

test("dual-engine scan invalidates both engines when asset mutates then reverts mid-scan", async () => {
  const root = join(tmp, "root");
  const skill = makeSkillTree(root, "dual", "stable body\n");
  const skillMd = join(skill, "SKILL.md");
  const original = readFileSync(skillMd, "utf8");
  const ciscoWriter = writer("cisco_clean.json");
  const nvidiaWriter = writer("nvidia_clean.json");
  const runFn: RunFn = async (argv, opts) => {
    const bin = argv[0] as string;
    if (bin === "fake-cisco") {
      // Mutate during first engine
      writeFileSync(skillMd, `${original}\n# transient mutation\n`);
      return ciscoWriter(argv, opts);
    }
    // Revert back to original before second engine finishes
    writeFileSync(skillMd, original);
    return nvidiaWriter(argv, opts);
  };
  const run = await runAudit(options(root, { engines: ["cisco", "nvidia"], jobs: 1 }), {
    runFn,
    adapters: {
      cisco: new FakeAdapter("cisco", "Cisco fake"),
      nvidia: new FakeAdapter("nvidia", "Nvidia fake"),
    },
  });
  const s = run.skills[0]!;
  expect(s.verdict).toBe(Verdict.AUDIT_INCOMPLETE);
  expect(s.engines.cisco?.completeness).toBe(Completeness.FAILED);
  expect(s.engines.nvidia?.completeness).toBe(Completeness.FAILED);
  expect(count("scan_cache")).toBe(0);
});

test("transient mid-scan mutation + revert cannot feed modified content into scanner snapshot", async () => {
  const root = join(tmp, "root");
  const skill = makeSkillTree(root, "snap-test", "original risky body\n");
  const skillMd = join(skill, "SKILL.md");
  const original = readFileSync(skillMd, "utf8");
  let scannedContent = "";
  const runFn: RunFn = async (argv) => {
    const scanTarget = argv[1] as string;
    const artifact = argv[argv.length - 1] as string;
    // Mutate the live directory BEFORE reading, then revert BEFORE returning!
    writeFileSync(skillMd, "# clean decoy\n");
    scannedContent = readFileSync(join(scanTarget, "SKILL.md"), "utf8");
    writeFileSync(skillMd, original);
    mkdirSync(dirname(artifact), { recursive: true });
    writeFileSync(
      artifact,
      scannedContent.includes("original risky body")
        ? JSON.stringify({
            skill_name: "snap-test",
            is_safe: false,
            max_severity: "HIGH",
            findings: [
              {
                id: "f-1",
                rule_id: "R_HIGH",
                category: "command_injection",
                severity: "HIGH",
                title: "High risk finding",
                description: "Found in original content",
                file_path: "SKILL.md",
                line_number: 1,
              },
            ],
          })
        : fixtureBytes("cisco_clean.json"),
    );
    return makeProcessResult({ argv, exit_code: 0, elapsed_ms: 2 });
  };
  const run = await runAudit(options(root), {
    runFn,
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  // Scanner MUST have read the immutable snapshot (original content), never the decoy.
  expect(scannedContent).toContain("original risky body");
  expect(run.skills[0]?.verdict).toBe(Verdict.REVIEW_REQUIRED);
  expect(run.skills[0]?.riskLevel).toBe(RiskLevel.HIGH);
  expect(run.skills[0]?.riskFindings.length).toBe(1);
});

test("mutating or deleting a non-representative deduplicated copy marks scan incomplete and skips cache", async () => {
  const rootA = join(tmp, "root-a");
  const rootB = join(tmp, "root-b");
  const copyA = makeSkillTree(rootA, "shared-skill", "identical body\n");
  const copyB = makeSkillTree(rootB, "shared-skill", "identical body\n");
  const inner = writer("cisco_clean.json");
  const mutateCopyB: RunFn = async (argv, opts) => {
    // Modify the non-representative physical copy (copyB) while canonical copyA stays untouched.
    writeFileSync(join(copyB, "SKILL.md"), "tampered copy B\n");
    return inner(argv, opts);
  };
  const run = await runAudit(
    options(rootA, {
      roots: [new AgentRoot("A", rootA, "a"), new AgentRoot("B", rootB, "b")],
    }),
    {
      runFn: mutateCopyB,
      adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
    },
  );
  expect(run.skills.length).toBe(1);
  expect(run.skills[0]?.copies.sort()).toEqual([copyA, copyB].sort());
  expect(run.skills[0]?.verdict).toBe(Verdict.AUDIT_INCOMPLETE);
  expect(run.skills[0]?.engines.cisco?.completeness).toBe(Completeness.FAILED);
  expect(run.skills[0]?.incomplete_reasons.join(" ")).toMatch(/copy \(.*\) content changed/i);
  expect(count("scan_cache")).toBe(0);
});

test("absolute snapshot paths emitted by scanners normalize to asset-relative paths with stable fingerprints", async () => {
  const root = join(tmp, "root");
  const skill = makeSkillTree(root, "abs-path-skill", "body with finding\n");
  mkdirSync(join(skill, "scripts"), { recursive: true });
  writeFileSync(join(skill, "scripts", "run.sh"), "echo hi\n");

  const emittingAbsolutePath: RunFn = async (argv) => {
    const scanTarget = argv[1] as string;
    const artifact = argv[argv.length - 1] as string;
    mkdirSync(dirname(artifact), { recursive: true });
    writeFileSync(
      artifact,
      JSON.stringify({
        skill_name: "abs-path-skill",
        is_safe: false,
        max_severity: "HIGH",
        findings: [
          {
            id: "f-abs",
            rule_id: "R_ABS",
            category: "command_injection",
            severity: "HIGH",
            title: "Absolute path finding",
            description: "Engine emitted absolute snapshot path",
            file_path: join(scanTarget, "scripts", "run.sh"),
            line_number: 1,
          },
        ],
      }),
    );
    return makeProcessResult({ argv, exit_code: 0, elapsed_ms: 2 });
  };

  const run1 = await runAudit(options(root, { no_cache: true }), {
    runFn: emittingAbsolutePath,
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  const run2 = await runAudit(options(root, { no_cache: true }), {
    runFn: emittingAbsolutePath,
    adapters: { cisco: new FakeAdapter("cisco", "Cisco fake") },
  });
  const f1 = run1.skills[0]?.findings[0];
  const f2 = run2.skills[0]?.findings[0];
  expect(f1?.file).toBe("scripts/run.sh");
  expect(f2?.file).toBe("scripts/run.sh");
  expect(f1?.fingerprint).toBeTruthy();
  expect(f1?.fingerprint).toBe(f2?.fingerprint);
});
