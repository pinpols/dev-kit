/**
 * Pure terminal renderers for completed task blocks (with `⎿` tree connector
 * and smart collapse), task tables, and report path extraction.
 *
 * Shared across workbench UI and tests; zero stdout/stderr I/O.
 */
import { extname } from "node:path";
import type { ReportArtifact } from "../core/result.ts";
import type { ScanStageState } from "./scan-stage.ts";
import { stripAnsi } from "./theme.ts";

export type TaskState = "running" | "done" | "failed" | "cancelled";

export interface TaskRecord {
  id: string;
  command: string;
  argv: string[];
  state: TaskState;
  startedAt: number;
  finishedAt?: number;
  exitCode?: number;
  progress: string;
  scanStages?: ScanStageState[];
  stdout: string;
  stderr: string;
  reports?: ReportArtifact[];
  outputEvicted?: boolean;
  controller: AbortController;
}

export function formatElapsed(startedAt: number, finishedAt?: number): string {
  const secs = Math.max(0, Math.floor(((finishedAt ?? Date.now()) - startedAt) / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export const COLLAPSE_THRESHOLD = 16;
export const COLLAPSE_HEAD = 10;
export const COLLAPSE_TAIL = 4;

export interface SessionReport {
  taskId: string;
  command: string;
  path: string;
  format: string;
}

export function formatFromPath(path: string): string {
  const ext = extname(path).toLowerCase();
  if (ext === ".html") return "HTML";
  if (ext === ".md") return "MD";
  if (ext === ".csv") return "CSV";
  return "FILE";
}

function riskSeverityRank(line: string): number {
  // Strip ANSI color codes before matching word boundaries so colored CRITICAL/HIGH
  // labels are never missed, while callers still render the original colored line.
  const plain = stripAnsi(line);
  if (/\bCRITICAL\b/.test(plain)) return 0;
  if (/\bHIGH\b/.test(plain)) return 1;
  if (/\bERROR\b|✕/.test(plain)) return 2;
  if (/\bFAIL\b/.test(plain)) return 3;
  if (/\bWARN\b|▲/.test(plain)) return 4;
  return -1;
}

/**
 * Extract up to `limit` highest-severity risk/warning lines ordered strictly by
 * severity (`CRITICAL > HIGH > ERROR > FAIL > WARN`), stable within the same tier.
 */
export function extractPriorityRiskLines(lines: readonly string[], limit = 4): string[] {
  const ranked: Array<{ line: string; rank: number; idx: number }> = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!;
    const rank = riskSeverityRank(line);
    if (rank >= 0) ranked.push({ line, rank, idx });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.idx - b.idx);
  return ranked.slice(0, limit).map((r) => r.line);
}

/** Format a completed task block with status badge, `⎿` tree connector, and optional smart collapse. */
export function formatTaskBlock(task: TaskRecord, opts: { collapse?: boolean } = {}): string {
  const collapse = opts.collapse ?? true;
  const dot =
    task.state === "done"
      ? "\x1b[38;2;52;211;153m●\x1b[0m"
      : task.state === "cancelled" || task.exitCode === 1 || task.exitCode === 3
        ? "\x1b[38;2;251;191;36m●\x1b[0m"
        : "\x1b[38;2;244;63;94m●\x1b[0m";
  const statusBadge =
    task.state === "done"
      ? "\x1b[38;2;52;211;153m✓ 完成\x1b[0m"
      : task.state === "cancelled"
        ? "\x1b[38;2;251;191;36m⊘ 已取消\x1b[0m"
        : task.exitCode === 1
          ? "\x1b[38;2;251;191;36m▲ 发现风险\x1b[0m"
          : task.exitCode === 3
            ? "\x1b[38;2;251;191;36m▲ 部分不完整\x1b[0m"
            : `\x1b[38;2;244;63;94m✕ 失败 (${task.exitCode ?? 2})\x1b[0m`;
  const elapsed = `\x1b[38;2;100;116;139m(${formatElapsed(task.startedAt, task.finishedAt)})\x1b[0m`;
  const header = `  ${dot} \x1b[1;38;2;248;250;252m${task.command}\x1b[0m  ${statusBadge}  ${elapsed}`;
  const parts = [header];

  const bodyRaw = [
    task.stdout.trimEnd(),
    task.stderr.trimEnd() ? `\x1b[38;2;244;63;94m${task.stderr.trimEnd()}\x1b[0m` : "",
  ]
    .filter(Boolean)
    .join("\n");

  if (bodyRaw) {
    const bodyLines = bodyRaw.split("\n");
    const connector = "\x1b[38;2;71;85;105m⎿\x1b[0m";
    const renderBodyLine = (line: string, first: boolean) =>
      first
        ? `  ${connector} ${line.trimStart()}`
        : `    ${line.startsWith("  ") ? line.slice(2) : line}`;

    if (collapse && bodyLines.length > COLLAPSE_THRESHOLD) {
      const headLines = bodyLines.slice(0, COLLAPSE_HEAD);
      const middleLines = bodyLines.slice(COLLAPSE_HEAD, -COLLAPSE_TAIL);
      const tailLines = bodyLines.slice(-COLLAPSE_TAIL);
      const priorityMiddle = extractPriorityRiskLines(middleLines, 4);
      const hidden = Math.max(0, middleLines.length - priorityMiddle.length);

      headLines.forEach((l, idx) => {
        parts.push(renderBodyLine(l, idx === 0));
      });
      for (const l of priorityMiddle) {
        parts.push(renderBodyLine(l, false));
      }
      if (hidden > 0) {
        parts.push(
          `    \x1b[38;2;100;116;139m… 已折叠 ${hidden} 行 · 按 Ctrl+O 展开全部（或 tasks show ${task.id}）\x1b[0m`,
        );
      }
      for (const l of tailLines) {
        parts.push(renderBodyLine(l, false));
      }
    } else {
      bodyLines.forEach((l, idx) => {
        parts.push(renderBodyLine(l, idx === 0));
      });
    }
  }
  return parts.join("\n");
}

/** Format the `/tasks` session overview table with semantic exit-code badges. */
export function formatTaskList(tasks: readonly TaskRecord[]): string {
  const rows = tasks.map((t) => {
    const badge =
      t.state === "running"
        ? "\x1b[38;2;56;189;248m● RUNNING  \x1b[0m"
        : t.state === "done"
          ? "\x1b[38;2;52;211;153m✓ DONE     \x1b[0m"
          : t.state === "cancelled"
            ? "\x1b[38;2;251;191;36m⊘ CANCELLED\x1b[0m"
            : t.exitCode === 1
              ? "\x1b[38;2;251;191;36m▲ RISK     \x1b[0m"
              : t.exitCode === 3
                ? "\x1b[38;2;251;191;36m▲ PARTIAL  \x1b[0m"
                : "\x1b[38;2;244;63;94m✕ FAILED   \x1b[0m";
    const detail =
      t.state === "running"
        ? t.progress.replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*/, "")
        : t.exitCode === 0
          ? "正常完成"
          : t.exitCode === 1
            ? "发现风险或警告"
            : t.exitCode === 3
              ? "部分不完整"
              : `退出码 ${t.exitCode ?? 2}`;
    return `  ${t.id.padEnd(4)} ${badge} ${t.command.padEnd(22)} ${formatElapsed(t.startedAt, t.finishedAt).padEnd(6)} \x1b[38;2;148;163;184m${detail}\x1b[0m`;
  });
  return `  \x1b[1;38;2;248;250;252m会话任务列表\x1b[0m \x1b[38;2;100;116;139m(tasks cancel [id] · tasks show <id>)\x1b[0m\n${rows.join("\n")}`;
}
