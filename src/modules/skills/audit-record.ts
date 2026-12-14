/**
 * Durable run/task/finding rows written after collection.
 *
 * Split from audit.ts so the orchestration flow (scheduling, cache, reports)
 * can change without touching the SQLite schema contract enforced by
 * golden-schema.test.ts.
 */
import type { Database } from "../../core/db.ts";
import { pyDumps } from "./cache.ts";
import type { Asset } from "./inventory.ts";
import type { EngineResult } from "./models.ts";
import { sortedUnique } from "./pyutil.ts";

export function recordAssets(
  db: Database,
  assets: Asset[],
  seenAt: string,
  sourceStatuses: Record<string, string> = {},
): void {
  db.transaction(() => {
    for (const asset of assets) {
      db.run(
        "INSERT OR REPLACE INTO skill_assets(" +
          "asset_id, canonical_path, display_name, content_hash, fingerprint_status," +
          "source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
        [
          asset.asset_id,
          asset.canonical_path,
          asset.name,
          asset.content_hash,
          asset.fingerprint_status,
          sourceStatuses[asset.asset_id] ?? "UNKNOWN",
          seenAt,
        ],
      );
      db.run("DELETE FROM skill_sources WHERE asset_id = ?", [asset.asset_id]);
      let sources: Record<string, string>[] = asset.sources;
      if (!sources.length) {
        const agents = asset.agents.length ? asset.agents : ["Unknown"];
        sources = [];
        for (const alias of sortedUnique([...asset.aliases, ...asset.copies])) {
          for (const agent of agents) {
            sources.push({
              agent,
              alias,
              category: asset.categories.join(",") || "未分类",
            });
          }
        }
      }
      for (const source of sources) {
        db.run(
          "INSERT OR REPLACE INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at)" +
            " VALUES(?,?,?,?,?)",
          [
            asset.asset_id,
            source.agent || "Unknown",
            source.alias || asset.canonical_path,
            source.category || "未分类",
            seenAt,
          ],
        );
      }
    }
  });
}

export function recordRunStart(db: Database, id: string, scope: string, startedAt: string): void {
  db.transaction(() => {
    db.run(
      "INSERT OR REPLACE INTO runs(run_id, module, scope, status, started_at) VALUES(?,?,?,?,?)",
      [id, "skills", scope, "running", startedAt],
    );
  });
}

export function recordRunEnd(
  db: Database,
  id: string,
  status: string,
  finishedAt: string,
  reportPath: string,
  summary: Record<string, unknown>,
): void {
  db.transaction(() => {
    db.run(
      "UPDATE runs SET status=?, finished_at=?, report_path=?, summary_json=? WHERE run_id=?",
      [status, finishedAt, reportPath, pyDumps(summary), id],
    );
  });
}

export function recordTask(
  db: Database,
  id: string,
  asset: Asset,
  result: EngineResult,
  resultPath: string,
  createdAt: string,
): void {
  try {
    db.transaction(() => {
      db.run(
        "INSERT OR REPLACE INTO scan_tasks(" +
          "run_id, task_id, asset_id, engine, status, risk_level, completeness," +
          "elapsed_ms, cache_hit, exit_code, result_path, error, created_at)" +
          " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [
          id,
          `${asset.asset_id}:${result.engine}`,
          asset.asset_id,
          result.engine,
          result.status,
          result.riskLevel,
          result.completeness,
          result.elapsed_ms,
          result.cache_hit ? 1 : 0,
          result.exit_code,
          resultPath,
          result.error,
          createdAt,
        ],
      );
    });
  } catch {
    /* best effort, like Python */
  }
}

export function recordFindings(
  db: Database,
  id: string,
  asset: Asset,
  result: EngineResult,
  createdAt: string,
): void {
  const rows: unknown[][] = [];
  for (const finding of [...result.findings, ...result.suppressed]) {
    if (!finding.fingerprint) continue;
    rows.push([
      id,
      asset.asset_id,
      result.engine,
      finding.rule_id,
      finding.fingerprint,
      finding.normalizedSeverity,
      finding.disposition,
      finding.review_status,
      finding.title,
      finding.file,
      finding.line,
      finding.content_hash,
      result.engine_version,
      result.rules_fingerprint,
      result.evidence_path,
      pyDumps(finding.toDict()),
      createdAt,
    ]);
  }
  if (!rows.length) return;
  try {
    db.transaction(() => {
      for (const row of rows) {
        db.run(
          "INSERT OR REPLACE INTO skill_findings(" +
            "run_id, asset_id, engine, rule_id, finding_fingerprint, severity," +
            "disposition, review_status, title, file, line, content_hash," +
            "engine_version, rules_fingerprint, evidence_path, raw_json, created_at)" +
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          row,
        );
      }
    });
  } catch {
    /* best effort, like Python */
  }
}
