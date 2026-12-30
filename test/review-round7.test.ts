import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { parse } from "../src/cli/parse.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { openDatabase } from "../src/core/db.ts";
import { UsageError } from "../src/core/result.ts";
import { runAudit, scanOptions } from "../src/modules/skills/audit.ts";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";
import { createPlan } from "../src/modules/skills/isolation.ts";
import { formatScanStages, type ScanStageState } from "../src/ui/scan-stage.ts";
import { TerminalProgress } from "../src/ui/skills-terminal.ts";
import { extractPriorityRiskLines, formatTaskBlock } from "../src/ui/task-block.ts";
import { stripAnsi } from "../src/ui/theme.ts";
import { diagnoseParseFailure } from "../src/workbench/ink-commands.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("Round-7 review fixes (P1-01/P1-02 & P2-01..P2-04)", () => {
  test("P1-01: pre-confirm validation is strictly read-only and never creates missing DB or parent dirs", async () => {
    const reg = buildRegistry();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "devkit-r7-ro-")));
    tmpDirs.push(dir);
    const missingParent = join(dir, "never-created-dir");
    const missingDb = join(missingParent, "devkit.db");
    const dummyPlan = join(dir, "plan-fake.json");
    writeFileSync(dummyPlan, JSON.stringify({ plan_id: "plan-fake", status: "PLANNED" }));

    let confirmCalls = 0;
    const res = await executeCaptured(
      reg,
      ["skills", "isolate", "apply", "--plan", dummyPlan, "--db-path", missingDb, "--yes"],
      {
        signal: new AbortController().signal,
        confirm: () => {
          confirmCalls++;
          return true;
        },
      },
    );
    expect(res.code).toBe(2);
    expect(confirmCalls).toBe(0);
    expect(existsSync(missingDb)).toBe(false);
    expect(existsSync(missingParent)).toBe(false);
  });

  test("P1-02: plan with tampered agents or aliases is rejected before confirm() and during apply", async () => {
    const reg = buildRegistry();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "devkit-r7-scope-")));
    tmpDirs.push(dir);
    const realSkill = join(dir, "assets", "demo");
    const aliasRoot = join(dir, "claude");
    mkdirSync(realSkill, { recursive: true });
    mkdirSync(aliasRoot, { recursive: true });
    writeFileSync(join(realSkill, "SKILL.md"), "---\nname: demo\n---\nbody\n");
    const aliasPath = join(aliasRoot, "demo");
    symlinkSync(realSkill, aliasPath);

    const dbPath = join(dir, "devkit.db");
    const db = openDatabase(dbPath)!;
    const [digest, status] = fingerprintTree(realSkill);
    db.run(
      "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash, fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
      ["asset-scope", realSkill, "demo", digest, status, "VERIFIED_LOCAL", "now"],
    );
    for (const agent of ["A", "B"]) {
      db.run(
        "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)",
        ["asset-scope", agent, aliasPath, "用户目录候选", "now"],
      );
    }
    const plan = createPlan(db, {
      asset_id: "asset-scope",
      reason: "scope test",
      operator: "tester",
      roots: [join(dir, "assets"), aliasRoot],
      quarantine_root: join(dir, "quarantine"),
      plans_dir: join(dir, "plans"),
    });
    db.close();

    // Tamper `agents` in the plan JSON (DB still has ["A", "B"]).
    const planFile = join(dir, "plans", `${plan.plan_id}.json`);
    const raw = JSON.parse(readFileSync(planFile, "utf8")) as Record<string, unknown>;
    raw.agents = ["WrongAgent"];
    writeFileSync(planFile, JSON.stringify(raw, null, 2));

    let confirmCalls = 0;
    const res = await executeCaptured(
      reg,
      ["skills", "isolate", "apply", "--plan", planFile, "--db-path", dbPath, "--yes"],
      {
        signal: new AbortController().signal,
        confirm: () => {
          confirmCalls++;
          return true;
        },
      },
    );
    expect(res.code).toBe(2);
    expect(confirmCalls).toBe(0);
  });

  test("P2-02: --jobs 33 is rejected at parse() with option-level ParseDiagnostic (same layer as --jobs abc)", () => {
    const reg = buildRegistry();
    const argv = ["skills", "scan", "--jobs", "33"];
    let caught: unknown;
    try {
      parse(reg, argv);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UsageError);
    const notice = diagnoseParseFailure(reg, [], "/skills scan --jobs 33", argv, caught, new Map());
    expect(notice).toContain("--jobs");
    expect(notice).toContain("1");
    expect(notice).toContain("32");
    expect(notice).toContain("--jobs 4");
  });

  test("P2-03: --inventory-only reports discover/dedup done and cache/scan skipped (never stuck pending)", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "devkit-r7-inv-")));
    tmpDirs.push(dir);
    const skillDir = join(dir, "skills", "alpha");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: alpha\n---\nbody\n");

    const snapshots: ScanStageState[][] = [];
    const progress = new TerminalProgress(() => {}, {
      plain: true,
      quiet: true,
      onStages: (s) => snapshots.push(s),
    });

    await runAudit(
      scanOptions({
        roots: [{ agent: "Claude Code", path: join(dir, "skills"), declared: join(dir, "skills") }],
        db_path: join(dir, "devkit.db"),
        output_dir: join(dir, "out"),
        report_formats: [],
        inventory_only: true,
      }),
      { progress: progress.call },
    );

    const final = snapshots.at(-1)!;
    expect(final.map((s) => `${s.id}:${s.status}`)).toEqual([
      "discover:done",
      "dedup:done",
      "cache:skipped",
      "scan:skipped",
      "summarize:done",
      "report:done",
    ]);
    const rendered = formatScanStages(final);
    expect(rendered).toContain("– 缓存检查");
    expect(rendered).toContain("– 双引擎扫描");
  });

  test("P2-04: ANSI-colored CRITICAL line still outranks 4 ANSI-colored WARN lines in formatTaskBlock", () => {
    const warnLine = (n: number) => `\x1b[38;2;251;191;36m▲ WARN\x1b[0m  warning-${n}`;
    const critLine = "\x1b[1;38;2;244;63;94mCRITICAL\x1b[0m  colored-critical-finding";
    const coloredLines = [warnLine(1), warnLine(2), warnLine(3), warnLine(4), critLine];

    const picked = extractPriorityRiskLines(coloredLines, 4);
    expect(picked[0]).toBe(critLine); // original ANSI preserved!
    expect(picked).toHaveLength(4);

    const body = [
      ...Array.from({ length: 10 }, (_, i) => `head-${i}`),
      ...coloredLines,
      ...Array.from({ length: 6 }, (_, i) => `tail-${i}`),
    ].join("\n");
    const block = formatTaskBlock({
      id: "t-ansi",
      command: "/skills scan",
      argv: ["skills", "scan"],
      state: "failed",
      startedAt: 0,
      finishedAt: 1000,
      exitCode: 1,
      progress: "",
      stdout: body,
      stderr: "",
      controller: new AbortController(),
    });
    expect(block).toContain(critLine);
    expect(stripAnsi(block)).toContain("CRITICAL  colored-critical-finding");
  });
});
