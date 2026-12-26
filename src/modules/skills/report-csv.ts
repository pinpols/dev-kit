/** CSV report writers for `devctl skills scan`. Pure file output via injected writer. */
import { join } from "node:path";
import { type AuditRun, type Finding, ReviewStatus, type SkillAudit } from "./models.ts";
import {
  csvEscape,
  csvRow,
  engineStatus,
  get,
  impactedOf,
  type Row,
  rel,
  s,
  sn,
  warnings,
  yn,
} from "./report-helpers.ts";

export type AtomicWriteFn = (path: string, text: string) => void;

function writeCsv(write: AtomicWriteFn, path: string, header: string[], rows: Row[]): void {
  const body = rows.map((row) => csvRow(row.map((v) => csvEscape(v)))).join("");
  write(path, `\ufeff${csvRow(header)}${body}`);
}

export function writeCsvReports(
  run: AuditRun,
  runDir: string,
  skills: SkillAudit[],
  findings: Row[],
  suppressed: Row[],
  write: AtomicWriteFn,
): void {
  writeCsv(
    write,
    join(runDir, "results.csv"),
    [
      "asset_id",
      "skill",
      "path",
      "risk_level",
      "finding_max_severity",
      "completeness",
      "verdict",
      "review_required",
      "divergent",
      "engines",
      "advisory_count",
      "unreviewed_findings",
      "impacted_agents",
      "source_status",
      "content_hash",
    ],
    skills.map((skill) => [
      skill.asset_id,
      skill.name,
      skill.path,
      skill.riskLevel,
      skill.findingMaxSeverity,
      skill.completeness,
      skill.verdict,
      yn(skill.reviewRequired),
      yn(skill.divergent),
      engineStatus(skill),
      skill.advisoryCount,
      skill.unreviewedCount,
      impactedOf(skill),
      skill.source.status,
      skill.content_hash || "",
    ]),
  );

  writeCsv(
    write,
    join(runDir, "findings.csv"),
    [
      "asset_id",
      "skill",
      "engine",
      "rule_id",
      "severity",
      "raw_disposition",
      "review_status",
      "category",
      "title",
      "file",
      "line",
      "impacted_agents",
      "evidence_path",
      "fingerprint",
      "content_hash",
      "evidence_sha256",
    ],
    findings,
  );

  const coverageRows: Row[] = [];
  for (const row of run.coverage) {
    coverageRows.push([
      "directory",
      sn(get(row, "agent", "")),
      sn(get(row, "path", "")),
      sn(get(row, "status", "")),
      sn(get(row, "skills", 0)),
      warnings(row, "; "),
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
    ]);
  }
  for (const skill of skills) {
    for (const engine of Object.values(skill.engines)) {
      coverageRows.push([
        "engine",
        "",
        skill.path,
        engine.status,
        "",
        engine.completeness_detail,
        skill.name,
        engine.engine,
        engine.engine_version,
        engine.exit_code !== null && engine.exit_code !== undefined ? engine.exit_code : "",
        engine.elapsed_ms,
        yn(engine.cache_hit),
        engine.completeness,
        engine.error,
      ]);
    }
  }
  writeCsv(
    write,
    join(runDir, "coverage.csv"),
    [
      "type",
      "agent",
      "path",
      "status",
      "skills",
      "warnings",
      "skill",
      "engine",
      "engine_version",
      "exit_code",
      "elapsed_ms",
      "cache_hit",
      "completeness",
      "error",
    ],
    coverageRows,
  );

  const impactRows: Row[] = [];
  for (const skill of skills) {
    const impacted = impactedOf(skill);
    const items: (Finding | null)[] = skill.findings.length ? skill.findings : [null];
    for (const finding of items) {
      impactRows.push([
        skill.asset_id,
        skill.name,
        skill.content_hash || "",
        finding ? finding.engine : "",
        finding ? finding.rule_id : "",
        finding ? finding.normalizedSeverity : "",
        skill.riskLevel,
        impacted,
        skill.aliases.length,
        yn(skill.impact.shared),
        skill.source.status,
        finding ? finding.review_status : "—",
        yn(skill.reviewRequired),
        skill.categories.join(", "),
      ]);
    }
  }
  writeCsv(
    write,
    join(runDir, "impact.csv"),
    [
      "asset_id",
      "skill",
      "content_hash",
      "engine",
      "rule_id",
      "severity",
      "risk_level",
      "impacted_agents",
      "alias_count",
      "shared",
      "source_status",
      "review_status",
      "review_required",
      "categories",
    ],
    impactRows,
  );

  const reviewRecords: Row[] = [];
  for (const skill of skills) {
    for (const finding of skill.findings) {
      if (finding.review_status !== ReviewStatus.UNREVIEWED) {
        reviewRecords.push([
          finding.fingerprint,
          finding.review_status,
          finding.engine,
          finding.rule_id,
          skill.name,
          skill.content_hash || "",
          finding.title,
          Object.hasOwn(finding.metadata, "review_stale_reason")
            ? s(finding.metadata.review_stale_reason)
            : "",
        ]);
      }
    }
  }
  writeCsv(
    write,
    join(runDir, "reviews.csv"),
    [
      "fingerprint",
      "review_status",
      "engine",
      "rule_id",
      "skill",
      "content_hash",
      "title",
      "stale_reason",
    ],
    reviewRecords,
  );

  writeCsv(
    write,
    join(runDir, "suppressed.csv"),
    [
      "asset_id",
      "skill",
      "engine",
      "rule_id",
      "severity",
      "title",
      "file",
      "line",
      "evidence_path",
      "fingerprint",
    ],
    suppressed,
  );

  const evidenceCsv: Row[] = [];
  for (const skill of skills) {
    for (const engine of Object.values(skill.engines)) {
      evidenceCsv.push([
        skill.asset_id,
        skill.name,
        engine.engine,
        engine.engine_version,
        engine.rules_fingerprint,
        engine.status,
        engine.exit_code || "",
        engine.elapsed_ms,
        yn(engine.cache_hit),
        rel(engine.evidence_path, runDir),
        engine.evidence_sha256,
        engine.command.join(" "),
        engine.completeness_detail,
      ]);
    }
  }
  writeCsv(
    write,
    join(runDir, "evidence.csv"),
    [
      "asset_id",
      "skill",
      "engine",
      "engine_version",
      "rules_fingerprint",
      "status",
      "exit_code",
      "elapsed_ms",
      "cache_hit",
      "evidence_path",
      "evidence_sha256",
      "command",
      "completeness_detail",
    ],
    evidenceCsv,
  );
}
