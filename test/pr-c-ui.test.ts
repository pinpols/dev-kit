import { describe, expect, test } from "bun:test";
import { formatScanStages, renderProgressBar } from "../src/ui/scan-stage.ts";
import { formatTaskBlock, type TaskRecord } from "../src/ui/task-block.ts";
import { deriveLayoutTier } from "../src/workbench/layout-tier.ts";

describe("PR-C UI upgrades (responsive layout, scan stage progress, risk-priority folding)", () => {
  test("UI4: deriveLayoutTier adapts cleanly across 5 terminal width breakpoints", () => {
    expect(deriveLayoutTier(132)).toEqual({
      tier: "wide",
      showFullMascot: true,
      showMiniMascot: false,
      showDescriptions: true,
      showQuickBar: true,
    });
    expect(deriveLayoutTier(108).tier).toBe("standard");
    expect(deriveLayoutTier(90)).toMatchObject({
      tier: "compact",
      showFullMascot: false,
      showMiniMascot: true,
    });
    expect(deriveLayoutTier(70)).toMatchObject({
      tier: "narrow",
      showFullMascot: false,
      showMiniMascot: false,
      showDescriptions: false,
    });
    expect(deriveLayoutTier(48)).toMatchObject({
      tier: "minimal",
      showQuickBar: false,
    });
  });

  test("UI2: formatScanStages renders structured business phases and progress bars", () => {
    expect(renderProgressBar(7, 14, 14)).toBe("███████░░░░░░░");
    const out = formatScanStages([
      { id: "discover", label: "资产发现", status: "done", detail: "85 个目录" },
      { id: "cache", label: "缓存检查", status: "done", detail: "48 个命中" },
      { id: "scan", label: "双引擎扫描", status: "active", completed: 19, total: 28 },
      { id: "report", label: "报告生成", status: "pending" },
    ]);
    expect(out).toContain("✓ 资产发现  85 个目录");
    expect(out).toContain("⠹ 双引擎扫描");
    expect(out).toContain("19/28");
    expect(out).toContain("○ 报告生成");
  });

  test("UI2: formatTaskBlock surfaces HIGH/WARN findings from folded middle instead of hiding them", () => {
    const lines = [
      ...Array.from({ length: 12 }, (_, i) => `INFO row-${i}`),
      "HIGH demo-skill 检测到高风险行为",
      "WARN agent-helper 分析器执行不完整",
      ...Array.from({ length: 10 }, (_, i) => `INFO tail-${i}`),
    ];
    const task: TaskRecord = {
      id: "t9",
      command: "/skills scan",
      argv: ["skills", "scan"],
      state: "failed",
      startedAt: 1000,
      finishedAt: 3000,
      exitCode: 3,
      progress: "",
      stdout: lines.join("\n"),
      stderr: "",
      controller: new AbortController(),
    };
    const collapsed = formatTaskBlock(task, { collapse: true });
    expect(collapsed).toContain("▲ 部分不完整");
    expect(collapsed).toContain("HIGH demo-skill 检测到高风险行为");
    expect(collapsed).toContain("WARN agent-helper 分析器执行不完整");
    expect(collapsed).toContain("已折叠");
  });
});
