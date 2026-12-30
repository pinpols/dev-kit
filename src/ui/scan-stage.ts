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

const ENGINE_DISPLAY: Readonly<Record<string, string>> = {
  cisco: "Cisco",
  nvidia: "Nvidia",
};

/** Stage label derived from the engines actually selected for this scan. */
export function scanStageLabel(
  engines?: readonly string[] | Record<string, unknown> | null,
): string {
  const provided = engines !== undefined && engines !== null;
  const names = Array.isArray(engines)
    ? engines.map(String)
    : engines && typeof engines === "object"
      ? Object.keys(engines)
      : [];
  const unique = [...new Set(names.filter(Boolean))];
  if (unique.length === 0) return provided ? "扫描引擎" : "双引擎扫描";
  if (unique.length === 1) {
    const name = unique[0]!;
    return `${ENGINE_DISPLAY[name] ?? name} 扫描`;
  }
  if (unique.length === 2) return "双引擎扫描";
  return `${unique.length} 引擎扫描`;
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
