/**
 * Read-only diff between two historical `skills scan` runs stored in SQLite.
 *
 * Surfaces newly introduced findings, resolved findings, and asset risk-level
 * changes without re-invoking external scanners.
 */
import { existsSync } from "node:fs";
import { Database } from "../../core/db.ts";

export interface FindingSummary {
  fingerprint: string;
  asset_id: string;
  engine: string;
  rule_id: string;
  severity: string;
  title: string;
  file: string;
  line: number | null;
}

export interface RiskChange {
  asset_id: string;
  from: string;
  to: string;
}

export interface SkillsDiffResult {
  from_run_id: string | null;
  to_run_id: string | null;
  added_findings: FindingSummary[];
  resolved_findings: FindingSummary[];
  risk_changes: RiskChange[];
  summary: string;
  exitCode: number;
}

const RISK_ORDER: Record<string, number> = {
  UNKNOWN: 0,
  NO_RISK_REPORTED: 1,
  LOW: 2,
  MEDIUM: 3,
  HIGH: 4,
  CRITICAL: 5,
};

function highestRisk(levels: string[]): string {
  let best = "UNKNOWN";
  let rank = -1;
  for (const lv of levels) {
    const r = RISK_ORDER[lv] ?? 0;
    if (r > rank) {
      rank = r;
      best = lv;
    }
  }
  return best;
}

export function diffSkillRuns(
  dbPath: string,
  opts: { fromRunId?: string; toRunId?: string; busyTimeoutMs?: number } = {},
): SkillsDiffResult {
  if (!existsSync(dbPath)) {
    return {
      from_run_id: null,
      to_run_id: null,
      added_findings: [],
      resolved_findings: [],
      risk_changes: [],
      summary: "尚未发现历史扫描数据库，请先执行至少两次 devctl skills scan",
      exitCode: 0,
    };
  }

  const db = Database.openReadonly(dbPath, {
    busyTimeoutMs: opts.busyTimeoutMs ?? 5000,
  });
  try {
    const runs = db.all<{ run_id: string; last_at: string }>(
      `SELECT run_id, MAX(created_at) AS last_at
       FROM scan_tasks
       GROUP BY run_id
       ORDER BY last_at DESC`,
    );

    const toRun = opts.toRunId ?? runs[0]?.run_id ?? null;
    const fromRun = opts.fromRunId ?? runs[1]?.run_id ?? null;

    if (!fromRun || !toRun || fromRun === toRun) {
      return {
        from_run_id: fromRun,
        to_run_id: toRun,
        added_findings: [],
        resolved_findings: [],
        risk_changes: [],
        summary: "历史扫描记录不足两次，无法计算风险变化",
        exitCode: 0,
      };
    }

    const loadFindings = (runId: string) =>
      db.all<FindingSummary>(
        `SELECT finding_fingerprint AS fingerprint, asset_id, engine, rule_id, severity, title, file, line
         FROM skill_findings
         WHERE run_id = ?
         ORDER BY severity DESC, asset_id, rule_id`,
        [runId],
      );

    const fromFindings = loadFindings(fromRun);
    const toFindings = loadFindings(toRun);
    const fromSet = new Set(fromFindings.map((f) => f.fingerprint));
    const toSet = new Set(toFindings.map((f) => f.fingerprint));

    const added = toFindings.filter((f) => !fromSet.has(f.fingerprint));
    const resolved = fromFindings.filter((f) => !toSet.has(f.fingerprint));

    const loadRisks = (runId: string): Map<string, string> => {
      const rows = db.all<{ asset_id: string; risk_level: string }>(
        `SELECT asset_id, risk_level FROM scan_tasks WHERE run_id = ?`,
        [runId],
      );
      const grouped = new Map<string, string[]>();
      for (const r of rows) {
        const list = grouped.get(r.asset_id) ?? [];
        list.push(r.risk_level);
        grouped.set(r.asset_id, list);
      }
      const out = new Map<string, string>();
      for (const [asset, levels] of grouped) out.set(asset, highestRisk(levels));
      return out;
    };

    const fromRisks = loadRisks(fromRun);
    const toRisks = loadRisks(toRun);
    const allAssets = new Set([...fromRisks.keys(), ...toRisks.keys()]);
    const riskChanges: RiskChange[] = [];
    for (const assetId of [...allAssets].sort()) {
      const prev = fromRisks.get(assetId) ?? "ABSENT";
      const curr = toRisks.get(assetId) ?? "ABSENT";
      if (prev !== curr) {
        riskChanges.push({ asset_id: assetId, from: prev, to: curr });
      }
    }

    const escalated = riskChanges.some((c) => {
      const toRank = RISK_ORDER[c.to] ?? 0;
      if (c.from === "ABSENT") return toRank >= 2;
      return toRank > (RISK_ORDER[c.from] ?? 0);
    });
    const exitCode = added.length > 0 || escalated ? 1 : 0;
    const summary = `对比 ${fromRun} → ${toRun}：新增发现 ${added.length} · 已消除 ${resolved.length} · 风险变更 ${riskChanges.length}`;
    return {
      from_run_id: fromRun,
      to_run_id: toRun,
      added_findings: added,
      resolved_findings: resolved,
      risk_changes: riskChanges,
      summary,
      exitCode,
    };
  } finally {
    db.close();
  }
}

export function formatSkillsDiffText(diff: SkillsDiffResult): string {
  const lines = [diff.summary];
  if (diff.added_findings.length > 0) {
    lines.push("", "新增发现:");
    for (const f of diff.added_findings) {
      lines.push(
        `  + [${f.severity}] ${f.asset_id} ${f.rule_id} (${f.file}${f.line ? `:${f.line}` : ""})`,
      );
    }
  }
  if (diff.resolved_findings.length > 0) {
    lines.push("", "已消除发现:");
    for (const f of diff.resolved_findings) {
      lines.push(`  - [${f.severity}] ${f.asset_id} ${f.rule_id}`);
    }
  }
  if (diff.risk_changes.length > 0) {
    lines.push("", "资产风险变化:");
    for (const c of diff.risk_changes) {
      lines.push(`  ~ ${c.asset_id}: ${c.from} -> ${c.to}`);
    }
  }
  return lines.join("\n");
}
