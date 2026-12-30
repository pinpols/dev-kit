/**
 * Lightweight in-memory foreground-session task manager (design §13.2.3 Stage F).
 *
 * Allows non-mutating commands (e.g. `/skills scan`, `/doctor`, `/skills unify check`)
 * to run without blocking the workbench input bar. Every task owns its own
 * `AbortController` so `Ctrl-C`, `/tasks cancel`, and `/exit` cleanly terminate
 * child process groups via `core/runner.ts`. Zero daemons, zero persistence.
 *
 * Memory bounds:
 *   - Running tasks are never evicted.
 *   - Completed tasks are capped by both count (`maxCompleted`) and total
 *     retained stdout/stderr bytes (`maxTotalBytes`), evicting oldest outputs
 *     while preserving summaries, exit codes, and structured `reports`.
 *   - Progress updates are throttled (`progressThrottleMs`) to avoid React
 *     re-render thrashing during fast scans.
 */
import type { ReportArtifact } from "../core/result.ts";
import { formatElapsed, type TaskRecord, type TaskState } from "../ui/task-block.ts";
import { stripAnsi } from "../ui/theme.ts";

export { formatElapsed, type TaskRecord, type TaskState };

export type TaskListener = (task: TaskRecord, event: "start" | "progress" | "finish") => void;

export interface TaskRunResult {
  code: number;
  stdout: string;
  stderr: string;
  reports?: ReportArtifact[];
}

export interface TaskManagerOptions {
  maxCompleted?: number;
  maxTotalBytes?: number;
  progressThrottleMs?: number;
}

const DEFAULT_MAX_COMPLETED = 50;
const DEFAULT_MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const DEFAULT_PROGRESS_THROTTLE_MS = 50;

function cleanProgressLine(raw: string): string {
  const plain = stripAnsi(raw).replace(/\r/g, "").trim();
  const last = plain.split("\n").filter(Boolean).pop() ?? "";
  return last.trim();
}

export class TaskManager {
  private seq = 0;
  private readonly records: TaskRecord[] = [];
  private readonly listeners = new Set<TaskListener>();
  private readonly maxCompleted: number;
  private readonly maxTotalBytes: number;
  private readonly progressThrottleMs: number;

  constructor(opts: TaskManagerOptions = {}) {
    this.maxCompleted = Math.max(1, opts.maxCompleted ?? DEFAULT_MAX_COMPLETED);
    this.maxTotalBytes = Math.max(1024, opts.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES);
    this.progressThrottleMs = Math.max(0, opts.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS);
  }

  subscribe(fn: TaskListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(task: TaskRecord, event: "start" | "progress" | "finish"): void {
    for (const fn of this.listeners) fn(task, event);
  }

  private enforceMemoryBudget(): void {
    // 1. Cap completed task count (oldest completed first; never evict running tasks).
    let completedCount = this.records.filter((r) => r.state !== "running").length;
    if (completedCount > this.maxCompleted) {
      for (let i = 0; i < this.records.length && completedCount > this.maxCompleted; ) {
        if (this.records[i]!.state !== "running") {
          this.records.splice(i, 1);
          completedCount--;
        } else {
          i++;
        }
      }
    }

    // 2. Cap total retained stdout+stderr bytes across completed tasks, preserving
    //    task metadata & structured `reports` while trimming oldest outputs first.
    let totalBytes = 0;
    for (const r of this.records) {
      if (r.state !== "running") totalBytes += r.stdout.length + r.stderr.length;
    }
    if (totalBytes <= this.maxTotalBytes) return;

    for (const r of this.records) {
      if (totalBytes <= this.maxTotalBytes) break;
      if (r.state === "running" || r.outputEvicted) continue;
      const before = r.stdout.length + r.stderr.length;
      if (before === 0) continue;
      const firstLine = r.stdout.split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
      const summary = firstLine
        ? `${firstLine.slice(0, 160)}\n[历史输出已按内存预算折叠；报告与状态已保留]`
        : "[历史输出已按内存预算折叠；报告与状态已保留]";
      r.stdout = summary;
      r.stderr = r.stderr ? `${r.stderr.slice(0, 160)}…` : "";
      r.outputEvicted = true;
      totalBytes -= before - (r.stdout.length + r.stderr.length);
    }
  }

  start(
    command: string,
    argv: string[],
    runner: (ctx: { signal: AbortSignal; progress: (t: string) => void }) => Promise<TaskRunResult>,
  ): TaskRecord {
    const id = `t${++this.seq}`;
    const controller = new AbortController();
    const record: TaskRecord = {
      id,
      command,
      argv,
      state: "running",
      startedAt: Date.now(),
      progress: "启动中…",
      stdout: "",
      stderr: "",
      reports: [],
      controller,
    };
    this.records.push(record);
    this.emit(record, "start");

    let lastProgressAt = 0;
    const progress = (chunk: string) => {
      if (record.state !== "running") return;
      const line = cleanProgressLine(chunk);
      if (!line) return;
      record.progress = line;
      const now = Date.now();
      if (this.progressThrottleMs === 0 || now - lastProgressAt >= this.progressThrottleMs) {
        lastProgressAt = now;
        this.emit(record, "progress");
      }
    };

    void runner({ signal: controller.signal, progress })
      .then((res) => {
        record.finishedAt = Date.now();
        record.exitCode = res.code;
        record.stdout = res.stdout;
        record.stderr = res.stderr;
        record.reports = res.reports ?? [];
        if (controller.signal.aborted || res.code === 130) {
          record.state = "cancelled";
        } else {
          record.state = res.code === 0 ? "done" : "failed";
        }
        this.enforceMemoryBudget();
        this.emit(record, "finish");
      })
      .catch((err) => {
        record.finishedAt = Date.now();
        record.exitCode = controller.signal.aborted ? 130 : 3;
        record.stderr = String((err as Error)?.message ?? err);
        record.state = controller.signal.aborted ? "cancelled" : "failed";
        this.enforceMemoryBudget();
        this.emit(record, "finish");
      });

    return record;
  }

  list(): readonly TaskRecord[] {
    return this.records;
  }

  running(): TaskRecord[] {
    return this.records.filter((r) => r.state === "running");
  }

  get(id: string): TaskRecord | undefined {
    return this.records.find((r) => r.id === id);
  }

  cancel(id?: string): TaskRecord | null {
    const target = id
      ? this.records.find((r) => r.id === id && r.state === "running")
      : [...this.records].reverse().find((r) => r.state === "running");
    if (!target) return null;
    target.controller.abort();
    target.progress = "正在取消…";
    this.emit(target, "progress");
    return target;
  }

  cancelAll(): void {
    for (const r of this.records) {
      if (r.state === "running") r.controller.abort();
    }
  }
}
