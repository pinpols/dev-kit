/**
 * Lightweight in-memory foreground-session task manager (design §13.2.3 Stage F).
 *
 * Allows non-mutating commands (e.g. `/skills scan`, `/doctor`, `/skills unify check`)
 * to run without blocking the workbench input bar. Every task owns its own
 * `AbortController` so `Ctrl-C`, `/tasks cancel`, and `/exit` cleanly terminate
 * child process groups via `core/runner.ts`. Zero daemons, zero persistence.
 */
import { stripAnsi } from "../ui/theme.ts";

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
  stdout: string;
  stderr: string;
  controller: AbortController;
}

export type TaskListener = (task: TaskRecord, event: "start" | "progress" | "finish") => void;

export interface TaskRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function cleanProgressLine(raw: string): string {
  const plain = stripAnsi(raw).replace(/\r/g, "").trim();
  const last = plain.split("\n").filter(Boolean).pop() ?? "";
  return last.trim();
}

export class TaskManager {
  private seq = 0;
  private readonly records: TaskRecord[] = [];
  private readonly listeners = new Set<TaskListener>();

  subscribe(fn: TaskListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(task: TaskRecord, event: "start" | "progress" | "finish"): void {
    for (const fn of this.listeners) fn(task, event);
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
      controller,
    };
    this.records.push(record);
    this.emit(record, "start");

    const progress = (chunk: string) => {
      if (record.state !== "running") return;
      const line = cleanProgressLine(chunk);
      if (line) {
        record.progress = line;
        this.emit(record, "progress");
      }
    };

    void runner({ signal: controller.signal, progress })
      .then((res) => {
        record.finishedAt = Date.now();
        record.exitCode = res.code;
        record.stdout = res.stdout;
        record.stderr = res.stderr;
        if (controller.signal.aborted || res.code === 130) {
          record.state = "cancelled";
        } else {
          record.state = res.code === 0 ? "done" : "failed";
        }
        this.emit(record, "finish");
      })
      .catch((err) => {
        record.finishedAt = Date.now();
        record.exitCode = controller.signal.aborted ? 130 : 3;
        record.stderr = String((err as Error)?.message ?? err);
        record.state = controller.signal.aborted ? "cancelled" : "failed";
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

export function formatElapsed(startedAt: number, finishedAt?: number): string {
  const secs = Math.max(0, Math.floor(((finishedAt ?? Date.now()) - startedAt) / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
