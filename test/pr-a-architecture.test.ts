import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { Registry } from "../src/cli/registry.ts";
import { result } from "../src/core/result.ts";
import { deriveInputMode, planEscapeAction } from "../src/workbench/input-mode.ts";
import { TaskManager } from "../src/workbench/tasks.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("PR-A architecture foundation", () => {
  test("A1: executeCaptured returns structured reports including paths with spaces (no stdout regex)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "devkit-spaces-"));
    tmpDirs.push(dir);
    const spacedReport = join(dir, "Team Reports", "summary.html");

    const reg = new Registry();
    reg.add(
      {
        path: ["demo"],
        summary: "emit spaced report",
        options: [],
        handler: () =>
          result({ ok: true }, `  📄 ${spacedReport}`, 0, [{ path: spacedReport, format: "HTML" }]),
      },
      "test",
    );

    const out = await executeCaptured(reg, ["demo"], { signal: new AbortController().signal });
    expect(out.code).toBe(0);
    expect(out.reports).toEqual([{ path: spacedReport, format: "HTML" }]);
  });

  test("A3: TaskManager enforces count + byte budgets while keeping running tasks and reports intact", async () => {
    const tm = new TaskManager({ maxCompleted: 3, maxTotalBytes: 1200, progressThrottleMs: 0 });
    const big = "x".repeat(800);

    // Start 1 long-running task that must NEVER be evicted.
    let releaseRunning!: () => void;
    const runningTask = tm.start(
      "/skills scan",
      ["skills", "scan"],
      () =>
        new Promise((resolve) => {
          releaseRunning = () => resolve({ code: 0, stdout: "done", stderr: "" });
        }),
    );

    // Complete 4 tasks with large output and structured reports.
    for (let i = 1; i <= 4; i++) {
      const done = new Promise<void>((resolve) => {
        const unsub = tm.subscribe((t, ev) => {
          if (ev === "finish" && t.command === `/cmd-${i}`) {
            unsub();
            resolve();
          }
        });
      });
      tm.start(`/cmd-${i}`, [`cmd-${i}`], async () => ({
        code: 0,
        stdout: `line-${i}\n${big}`,
        stderr: "",
        reports: [{ path: `/tmp/Team Reports/r${i}.html`, format: "HTML" }],
      }));
      await done;
    }

    // Running task still exists; completed count capped at 3 (cmd-1 dropped, cmd-2..4 kept).
    expect(tm.get(runningTask.id)?.state).toBe("running");
    const completed = tm.list().filter((r) => r.state !== "running");
    expect(completed.length).toBe(3);
    expect(completed.map((r) => r.command)).toEqual(["/cmd-2", "/cmd-3", "/cmd-4"]);

    // Oldest retained completed tasks had full stdout evicted under 1200B budget,
    // while preserving their structured reports.
    expect(completed[0]!.outputEvicted).toBe(true);
    expect(completed[0]!.reports).toEqual([{ path: "/tmp/Team Reports/r2.html", format: "HTML" }]);
    const totalRetained = completed.reduce((acc, r) => acc + r.stdout.length + r.stderr.length, 0);
    expect(totalRetained).toBeLessThanOrEqual(1200);

    releaseRunning();
  });

  test("A3: InputMode state machine derives precedence and deterministic Escape actions", () => {
    const base = {
      pendingConfirmSummary: null,
      searchMode: false,
      searchQuery: "",
      searchIdx: 0,
      suggestionCount: 0,
      selectedSuggestion: 0,
      dismissed: false,
      quickIdx: -1,
      bufLen: 0,
    };

    expect(deriveInputMode({ ...base, pendingConfirmSummary: "isolate" })).toEqual({
      kind: "confirming",
      operation: "isolate",
    });
    expect(
      deriveInputMode({ ...base, searchMode: true, searchQuery: "doc", searchIdx: 1 }),
    ).toEqual({
      kind: "searching",
      query: "doc",
      selected: 1,
    });
    expect(deriveInputMode({ ...base, suggestionCount: 3, selectedSuggestion: 1 })).toEqual({
      kind: "suggesting",
      selected: 1,
      count: 3,
    });
    expect(deriveInputMode({ ...base, quickIdx: 2 })).toEqual({ kind: "quick", selected: 2 });
    expect(deriveInputMode(base)).toEqual({ kind: "editing" });

    expect(
      planEscapeAction({
        mode: { kind: "suggesting", selected: 0, count: 2 },
        bufLen: 3,
        histPos: -1,
        quickIdx: -1,
        runningTaskCount: 0,
        lastEscAt: 0,
        now: 1000,
      }),
    ).toBe("dismiss_suggestions");

    expect(
      planEscapeAction({
        mode: { kind: "editing" },
        bufLen: 0,
        histPos: -1,
        quickIdx: -1,
        runningTaskCount: 1,
        lastEscAt: 0,
        now: 1000,
      }),
    ).toBe("cancel_task");

    expect(
      planEscapeAction({
        mode: { kind: "editing" },
        bufLen: 0,
        histPos: -1,
        quickIdx: -1,
        runningTaskCount: 0,
        lastEscAt: 0,
        now: 5000,
      }),
    ).toBe("arm_exit");

    expect(
      planEscapeAction({
        mode: { kind: "editing" },
        bufLen: 0,
        histPos: -1,
        quickIdx: -1,
        runningTaskCount: 0,
        lastEscAt: 4500,
        now: 5000,
      }),
    ).toBe("exit");
  });
});
