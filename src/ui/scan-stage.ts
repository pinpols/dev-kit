/**
 * Structured business-stage progress formatting for `skills scan`.
 * Pure renderer over existing scan stage counters (zero extra probing).
 */

export type ScanStageId = "discover" | "dedup" | "cache" | "scan" | "summarize" | "report";

export interface ScanStageState {
  id: ScanStageId;
  label: string;
  status: "pending" | "active" | "done" | "warn" | "skipped";
  detail?: string;
  completed?: number;
  total?: number;
}

export function renderProgressBar(completed: number, total: number, width = 14): string {
  if (total <= 0) return "░".repeat(width);
  const ratio = Math.max(0, Math.min(1, completed / total));
  const filled = Math.round(ratio * width);
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

export function formatScanStages(stages: readonly ScanStageState[]): string {
  const lines: string[] = [];
  for (const s of stages) {
    const icon =
      s.status === "done"
        ? "✓"
        : s.status === "warn"
          ? "▲"
          : s.status === "active"
            ? "⠹"
            : s.status === "skipped"
              ? "–"
              : "○";
    const bar =
      typeof s.completed === "number" && typeof s.total === "number" && s.total > 0
        ? `  ${renderProgressBar(s.completed, s.total)}  ${s.completed}/${s.total}`
        : "";
    const detail = s.detail ? `  ${s.detail}` : "";
    lines.push(`  ${icon} ${s.label}${detail}${bar}`);
  }
  return lines.join("\n");
}
