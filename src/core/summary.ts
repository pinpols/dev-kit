/** A dashboard must never initialize storage or treat history as live health. */
import { Database as BunDatabase } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

export function latest(path: string): Record<string, unknown> {
  let isFile = false;
  try {
    isFile = statSync(path).isFile();
  } catch {}
  if (!isFile) return { state: "unchecked" };
  // Readers must not silently ignore uncheckpointed changes.
  if (["-wal", "-journal"].some((s) => existsSync(path + s))) return { state: "busy" };
  const db = new BunDatabase(resolve(path), { readonly: true });
  let row: any;
  try {
    row = db
      .query(
        "SELECT finished_at,status,summary_json FROM runs WHERE module='skills' ORDER BY started_at DESC,rowid DESC LIMIT 1",
      )
      .get();
  } finally {
    db.close();
  }
  if (!row) return { state: "unchecked" };
  if (!row.finished_at) return { state: "incomplete" };
  const when = parseAware(row.finished_at);
  const summary = JSON.parse(row.summary_json || "{}");
  if (typeof summary !== "object" || summary === null || Array.isArray(summary) || when === null) {
    throw new Error("invalid summary");
  }
  let state = Date.now() - when.getTime() > 86_400_000 ? "stale" : "recent";
  if (row.status !== "ok") state = "incomplete";
  const out: Record<string, unknown> = { state, finished_at: isoWithOffset(row.finished_at, when) };
  for (const k of ["skills", "review_count", "complete_count"]) {
    if (Number.isInteger(summary[k])) out[k] = summary[k];
  }
  return out;
}

function parseAware(text: string): Date | null {
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(text)) return null;
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Python's datetime.isoformat() keeps the original offset. */
function isoWithOffset(text: string, _when: Date): string {
  return text.replace(/Z$/, "+00:00");
}

export function describe(data: Record<string, unknown>): string {
  const label: Record<string, string> = {
    unchecked: "未检查",
    busy: "数据库有未合并日志，未读取",
    incomplete: "上次任务未完成",
    stale: "已超过 24 小时",
    recent: "24 小时内",
    unavailable: "无法读取",
  };
  const details = Object.entries(data)
    .filter(([k]) => k !== "state")
    .map(([k, v]) => `${k}=${v}`)
    .join(" · ");
  return `Skills 历史 · ${label[data.state as string]}${details ? ` · ${details}` : ""}（非当前安全结论）`;
}
