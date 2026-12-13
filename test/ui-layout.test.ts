import { expect, test } from "bun:test";
import { renderPipeline, renderTable, renderTree } from "../src/ui/layout.ts";

test("renderTable renders horizontal table on wide screens and vertical cards on narrow screens", () => {
  const headers = ["模块", "状态", "说明"];
  const rows = [
    ["skills", "OK", "双引擎安全审计与整理"],
    ["git", "WARN", "发现未推送提交"],
  ];

  const wide = renderTable(headers, rows, { plain: true, width: 100 });
  expect(wide).toContain("模块");
  expect(wide).toContain("───");
  expect(wide).toContain("skills");
  expect(wide).toContain("发现未推送提交");

  const narrow = renderTable(headers, rows, { plain: true, width: 32 });
  expect(narrow).toContain("模块");
  expect(narrow).toContain("skills");
  expect(narrow).toContain("发现未推送提交");
  // Vertical mode repeats each header label per row
  expect(narrow.split("模块").length - 1).toBe(2);
});

test("renderPipeline renders horizontal flow on wide screens and vertical timeline on narrow screens", () => {
  const steps = [
    { label: "盘点", status: "ok" as const, detail: "85" },
    { label: "缓存", status: "ok" as const, detail: "命中 60" },
    { label: "双引擎", status: "warn" as const, detail: "63/85" },
    { label: "报告", status: "ok" as const },
  ];

  const wide = renderPipeline(steps, { plain: true, width: 110 });
  expect(wide).toContain("──▶");
  expect(wide).toContain("[✓ 盘点 85]");
  expect(wide).toContain("[▲ 双引擎 63/85]");

  const narrow = renderPipeline(steps, { plain: true, width: 40 });
  expect(narrow).not.toContain("──▶");
  expect(narrow).toContain("│");
  expect(narrow).toContain("✓ 盘点");
  expect(narrow).toContain("▲ 双引擎");
});

test("renderTree renders nested branches with ├── and └── connectors", () => {
  const tree = renderTree(
    {
      label: "~/.cc-switch/skills/agent-browser",
      children: [
        { label: ".claude/skills/agent-browser", badge: "SHARED" },
        {
          label: ".qoder/skills/agent-browser",
          badge: "PLAN",
          children: [{ label: "SKILL.md", detail: "verified" }],
        },
      ],
    },
    { plain: true },
  );

  expect(tree).toContain("├── .claude/skills/agent-browser  SHARED");
  expect(tree).toContain("└── .qoder/skills/agent-browser  PLAN");
  expect(tree).toContain("    └── SKILL.md  verified");
});
