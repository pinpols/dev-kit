/** Backup report files and plain-text summary formatting for `skills unify`. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { csvLine, md } from "../../core/report.ts";
import type { UnifyResult, UnifyStatus } from "./unify-signature.ts";

export function writeBackupSummary(dir: string, res: Omit<UnifyResult, "exitCode">): void {
  const lines = res.records.map(
    (r) => `[${r.status}] ${r.path}${r.message ? ` ${r.message}` : ""}`,
  );
  writeFileSync(join(dir, "unify.log"), `${lines.join("\n")}\n`, "utf8");

  const summary = [
    "# DevKit Skills Unify",
    "",
    `- 模式：${res.mode}`,
    `- 主仓库：${md(res.master)}`,
    `- 备份目录：${md(res.backup_dir ?? "-")}`,
    "",
    "| 状态 | 路径 | 说明 |",
    "|---|---|---|",
    ...res.records.map((r) => `| ${md(r.status)} | ${md(r.path)} | ${md(r.message)} |`),
    "",
  ].join("\n");
  writeFileSync(join(dir, "summary.md"), summary, "utf8");

  const csvRows = [
    csvLine(["status", "path", "message"]),
    ...res.records.map((r) => csvLine([r.status, r.path, r.message])),
  ];
  writeFileSync(join(dir, "results.csv"), `\ufeff${csvRows.join("")}`, "utf8");
}

const STATUS_LABELS: ReadonlyArray<[UnifyStatus, string]> = [
  ["PLAN", "待合并"],
  ["OK", "已合并"],
  ["CONFLICT", "冲突保留"],
  ["SHARED", "已共享"],
  ["KEEP", "原样保留"],
  ["SKIP", "跳过"],
  ["WARN", "警告"],
  ["ERROR", "错误"],
];

export function formatUnifyText(res: UnifyResult, opts: { verbose?: boolean } = {}): string {
  const quiet = new Set<UnifyStatus>(["SKIP", "SHARED", "KEEP"]);
  const modeLabel = res.mode === "apply" ? "执行（已备份）" : "预演（只读）";
  const lines: string[] = [`Skills 重复整理 · ${modeLabel}`, `主仓库: ${res.master}`];

  const shown = res.records.filter(
    (r) => opts.verbose || res.mode === "apply" || !quiet.has(r.status),
  );
  if (shown.length > 0) {
    lines.push("");
    for (const r of shown) {
      lines.push(`[${r.status.padEnd(8)}] ${r.path}${r.message ? `  ${r.message}` : ""}`);
    }
  }

  const parts = STATUS_LABELS.filter(([k]) => (res.counts[k] ?? 0) > 0).map(
    ([k, label]) => `${label} ${res.counts[k]}`,
  );
  lines.push("");
  lines.push(`汇总: ${parts.join(" · ") || "无记录"}`);
  if (res.backup_dir) {
    lines.push(`备份与报告: ${res.backup_dir}`);
  } else if (res.mode === "dry-run") {
    const planCount = res.counts.PLAN ?? 0;
    lines.push(
      planCount > 0
        ? `下一步: 确认无误后执行 devctl skills unify apply --yes（共 ${planCount} 项可合并）`
        : "状态: 无需合并",
    );
  }
  return lines.join("\n");
}
