import { expect, test } from "bun:test";
import {
  COLLAPSE_THRESHOLD,
  formatFromPath,
  formatTaskBlock,
  formatTaskList,
} from "../src/ui/task-block.ts";
import { stripAnsi } from "../src/ui/theme.ts";
import type { TaskRecord } from "../src/workbench/tasks.ts";

function makeTask(stdout: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: "t1",
    command: "mac containers",
    argv: ["mac", "containers"],
    state: "done",
    startedAt: 1000,
    finishedAt: 2000,
    exitCode: 0,
    progress: "",
    stdout,
    stderr: "",
    controller: new AbortController(),
    ...overrides,
  };
}

test("formatTaskBlock prints short outputs in full and collapses long outputs cleanly", () => {
  const shortOut = Array.from({ length: 5 }, (_, i) => `  line-${i + 1}`).join("\n");
  const fullShort = stripAnsi(formatTaskBlock(makeTask(shortOut), { collapse: true }));
  expect(fullShort).toContain("⎿ line-1");
  expect(fullShort).not.toContain("已折叠");

  const longOut = Array.from({ length: COLLAPSE_THRESHOLD + 10 }, (_, i) => `  row-${i + 1}`).join(
    "\n",
  );
  const collapsed = formatTaskBlock(makeTask(longOut), { collapse: true });
  expect(collapsed).toContain("已折叠 12 行");
  expect(collapsed).toContain("Ctrl+O");
  expect(collapsed).toContain("row-1");
  expect(collapsed).toContain(`row-${COLLAPSE_THRESHOLD + 10}`);

  const expanded = formatTaskBlock(makeTask(longOut), { collapse: false });
  expect(expanded).not.toContain("已折叠");
  expect(expanded).toContain("row-15");
});

test("formatTaskList maps exit codes to semantic badges and formatFromPath handles spaced paths", () => {
  const list = formatTaskList([
    makeTask("", { id: "t1", state: "failed", exitCode: 3, command: "skills scan" }),
    makeTask("", { id: "t2", state: "done", exitCode: 0, command: "doctor" }),
  ]);
  expect(list).toContain("▲ PARTIAL");
  expect(list).toContain("✓ DONE");

  expect(formatFromPath("/tmp/Team Reports/summary.md")).toBe("MD");
  expect(formatFromPath("/tmp/Team Reports/index.html")).toBe("HTML");
  expect(formatFromPath("/tmp/Team Reports/findings.csv")).toBe("CSV");
});
