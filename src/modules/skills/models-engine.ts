/**
 * One engine's result for one asset: task status, completeness and risk roll-up.
 */

import { getDict, getInt, getList, getOpt, getStr } from "./models-coerce.ts";
import {
  Completeness,
  completenessOf,
  Disposition,
  ReviewStatus,
  RiskLevel,
  riskLevelOf,
  statusFailed,
  TaskStatus,
  taskStatusOf,
} from "./models-enums.ts";
import { Finding } from "./models-finding.ts";
import type { Dict } from "./models-primitives.ts";
import { maxSeverity, severityFrom } from "./models-primitives.ts";

export interface EngineResultInit {
  engine: string;
  display_name: string;
  engine_version?: string;
  rules_fingerprint?: string;
  status?: TaskStatus;
  exit_code?: number | null;
  elapsed_ms?: number;
  cache_hit?: boolean;
  findings?: Finding[];
  suppressed?: Finding[];
  completeness?: Completeness;
  completeness_detail?: string;
  engine_safe_flag?: boolean | null;
  engine_summary_severity?: string;
  finding_max_severity?: string;
  risk_score?: number | null;
  recommendation?: string | null;
  issue_max_severity?: string;
  engine_warnings?: string[];
  error?: string;
  evidence_path?: string;
  evidence_sha256?: string;
  command?: string[];
  scan_depth?: Dict;
  raw_meta?: Dict;
}

export class EngineResult {
  engine: string;
  display_name: string;
  engine_version: string;
  rules_fingerprint: string;
  status: TaskStatus;
  exit_code: number | null;
  elapsed_ms: number;
  cache_hit: boolean;
  findings: Finding[];
  suppressed: Finding[];
  completeness: Completeness;
  completeness_detail: string;
  engine_safe_flag: boolean | null;
  engine_summary_severity: string;
  finding_max_severity: string;
  risk_score: number | null;
  recommendation: string | null;
  issue_max_severity: string;
  engine_warnings: string[];
  error: string;
  evidence_path: string;
  evidence_sha256: string;
  command: string[];
  scan_depth: Dict;
  raw_meta: Dict;

  constructor(init: EngineResultInit) {
    this.engine = init.engine;
    this.display_name = init.display_name;
    this.engine_version = init.engine_version ?? "UNKNOWN";
    this.rules_fingerprint = init.rules_fingerprint ?? "UNKNOWN";
    this.status = init.status ?? TaskStatus.SKIPPED;
    this.exit_code = init.exit_code ?? null;
    this.elapsed_ms = init.elapsed_ms ?? 0;
    this.cache_hit = init.cache_hit ?? false;
    this.findings = init.findings ?? [];
    this.suppressed = init.suppressed ?? [];
    this.completeness = init.completeness ?? Completeness.NOT_RUN;
    this.completeness_detail = init.completeness_detail ?? "";
    this.engine_safe_flag = init.engine_safe_flag ?? null;
    this.engine_summary_severity = init.engine_summary_severity ?? "NONE";
    this.finding_max_severity = init.finding_max_severity ?? "NONE";
    this.risk_score = init.risk_score ?? null;
    this.recommendation = init.recommendation ?? null;
    this.issue_max_severity = init.issue_max_severity ?? "NONE";
    this.engine_warnings = init.engine_warnings ?? [];
    this.error = init.error ?? "";
    this.evidence_path = init.evidence_path ?? "";
    this.evidence_sha256 = init.evidence_sha256 ?? "";
    this.command = init.command ?? [];
    this.scan_depth = init.scan_depth ?? {};
    this.raw_meta = init.raw_meta ?? {};
  }

  get riskFindings(): Finding[] {
    return this.findings.filter((f) => f.disposition === Disposition.RISK && f.effective);
  }

  get advisoryFindings(): Finding[] {
    return this.findings.filter((f) => f.disposition === Disposition.ADVISORY && f.effective);
  }

  get unknownFindings(): Finding[] {
    return this.findings.filter((f) => f.disposition === Disposition.UNKNOWN && f.effective);
  }

  /**
   * Engine-level risk. Cisco has no score; use its non-advisory finding
   * maximum. NVIDIA has a score band; never below the engine's own CRITICAL.
   */
  get riskLevel(): RiskLevel {
    const candidates: string[] = [];
    if (statusFailed(this.status) || this.completeness === Completeness.FAILED) {
      // A failed, timed-out or missing engine has no risk conclusion.
      return RiskLevel.UNKNOWN;
    }
    if (this.findings.some((f) => f.disposition === Disposition.UNKNOWN && f.effective)) {
      return RiskLevel.UNKNOWN;
    }
    if (!["", "NONE", "UNKNOWN"].includes(this.engine_summary_severity)) {
      candidates.push(this.engine_summary_severity);
    }
    const risk = this.riskFindings;
    if (this.engine === "cisco") {
      if (risk.length === 0) return RiskLevel.NONE;
      candidates.push(...risk.map((f) => f.normalizedSeverity));
    } else {
      if (risk.length === 0) {
        // NVIDIA emits a LOW band for a clean report; a zero score with no
        // issues is not a risk.
        const score = this.risk_score || 0;
        return score <= 0
          ? RiskLevel.NONE
          : riskLevelOf(severityFrom(this.engine_summary_severity) ?? "NONE");
      }
      // A CRITICAL finding cannot be downgraded below CRITICAL.
      if (risk.some((f) => f.normalizedSeverity === "CRITICAL")) candidates.push("CRITICAL");
    }
    const top = candidates.length ? maxSeverity(candidates) : "NONE";
    return Object.hasOwn(RiskLevel, top) ? (top as RiskLevel) : RiskLevel.UNKNOWN;
  }

  get hasUnreviewedRisk(): boolean {
    return this.riskFindings.some(
      (f) => f.effective && f.review_status === ReviewStatus.UNREVIEWED,
    );
  }

  toDict(): Dict {
    return {
      engine: this.engine,
      display_name: this.display_name,
      engine_version: this.engine_version,
      rules_fingerprint: this.rules_fingerprint,
      status: this.status,
      exit_code: this.exit_code,
      elapsed_ms: this.elapsed_ms,
      cache_hit: this.cache_hit,
      findings: this.findings.map((f) => f.toDict()),
      suppressed: this.suppressed.map((f) => f.toDict()),
      completeness: this.completeness,
      completeness_detail: this.completeness_detail,
      engine_safe_flag: this.engine_safe_flag,
      engine_summary_severity: this.engine_summary_severity,
      finding_max_severity: this.finding_max_severity,
      risk_score: this.risk_score,
      recommendation: this.recommendation,
      issue_max_severity: this.issue_max_severity,
      engine_warnings: this.engine_warnings,
      error: this.error,
      evidence_path: this.evidence_path,
      evidence_sha256: this.evidence_sha256,
      command: this.command,
      scan_depth: this.scan_depth,
      raw_meta: this.raw_meta,
    };
  }

  static fromDict(data: Dict): EngineResult {
    return new EngineResult({
      engine: getStr(data, "engine", ""),
      display_name: getStr(data, "display_name", ""),
      engine_version: getStr(data, "engine_version", "UNKNOWN"),
      rules_fingerprint: getStr(data, "rules_fingerprint", "UNKNOWN"),
      status: taskStatusOf(data.status ?? "SKIPPED"),
      exit_code: getOpt<number>(data, "exit_code"),
      elapsed_ms: getInt(data, "elapsed_ms"),
      cache_hit: Boolean(data.cache_hit),
      findings: getList<Dict>(data, "findings").map((i) => Finding.fromDict(i)),
      suppressed: getList<Dict>(data, "suppressed").map((i) => Finding.fromDict(i)),
      completeness: completenessOf(data.completeness ?? "NOT_RUN"),
      completeness_detail: getStr(data, "completeness_detail", ""),
      engine_safe_flag: getOpt<boolean>(data, "engine_safe_flag"),
      engine_summary_severity: getStr(data, "engine_summary_severity", "NONE"),
      finding_max_severity: getStr(data, "finding_max_severity", "NONE"),
      risk_score: getOpt<number>(data, "risk_score"),
      recommendation: getOpt<string>(data, "recommendation"),
      issue_max_severity: getStr(data, "issue_max_severity", "NONE"),
      engine_warnings: getList<string>(data, "engine_warnings"),
      error: getStr(data, "error", ""),
      evidence_path: getStr(data, "evidence_path", ""),
      evidence_sha256: getStr(data, "evidence_sha256", ""),
      command: getList<string>(data, "command"),
      scan_depth: getDict(data, "scan_depth"),
      raw_meta: getDict(data, "raw_meta"),
    });
  }
}
