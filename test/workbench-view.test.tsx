/**
 * Render-level regression tests for the inline workbench.
 *
 * `renderToString` is synchronous and never touches stdout, so these tests can
 * pin the full text layout (cat stage, task bar, notice, confirm card,
 * candidate dropdown) without a pseudo-terminal. Fixtures are plain text and
 * only rewritten with `DEVKIT_ACCEPT_WORKBENCH=1` after reviewing the diff.
 */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToString } from "ink";
import { cloneElement, type ReactElement } from "react";
import { stripAnsi } from "../src/ui/theme.ts";
import type { TaskRecord } from "../src/workbench/tasks.ts";
import {
  type WorkbenchMascot,
  WorkbenchView,
  type WorkbenchViewProps,
} from "../src/workbench/workbench-view.tsx";

const FIXTURES = join(import.meta.dir, "fixtures", "workbench-view");
const accept = process.env.DEVKIT_ACCEPT_WORKBENCH === "1";

const mascot: WorkbenchMascot = {
  tick: 3,
  enabled: true,
  style: "chibi",
  hat: "crown",
  moodOverride: null,
  isSleeping: false,
  petFrame: undefined,
};

function baseProps(overrides: Partial<WorkbenchViewProps> = {}): WorkbenchViewProps {
  return {
    cols: 100,
    spin: "⠋",
    runningTasks: [],
    histPos: -1,
    history: [],
    pendingConfirm: null,
    confirmBuf: "",
    modulePath: [],
    buf: "",
    cursor: 0,
    recentReports: [],
    notice: null,
    quickIdx: -1,
    cwdSwitched: false,
    currentCwd: "/home/tester",
    items: [],
    selected: 0,
    mascot,
    ...overrides,
  };
}

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: "01",
    command: "skills scan --inventory-only",
    argv: ["skills", "scan"],
    state: "running",
    startedAt: Date.now() - 65_000,
    progress: "⠹ 12/20 (60%) · 缓存 8",
    stdout: "",
    stderr: "",
    controller: new AbortController(),
    ...overrides,
  };
}

interface Scenario {
  name: string;
  cols: number;
  node: ReactElement;
  expect: string[];
}

const scenarios: Scenario[] = [
  {
    name: "idle-cat",
    cols: 100,
    node: (
      <WorkbenchView
        {...baseProps({
          notice: { tone: "ok", text: "已记录复核 review-01" },
          quickIdx: 1,
        })}
      />
    ),
    expect: ["已记录复核", "❯", "◕"],
  },
  {
    name: "running-tasks",
    cols: 112,
    node: (
      <WorkbenchView
        {...baseProps({
          runningTasks: [
            task(),
            task({ id: "02", command: "skills scan --engine nvidia", progress: "⠼ 3/20 (15%)" }),
          ],
          history: ["/doctor", "/status", "/skills scan"],
          histPos: 1,
        })}
      />
    ),
    expect: ["skills scan --inventory-only", "进行中", "History 2/3", "60%", "15%"],
  },
  {
    name: "confirm-card",
    cols: 96,
    node: (
      <WorkbenchView
        {...baseProps({
          pendingConfirm: {
            command: "skills isolate apply --plan plan-1 --yes",
            operation: "执行隔离计划 plan-1",
            descriptor: {
              summary: "执行隔离计划 plan-1",
              risk: "high",
              targets: ["/home/tester/.claude/skills/demo"],
              backup: "/home/tester/.local/share/devkit/quarantine",
              rollback: "可通过 skills isolate restore 恢复原路径",
            },
            resolve: () => {},
          },
          confirmBuf: "ye",
        })}
      />
    ),
    expect: ["执行隔离计划 plan-1", "高风险写入", "ye", "回滚", "输入 yes 确认 [默认取消]"],
  },
  {
    name: "candidate-picker",
    cols: 80,
    node: (
      <WorkbenchView
        {...baseProps({
          buf: "/sk",
          cursor: 3,
          items: [
            ["/skills", "Skills 安全审计"],
            ["/skills scan", "盘点并扫描"],
            ["/storage", "SQLite 检查与快照"],
          ],
          selected: 1,
        })}
      />
    ),
    expect: ["/skills scan", "↑↓ 选择", "Tab/Enter"],
  },
  {
    name: "narrow-mini-cat",
    cols: 84,
    node: (
      <WorkbenchView
        {...baseProps({
          mascot: { ...mascot, enabled: true, style: "sit" },
        })}
      />
    ),
    expect: ["◕"],
  },
  {
    name: "narrow-70-candidates",
    cols: 70,
    node: (
      <WorkbenchView
        {...baseProps({
          buf: "/sk",
          cursor: 3,
          items: [
            ["/skills", "Skills 安全审计"],
            ["/skills scan", "盘点并扫描"],
          ],
          selected: 1,
        })}
      />
    ),
    expect: ["/skills scan", "↑↓ 选择"],
  },
  {
    name: "minimal-48",
    cols: 48,
    node: (
      <WorkbenchView
        {...baseProps({
          mascot: { ...mascot, enabled: true },
        })}
      />
    ),
    expect: ["❯", "Esc×2"],
  },
  {
    name: "scan-stages",
    cols: 100,
    node: (
      <WorkbenchView
        {...baseProps({
          runningTasks: [
            task({
              command: "/skills scan",
              scanStages: [
                { id: "discover", label: "资产发现", status: "done", detail: "12 个目录" },
                { id: "dedup", label: "内容去重", status: "done", detail: "10 个独立资产" },
                { id: "cache", label: "缓存检查", status: "done", detail: "4 个命中" },
                { id: "scan", label: "双引擎扫描", status: "active", completed: 6, total: 12 },
                { id: "summarize", label: "风险汇总", status: "pending" },
                { id: "report", label: "报告生成", status: "pending" },
              ],
            }),
          ],
        })}
      />
    ),
    expect: ["资产发现", "内容去重", "缓存检查", "双引擎扫描", "6/12", "风险汇总", "报告生成"],
  },
];

test("workbench text layouts match reviewed fixtures", () => {
  mkdirSync(FIXTURES, { recursive: true });
  for (const scenario of scenarios) {
    const node = cloneElement(scenario.node as ReactElement<WorkbenchViewProps>, {
      cols: scenario.cols,
    });
    // Elapsed time is wall-clock dependent; pin it so the layout snapshot
    // cannot flake when the runner is slow between module load and render.
    const rendered = stripAnsi(renderToString(node, { columns: scenario.cols })).replace(
      /\(\d+:\d{2}\)/g,
      "(ELAPSED)",
    );
    for (const needle of scenario.expect) expect(rendered, scenario.name).toContain(needle);
    const path = join(FIXTURES, `${scenario.name}.txt`);
    if (accept) {
      writeFileSync(path, rendered);
      continue;
    }
    expect(rendered, `${scenario.name} (run DEVKIT_ACCEPT_WORKBENCH=1 to accept)`).toBe(
      readFileSync(path, "utf8"),
    );
  }
});
