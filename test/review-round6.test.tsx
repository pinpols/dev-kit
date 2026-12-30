import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToString } from "ink";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { parse } from "../src/cli/parse.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { openDatabase } from "../src/core/db.ts";
import { UsageError } from "../src/core/result.ts";
import { runAudit, scanOptions } from "../src/modules/skills/audit.ts";
import type { EngineAdapterLike, EngineProbe } from "../src/modules/skills/engines.ts";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";
import { createPlan } from "../src/modules/skills/isolation.ts";
import { Completeness, EngineResult, TaskStatus } from "../src/modules/skills/models.ts";
import type { ScanStageState } from "../src/ui/scan-stage.ts";
import { TerminalProgress } from "../src/ui/skills-terminal.ts";
import { extractPriorityRiskLines, formatTaskBlock } from "../src/ui/task-block.ts";
import { stripAnsi } from "../src/ui/theme.ts";
import { diagnoseParseFailure } from "../src/workbench/ink-commands.ts";
import { isAllowedHistoryCommand } from "../src/workbench/session.ts";
import { TaskManager } from "../src/workbench/tasks.ts";
import { formatWelcomeHeader, WorkbenchView } from "../src/workbench/workbench-view.tsx";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("Round-6 review fixes (R6-01 through R6-07)", () => {
  test("R6-01: isolate apply rejects missing or tampered plan BEFORE confirm() and shows real_path for symlinks", async () => {
    const reg = buildRegistry();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "devkit-r6-iso-")));
    tmpDirs.push(dir);
    const dbPath = join(dir, "devkit.db");
    openDatabase(dbPath)?.close();

    // Missing plan must fail BEFORE confirm() is called.
    let confirmCalls = 0;
    const missingRes = await executeCaptured(
      reg,
      ["skills", "isolate", "apply", "--plan", "plan-missing", "--db-path", dbPath, "--yes"],
      {
        signal: new AbortController().signal,
        confirm: () => {
          confirmCalls++;
          return true;
        },
      },
    );
    expect(missingRes.code).toBe(2);
    expect(confirmCalls).toBe(0);

    // Valid symlinked skill plan shows real physical directory + alias in confirm descriptor.
    const realSkill = join(dir, "assets", "demo");
    const aliasRoot = join(dir, "claude-skills");
    mkdirSync(realSkill, { recursive: true });
    mkdirSync(aliasRoot, { recursive: true });
    writeFileSync(join(realSkill, "SKILL.md"), "---\nname: demo\n---\nbody\n");
    const aliasPath = join(aliasRoot, "demo");
    symlinkSync(realSkill, aliasPath);

    const db = openDatabase(dbPath)!;
    const [digest, status] = fingerprintTree(realSkill);
    db.run(
      "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash, fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
      ["asset-demo", realSkill, "demo", digest, status, "VERIFIED_LOCAL", "now"],
    );
    db.run(
      "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)",
      ["asset-demo", "Claude Code", aliasPath, "用户目录候选", "now"],
    );
    const plan = createPlan(db, {
      asset_id: "asset-demo",
      reason: "symlink test",
      operator: "tester",
      roots: [join(dir, "assets"), aliasRoot],
      quarantine_root: join(dir, "quarantine"),
      plans_dir: join(dir, "plans"),
    });
    db.close();
    const planFile = join(dir, "plans", `${plan.plan_id}.json`);

    let capturedOp = "";
    let capturedDetails: readonly string[] = [];
    const cancelRes = await executeCaptured(
      reg,
      ["skills", "isolate", "apply", "--plan", planFile, "--db-path", dbPath, "--yes"],
      {
        signal: new AbortController().signal,
        confirm: (op, desc) => {
          confirmCalls++;
          capturedOp = op;
          capturedDetails = desc?.details ?? [];
          return false; // cancel after inspecting preview
        },
      },
    );
    expect(confirmCalls).toBe(1);
    expect(cancelRes.code).toBe(2);
    expect(capturedOp).toContain("demo");
    expect(capturedDetails.join("\n")).toContain(realSkill);
    expect(capturedDetails.join("\n")).toContain(aliasPath);

    // Tamper target content after planning -> must be rejected BEFORE confirm()!
    writeFileSync(join(realSkill, "SKILL.md"), "---\nname: demo\n---\ntampered!\n");
    confirmCalls = 0;
    const tamperedRes = await executeCaptured(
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
    expect(tamperedRes.code).toBe(2);
    expect(confirmCalls).toBe(0);
  });

  test("R6-02: TaskManager uses UTF-8 byteLength and emits full output before memory eviction", async () => {
    // 1000 CJK chars = 3000 UTF-8 bytes (> 2048 byte budget, even though .length < 2048).
    const cjkChunk = "中".repeat(1000);
    const bigStdout = `header line\n${cjkChunk}\nHIGH  trailing-risk-skill  critical finding\n`;
    const tm = new TaskManager({ maxCompleted: 5, maxTotalBytes: 2048, progressThrottleMs: 0 });

    let receivedInFinish = "";
    let evictedAtFinish: boolean | undefined;
    tm.subscribe((task, ev) => {
      if (ev === "finish") {
        receivedInFinish = task.stdout;
        evictedAtFinish = task.outputEvicted;
      }
    });

    const rec = tm.start("/skills scan", ["skills", "scan"], async () => ({
      code: 1,
      stdout: bigStdout,
      stderr: "",
      reports: [{ path: "/tmp/summary.html", format: "HTML" }],
    }));
    await Bun.sleep(20);

    // First-display listener saw the FULL, un-evicted output including the trailing HIGH risk line.
    expect(evictedAtFinish).toBeUndefined();
    expect(receivedInFinish).toContain("HIGH  trailing-risk-skill");

    // After finish, retained history is evicted using UTF-8 byte budget while preserving HIGH risk!
    const stored = tm.get(rec.id)!;
    expect(stored.outputEvicted).toBe(true);
    expect(stored.stdout).toContain("HIGH  trailing-risk-skill");
    expect(stored.reports).toEqual([{ path: "/tmp/summary.html", format: "HTML" }]);
  });

  test("R6-03: parse() emits option-level ParseDiagnostic while keeping CLI UsageError message", () => {
    const reg = buildRegistry();
    const cases: Array<[string[], string]> = [
      [["skills", "scan", "--jobs", "abc"], "--jobs 必须是正整数"],
      [["skills", "scan", "--jobs", "0"], "--jobs 必须介于 1 和 32 之间"],
      [["skills", "reports", "--format", "xml"], "--format 仅支持: html / md / csv / dir"],
      [["skills", "scan", "--plain", "--json"], "--json 与 --plain 互斥"],
      [["skills", "isolate", "apply"], "--plan 缺少必填参数"],
      [["skills", "scan", "--nonexistent"], "--nonexistent 未识别的参数"],
    ];
    for (const [argv, expectedNeedle] of cases) {
      let caught: unknown;
      try {
        parse(reg, argv);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(UsageError);
      const err = caught as UsageError;
      expect(err.message).toContain("命令或参数无效");
      const notice = diagnoseParseFailure(reg, [], `/${argv.join(" ")}`, argv, err, new Map());
      expect(notice).toContain(expectedNeedle);
    }
  });

  test("R6-04: isAllowedHistoryCommand strictly enforces zero-arg /doctor, /modules, /status with exit 0", () => {
    expect(isAllowedHistoryCommand(["doctor"], 0)).toBe("/doctor");
    expect(isAllowedHistoryCommand(["modules"], 0)).toBe("/modules");
    expect(isAllowedHistoryCommand(["status"], 0)).toBe("/status");

    // Non-allowlisted commands, args, or non-zero exits must be rejected.
    expect(isAllowedHistoryCommand(["agent", "workspaces"], 0)).toBeNull();
    expect(isAllowedHistoryCommand(["skills", "scan"], 0)).toBeNull();
    expect(isAllowedHistoryCommand(["doctor", "--json"], 0)).toBeNull();
    expect(isAllowedHistoryCommand(["doctor"], 1)).toBeNull();
    expect(isAllowedHistoryCommand(["doctor"], 3)).toBeNull();
  });

  test("R6-05: formatWelcomeHeader and WorkbenchView adapt to 48/70/90 col widths without overflow", () => {
    for (const width of [48, 70, 90, 120]) {
      const banner = stripAnsi(formatWelcomeHeader("85 Skills · 0 待复核", "/Users/tester", width));
      for (const line of banner.split("\n")) {
        expect(Bun.stringWidth(line), `width=${width} line="${line}"`).toBeLessThanOrEqual(width);
      }
      if (width < 80) {
        expect(banner).not.toContain("常用:");
      } else {
        expect(banner).toContain("常用:");
      }
    }

    // WorkbenchView hides candidate descriptions at 48 & 70 cols, shows them at 90 cols.
    const makeView = (cols: number) =>
      stripAnsi(
        renderToString(
          <WorkbenchView
            cols={cols}
            spin="⠋"
            runningTasks={[]}
            histPos={-1}
            history={[]}
            pendingConfirm={null}
            confirmBuf=""
            modulePath={[]}
            buf="/sk"
            cursor={3}
            recentReports={[]}
            notice={null}
            quickIdx={-1}
            cwdSwitched={false}
            currentCwd="/tmp"
            items={[["/skills scan", "UNIQUE_DESC_MARKER"]]}
            selected={0}
            mascot={{
              tick: 0,
              enabled: true,
              style: "chibi",
              hat: "none",
              moodOverride: null,
              isSleeping: false,
              petFrame: undefined,
            }}
          />,
          { columns: cols },
        ),
      );
    expect(makeView(48)).not.toContain("UNIQUE_DESC_MARKER");
    expect(makeView(70)).not.toContain("UNIQUE_DESC_MARKER");
    expect(makeView(90)).toContain("UNIQUE_DESC_MARKER");
  });

  test("R6-06: runAudit + TerminalProgress streams real structured ScanStageState transitions", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "devkit-r6-stages-")));
    tmpDirs.push(dir);
    const skillDir = join(dir, "skills", "alpha");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: alpha\n---\nbody\n");

    const stubProbe: EngineProbe = {
      engine: "cisco",
      display_name: "Cisco Stub",
      installed: true,
      executable: "/bin/echo",
      version: "1.0.0",
      rules_fingerprint: "stub-rules",
      package_dir: "",
      error: "",
      depth: {},
    };
    const stubAdapter: EngineAdapterLike = {
      engine: "cisco",
      display_name: "Cisco Stub",
      executable: "/bin/echo",
      probe: async () => stubProbe,
      buildArgv: () => ["/bin/echo", "ok"],
      cacheArgv: () => ["stub"],
      describeDepth: () => ({}),
      parse: () =>
        new EngineResult({
          engine: "cisco",
          display_name: "Cisco Stub",
          status: TaskStatus.OK,
          completeness: Completeness.COMPLETE,
        }),
    };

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
        engines: ["cisco"],
        no_cache: true,
      }),
      {
        progress: progress.call,
        adapters: { cisco: stubAdapter },
        runFn: async () => ({
          argv: ["/bin/echo", "ok"],
          exit_code: 0,
          stdout: new TextEncoder().encode("{}"),
          stderr: new Uint8Array(),
          elapsed_ms: 1,
          timed_out: false,
          error: "",
          env_keys: [],
          truncated: false,
          interrupted: false,
        }),
      },
    );

    expect(snapshots.length).toBeGreaterThanOrEqual(4);
    const final = snapshots.at(-1)!;
    expect(final.map((s) => `${s.id}:${s.status}`)).toEqual([
      "discover:done",
      "dedup:done",
      "cache:done",
      "scan:done",
      "summarize:done",
      "report:done",
    ]);
  });

  test("R6-07: risk-priority folding strictly ranks CRITICAL > HIGH > ERROR > FAIL > WARN", () => {
    const lines = [
      "WARN  warning-1",
      "WARN  warning-2",
      "WARN  warning-3",
      "WARN  warning-4",
      "HIGH  high-finding",
      "CRITICAL  critical-finding",
    ];
    const picked = extractPriorityRiskLines(lines, 4);
    expect(picked[0]).toContain("CRITICAL  critical-finding");
    expect(picked[1]).toContain("HIGH  high-finding");
    expect(picked[2]).toContain("WARN  warning-1");
    expect(picked[3]).toContain("WARN  warning-2");

    // End-to-end check through formatTaskBlock
    const body = [
      ...Array.from({ length: 10 }, (_, i) => `head-${i}`),
      ...lines,
      ...Array.from({ length: 6 }, (_, i) => `tail-${i}`),
    ].join("\n");
    const block = stripAnsi(
      formatTaskBlock({
        id: "t9",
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
      }),
    );
    expect(block).toContain("CRITICAL  critical-finding");
    expect(block).toContain("HIGH  high-finding");
    expect(block.indexOf("CRITICAL  critical-finding")).toBeLessThan(
      block.indexOf("HIGH  high-finding"),
    );
  });
});
