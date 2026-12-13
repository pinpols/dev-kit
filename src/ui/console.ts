/** Terminal rendering for check rows (replaces Rich). Returns text, never prints. */
import type { Check } from "../core/status.ts";
import { padVisible, palette, visibleWidth } from "./theme.ts";

export function showChecks(rows: Check[], plain: boolean): string {
  if (plain) return rows.map((r) => `${r.status.padEnd(8)} ${r.name}: ${r.detail}`).join("\n");
  const p = palette(false);

  const fmtStatus = (status: string): string => {
    switch (status) {
      case "OK":
        return p.ok("✓ OK");
      case "WARN":
        return p.warn("▲ WARN");
      case "ERROR":
        return p.err("✖ ERROR");
      case "INFO":
        return p.info("◆ INFO");
      default:
        return p.muted(`○ ${status}`);
    }
  };

  const body = rows.map((r) => [fmtStatus(r.status), p.bold(r.name), p.dim(r.detail)]);
  const head = [p.dim("状态"), p.dim("检查项"), p.dim("详情")];
  const widths = head.map((h, i) =>
    Math.max(visibleWidth(h), ...body.map((b) => visibleWidth(b[i]!))),
  );

  const totalInner = widths.reduce((a, b) => a + b, 0) + widths.length * 3 - 1;
  const title = "DevKit · 环境检查";
  const topBar = Math.max(1, totalInner - visibleWidth(title) - 3);
  const top = `${p.dim("╭─")} ${p.brand(title)} ${p.dim(`${"─".repeat(topBar)}╮`)}`;
  const sep = p.dim(`├${widths.map((w) => "─".repeat(w + 2)).join("┼")}┤`);
  const bot = p.dim(`╰${widths.map((w) => "─".repeat(w + 2)).join("┴")}╯`);
  const renderRow = (cols: string[]) =>
    `${p.dim("│")} ${cols.map((c, i) => padVisible(c, widths[i]!)).join(p.dim(" │ "))} ${p.dim("│")}`;

  const counts = { OK: 0, WARN: 0, ERROR: 0, OTHER: 0 };
  for (const r of rows) {
    if (r.status === "OK") counts.OK++;
    else if (r.status === "WARN") counts.WARN++;
    else if (r.status === "ERROR") counts.ERROR++;
    else counts.OTHER++;
  }
  const summaryParts: string[] = [];
  if (counts.OK) summaryParts.push(p.ok(`${counts.OK} 项通过`));
  if (counts.WARN) summaryParts.push(p.warn(`${counts.WARN} 项警告`));
  if (counts.ERROR) summaryParts.push(p.err(`${counts.ERROR} 项异常`));
  if (counts.OTHER) summaryParts.push(p.muted(`${counts.OTHER} 项跳过/信息`));

  return [
    top,
    renderRow(head),
    sep,
    ...body.map(renderRow),
    bot,
    summaryParts.length ? `  ${summaryParts.join(p.dim(" · "))}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
