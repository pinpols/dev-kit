/**
 * Terminal rendering for check rows (replaces Rich). Returns text, never prints.
 *
 * Uses a borderless, narrow-screen-safe layout with subtle hairlines on color
 * TTYs so long paths never break box frames; `--plain` stays byte-stable.
 */
import type { Check } from "../core/status.ts";
import {
  divider,
  fitVisible,
  padVisible,
  palette,
  termWidth,
  tildePath,
  visibleWidth,
} from "./theme.ts";

export function showChecks(rows: Check[], plain: boolean): string {
  if (plain) return rows.map((r) => `${r.status.padEnd(8)} ${r.name}: ${r.detail}`).join("\n");
  const p = palette(false);
  const cols = Math.max(40, termWidth() - 1);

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

  const statusW = 8;
  const nameW = Math.min(28, Math.max(8, ...rows.map((r) => visibleWidth(r.name))) + 2);
  const maxDetail = Math.max(8, ...rows.map((r) => visibleWidth(tildePath(r.detail))));
  const detailW = Math.min(maxDetail, Math.max(12, cols - statusW - nameW - 8));
  const barW = Math.min(Math.max(34, cols - 6), Math.max(40, statusW + nameW + detailW + 4));

  const lines: string[] = [
    `  ${p.brand("DevKit")} ${p.dim("· 环境检查")}`,
    `  ${divider(barW, p)}`,
  ];

  // Count hint frequency: unique per-row hints render inline; repeated hints
  // collapse into a single shared legend at the bottom (no 100× duplicate noise).
  const hintFreq = new Map<string, number>();
  for (const r of rows) {
    if (r.hint && (r.status === "WARN" || r.status === "ERROR")) {
      hintFreq.set(r.hint, (hintFreq.get(r.hint) ?? 0) + 1);
    }
  }
  const sharedHints: string[] = [];
  const seenShared = new Set<string>();

  const counts = { OK: 0, WARN: 0, ERROR: 0, OTHER: 0 };
  for (const r of rows) {
    if (r.status === "OK") counts.OK++;
    else if (r.status === "WARN") counts.WARN++;
    else if (r.status === "ERROR") counts.ERROR++;
    else counts.OTHER++;

    const statusCol = padVisible(fmtStatus(r.status), statusW);
    const nameCol = p.bold(fitVisible(r.name, nameW));
    const detailCol = p.dim(fitVisible(tildePath(r.detail), detailW));
    lines.push(`  ${statusCol}  ${nameCol} ${detailCol}`);
    if (r.hint && (r.status === "WARN" || r.status === "ERROR")) {
      if ((hintFreq.get(r.hint) ?? 0) > 1) {
        if (!seenShared.has(r.hint)) {
          seenShared.add(r.hint);
          sharedHints.push(r.hint);
        }
      } else {
        lines.push(
          `  ${p.border("↳")} ${p.muted(fitVisible(`建议: ${r.hint}`, cols - 6).trimEnd())}`,
        );
      }
    }
  }

  const summaryParts: string[] = [];
  if (counts.OK) summaryParts.push(p.ok(`${counts.OK} 项通过`));
  if (counts.WARN) summaryParts.push(p.warn(`${counts.WARN} 项警告`));
  if (counts.ERROR) summaryParts.push(p.err(`${counts.ERROR} 项异常`));
  if (counts.OTHER) summaryParts.push(p.muted(`${counts.OTHER} 项跳过/信息`));

  lines.push(`  ${divider(barW, p)}`);
  if (summaryParts.length) lines.push(`  ${summaryParts.join(p.dim(" · "))}`);
  for (const h of sharedHints) {
    lines.push(`  ${p.border("↳")} ${p.muted(`图例/建议: ${h}`)}`);
  }
  return lines.join("\n");
}
