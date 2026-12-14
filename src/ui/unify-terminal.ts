/**
 * Terminal presentation for `devctl skills unify check/apply`.
 *
 * Pure string renderer (no stdout/stderr I/O). Uses rounded cards, restrained
 * semantic color and `~` shortened paths on color TTYs; degrades cleanly to
 * plain text under `--plain`, `NO_COLOR`, `TERM=dumb`, or pipes.
 */
import type { UnifyResult, UnifyStatus } from "../modules/skills/unify.ts";
import { fitVisible, padVisible, palette, termWidth, tildePath } from "./theme.ts";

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

export function formatUnifyTerminal(
  res: UnifyResult,
  opts: { verbose?: boolean; plain?: boolean } = {},
): string {
  const p = palette(opts.plain);
  const quiet = new Set<UnifyStatus>(["SKIP", "SHARED", "KEEP"]);
  const modeLabel = res.mode === "apply" ? "执行（已备份）" : "预演（只读）";

  const fmtTag = (status: UnifyStatus): string => {
    const label = `[${status.padEnd(8)}]`;
    switch (status) {
      case "OK":
        return p.ok(`✓ ${label}`);
      case "PLAN":
        return p.accent(`→ ${label}`);
      case "CONFLICT":
      case "WARN":
        return p.warn(`▲ ${label}`);
      case "ERROR":
        return p.err(`✖ ${label}`);
      case "SHARED":
        return p.ok(`● ${label}`);
      default:
        return p.muted(`○ ${label}`);
    }
  };

  const padL = p.color ? "  " : "";
  const lines: string[] = [
    `${padL}${p.brand("Skills 重复整理")} ${p.dim("·")} ${res.mode === "apply" ? p.warn(modeLabel) : p.dim(modeLabel)}`,
    `${padL}${p.dim("主仓库:")} ${tildePath(res.master)}`,
  ];

  const shown = res.records.filter(
    (r) => opts.verbose || res.mode === "apply" || !quiet.has(r.status),
  );
  if (shown.length > 0) {
    const cols = Math.max(50, termWidth() - 6);
    const pathW = Math.min(42, Math.max(24, Math.floor(cols * 0.48)));
    const msgW = Math.max(14, cols - pathW - 16);
    lines.push("");
    for (const r of shown) {
      const displayPath = tildePath(r.path);
      const displayMsg = r.message ? r.message.replaceAll(res.master, tildePath(res.master)) : "";
      const pathCol = p.color ? fitVisible(displayPath, pathW) : padVisible(displayPath, 42);
      const msgCol = displayMsg
        ? `  ${p.dim(p.color ? fitVisible(displayMsg, msgW).trimEnd() : displayMsg)}`
        : "";
      lines.push(`${padL}${fmtTag(r.status)} ${p.bold(pathCol)}${msgCol}`);
    }
  }

  const parts = STATUS_LABELS.filter(([k]) => (res.counts[k] ?? 0) > 0).map(([k, label]) => {
    const text = `${label} ${res.counts[k]}`;
    if (k === "OK" || k === "SHARED") return p.ok(text);
    if (k === "PLAN") return p.accent(text);
    if (k === "CONFLICT" || k === "WARN") return p.warn(text);
    if (k === "ERROR") return p.err(text);
    return p.muted(text);
  });

  lines.push("");
  lines.push(`${padL}${p.dim("汇总:")} ${parts.join(p.dim(" · ")) || "无记录"}`);
  if (res.aborted) {
    lines.push(
      `${padL}${p.warn("▲ 已中断:")} 已完成 ${res.completed?.length ?? 0} 项，未执行 ${res.unexecuted?.length ?? 0} 项（已停止后续写入）`,
    );
  }
  if (res.backup_dir) {
    lines.push(`${padL}${p.dim("备份与报告:")} ${tildePath(res.backup_dir)}`);
  } else if (res.mode === "dry-run") {
    const planCount = res.counts.PLAN ?? 0;
    lines.push(
      planCount > 0
        ? `${padL}${p.dim("下一步:")} 确认无误后执行 ${p.accent("devctl skills unify apply --yes")} ${p.dim(`（共 ${planCount} 项可合并）`)}`
        : `${padL}${p.dim("状态:")} ${p.ok("无需合并")}`,
    );
  }
  return lines.join("\n");
}
