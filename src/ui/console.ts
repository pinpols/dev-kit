/** Terminal rendering for check rows (replaces Rich). Returns text, never prints. */
import type { Check } from "../core/status.ts";

const width = (s: string) => Bun.stringWidth(s);
const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - width(s)));

export function showChecks(rows: Check[], plain: boolean): string {
  if (plain) return rows.map((r) => `${r.status.padEnd(8)} ${r.name}: ${r.detail}`).join("\n");
  const icon: Record<string, string> = { OK: "✅", WARN: "⚠️ ", ERROR: "❌" };
  const body = rows.map((r) => [`${icon[r.status] ?? "⏭️ "} ${r.status}`, r.name, r.detail]);
  const head = ["状态", "检查项", "详情"];
  const widths = head.map((h, i) => Math.max(width(h), ...body.map((b) => width(b[i]!))));
  const line = (l: string, m: string, r: string) =>
    l + widths.map((w) => "─".repeat(w + 2)).join(m) + r;
  const row = (cols: string[]) => `│ ${cols.map((c, i) => pad(c, widths[i]!)).join(" │ ")} │`;
  return [
    "DevKit · 环境检查",
    line("┌", "┬", "┐"),
    row(head),
    line("├", "┼", "┤"),
    ...body.map(row),
    line("└", "┴", "┘"),
  ].join("\n");
}
