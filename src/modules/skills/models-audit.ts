/**
 * Per-asset audit roll-up and the aggregate run record.
 */

import { getList, getOpt, getStr } from "./models-coerce.ts";
import { EngineResult } from "./models-engine.ts";
import {
  Completeness,
  Disposition,
  ReviewStatus,
  RiskLevel,
  riskRank,
  SCHEMA_VERSION,
  SourceStatus,
  statusFailed,
  Verdict,
} from "./models-enums.ts";
import type { Finding } from "./models-finding.ts";
import type { Dict } from "./models-primitives.ts";
import { maxSeverity } from "./models-primitives.ts";
import { ImpactAssessment, SourceAssessment } from "./models-source.ts";

export interface SkillAuditInit {
  asset_id: string;
  name: string;
  path: string;
  content_hash: string | null;
  agents: string[];
  aliases: string[];
  categories: string[];
  source: SourceAssessment;
  impact: ImpactAssessment;
  copies?: string[];
  engines?: Record<string, EngineResult>;
  incomplete_reasons?: string[];
}

export class SkillAudit {
  asset_id: string;
  name: string;
  path: string;
  content_hash: string | null;
  agents: string[];
  aliases: string[];
  categories: string[];
  source: SourceAssessment;
  impact: ImpactAssessment;
  copies: string[];
  engines: Record<string, EngineResult>;
  incomplete_reasons: string[];

  constructor(init: SkillAuditInit) {
    this.asset_id = init.asset_id;
    this.name = init.name;
    this.path = init.path;
    this.content_hash = init.content_hash;
    this.agents = init.agents;
    this.aliases = init.aliases;
    this.categories = init.categories;
    this.source = init.source;
    this.impact = init.impact;
    this.copies = init.copies ?? [];
    this.engines = init.engines ?? {};
    this.incomplete_reasons = init.incomplete_reasons ?? [];
  }

  private get engineList(): EngineResult[] {
    return Object.values(this.engines);
  }

  get findings(): Finding[] {
    return this.engineList.flatMap((e) => e.findings);
  }

  get riskFindings(): Finding[] {
    return this.engineList.flatMap((e) => e.riskFindings);
  }

  get advisories(): Finding[] {
    return this.engineList.flatMap((e) => e.advisoryFindings);
  }

  get advisoryCount(): number {
    return this.advisories.length;
  }

  get riskLevel(): RiskLevel {
    const levels = this.engineList.map((e) => e.riskLevel);
    if (levels.length === 0) return RiskLevel.UNKNOWN;
    let top = levels[0] as RiskLevel;
    for (const level of levels) if (riskRank(level) > riskRank(top)) top = level;
    // INFO in an engine summary is not a risk; it belongs to advisories.
    return top === RiskLevel.INFO ? RiskLevel.NONE : top;
  }

  get findingMaxSeverity(): string {
    return maxSeverity(
      this.riskFindings.map((f) => f.normalizedSeverity).filter((s) => s !== "UNKNOWN"),
    );
  }

  get completeness(): Completeness {
    if (this.engineList.length === 0) return Completeness.NOT_RUN;
    const ranks = this.engineList.map((e) => e.completeness);
    if (ranks.includes(Completeness.FAILED)) {
      return ranks.every((r) => r === Completeness.FAILED || r === Completeness.NOT_RUN)
        ? Completeness.FAILED
        : Completeness.PARTIAL;
    }
    if (ranks.includes(Completeness.PARTIAL)) return Completeness.PARTIAL;
    if (ranks.includes(Completeness.NOT_RUN)) return Completeness.PARTIAL;
    return Completeness.COMPLETE;
  }

  /** True when engines disagree materially about the same content. */
  get divergent(): boolean {
    const engines = this.engineList;
    if (engines.length < 2) return false;
    const complete = engines.filter((e) => !statusFailed(e.status));
    if (complete.length < 2) return false;
    const levels = new Map<string, RiskLevel>();
    for (const e of complete) levels.set(e.engine, e.riskLevel);
    const values = [...levels.values()];
    if (values.includes(RiskLevel.UNKNOWN)) return false;
    const high = values.filter((v) => riskRank(v) >= riskRank(RiskLevel.HIGH));
    const low = values.filter((v) => riskRank(v) <= riskRank(RiskLevel.LOW));
    return high.length > 0 && low.length > 0;
  }

  get reviewRequired(): boolean {
    // No engine ran: an inventory record, not an audit result.
    if (this.engineList.length === 0) return false;
    if (this.source.status === SourceStatus.SUSPICIOUS) return true;
    if (this.engineList.some((e) => statusFailed(e.status))) return true;
    const completeness = this.completeness;
    if (completeness === Completeness.PARTIAL || completeness === Completeness.FAILED) return true;
    if (this.findings.some((f) => f.disposition === Disposition.UNKNOWN && f.effective))
      return true;
    if (this.divergent) return true;
    const rank = riskRank(this.riskLevel);
    if (riskRank(RiskLevel.HIGH) <= rank && rank < riskRank(RiskLevel.UNKNOWN)) return true;
    if (
      this.riskFindings.some(
        (f) =>
          (f.normalizedSeverity === "HIGH" || f.normalizedSeverity === "CRITICAL") && f.effective,
      )
    ) {
      return true;
    }
    const level = this.riskLevel;
    return (
      this.impact.shared &&
      (level === RiskLevel.MEDIUM || level === RiskLevel.HIGH || level === RiskLevel.CRITICAL)
    );
  }

  get unreviewedCount(): number {
    return this.findings.filter(
      (f) =>
        f.effective &&
        f.review_status === ReviewStatus.UNREVIEWED &&
        f.disposition !== Disposition.ADVISORY,
    ).length;
  }

  get verdict(): Verdict {
    const completeness = this.completeness;
    if (completeness === Completeness.FAILED || completeness === Completeness.NOT_RUN) {
      return Verdict.AUDIT_INCOMPLETE;
    }
    if (this.reviewRequired) return Verdict.REVIEW_REQUIRED;
    if (riskRank(this.riskLevel) > riskRank(RiskLevel.NONE)) return Verdict.RISK_REPORTED;
    if (this.advisoryCount) return Verdict.ADVISORY_ONLY;
    return Verdict.NO_RISK_REPORTED;
  }

  toDict(): Dict {
    const engines: Dict = {};
    for (const [key, value] of Object.entries(this.engines)) engines[key] = value.toDict();
    return {
      asset_id: this.asset_id,
      name: this.name,
      path: this.path,
      content_hash: this.content_hash,
      agents: this.agents,
      aliases: this.aliases,
      categories: this.categories,
      copies: this.copies,
      source: this.source.toDict(),
      impact: this.impact.toDict(),
      engines,
      risk_level: this.riskLevel,
      finding_max_severity: this.findingMaxSeverity,
      advisory_count: this.advisoryCount,
      completeness: this.completeness,
      divergent: this.divergent,
      review_required: this.reviewRequired,
      unreviewed_count: this.unreviewedCount,
      verdict: this.verdict,
      incomplete_reasons: this.incomplete_reasons,
    };
  }

  static fromDict(data: Dict): SkillAudit {
    const engines: Record<string, EngineResult> = {};
    for (const [key, value] of Object.entries((data.engines || {}) as Dict)) {
      engines[key] = EngineResult.fromDict(value);
    }
    return new SkillAudit({
      asset_id: getStr(data, "asset_id", ""),
      name: getStr(data, "name", ""),
      path: getStr(data, "path", ""),
      content_hash: getOpt<string>(data, "content_hash"),
      agents: getList<string>(data, "agents"),
      aliases: getList<string>(data, "aliases"),
      categories: getList<string>(data, "categories"),
      source: SourceAssessment.fromDict(data.source || {}),
      impact: ImpactAssessment.fromDict(data.impact || {}),
      copies: getList<string>(data, "copies"),
      engines,
      incomplete_reasons: getList<string>(data, "incomplete_reasons"),
    });
  }
}

export interface AuditRunInit {
  run_id: string;
  started_at: string;
  finished_at: string | null;
  scope: string;
  skills: SkillAudit[];
  engine_versions: Record<string, string>;
  rules_fingerprints: Record<string, string>;
  cache_enabled: boolean;
  cache_hits?: number;
  interrupted?: boolean;
  inventory_only?: boolean;
  report_path?: string;
  evidence_paths?: string[];
  options?: Dict;
  coverage?: Dict[];
  engine_probes?: Dict;
  isolation_records?: Dict[];
}

export class AuditRun {
  run_id: string;
  started_at: string;
  finished_at: string | null;
  scope: string;
  skills: SkillAudit[];
  engine_versions: Record<string, string>;
  rules_fingerprints: Record<string, string>;
  cache_enabled: boolean;
  cache_hits: number;
  interrupted: boolean;
  inventory_only: boolean;
  report_path: string;
  evidence_paths: string[];
  options: Dict;
  coverage: Dict[];
  engine_probes: Dict;
  isolation_records: Dict[];

  constructor(init: AuditRunInit) {
    this.run_id = init.run_id;
    this.started_at = init.started_at;
    this.finished_at = init.finished_at;
    this.scope = init.scope;
    this.skills = init.skills;
    this.engine_versions = init.engine_versions;
    this.rules_fingerprints = init.rules_fingerprints;
    this.cache_enabled = init.cache_enabled;
    this.cache_hits = init.cache_hits ?? 0;
    this.interrupted = init.interrupted ?? false;
    this.inventory_only = init.inventory_only ?? false;
    this.report_path = init.report_path ?? "";
    this.evidence_paths = init.evidence_paths ?? [];
    this.options = init.options ?? {};
    this.coverage = init.coverage ?? [];
    this.engine_probes = init.engine_probes ?? {};
    this.isolation_records = init.isolation_records ?? [];
  }

  get riskCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const level of Object.values(RiskLevel)) counts[level] = 0;
    for (const skill of this.skills) {
      const key = skill.riskLevel;
      counts[key] = (counts[key] as number) + 1;
    }
    return counts;
  }

  get advisoryCount(): number {
    return this.skills.reduce((n, s) => n + s.advisoryCount, 0);
  }

  get reviewCount(): number {
    return this.skills.filter((s) => s.reviewRequired).length;
  }

  get unreviewedFindings(): number {
    return this.skills.reduce((n, s) => n + s.unreviewedCount, 0);
  }

  get completeCount(): number {
    return this.skills.filter((s) => s.completeness === Completeness.COMPLETE).length;
  }

  get partialCount(): number {
    return this.skills.filter((s) => s.completeness === Completeness.PARTIAL).length;
  }

  get failedCount(): number {
    if (this.inventory_only) return 0;
    return this.skills.filter(
      (s) => s.completeness === Completeness.FAILED || s.completeness === Completeness.NOT_RUN,
    ).length;
  }

  get divergentCount(): number {
    return this.skills.filter((s) => s.divergent).length;
  }

  get exitCode(): number {
    if (this.interrupted) return 130;
    if (this.inventory_only) return 0;
    if (this.failedCount || this.partialCount) return 3;
    if (this.skills.some((s) => riskRank(s.riskLevel) > riskRank(RiskLevel.NONE))) return 1;
    return 0;
  }

  toDict(): Dict {
    return {
      schema_version: SCHEMA_VERSION,
      run_id: this.run_id,
      started_at: this.started_at,
      finished_at: this.finished_at,
      scope: this.scope,
      engine_versions: this.engine_versions,
      rules_fingerprints: this.rules_fingerprints,
      cache_enabled: this.cache_enabled,
      cache_hits: this.cache_hits,
      interrupted: this.interrupted,
      inventory_only: this.inventory_only,
      report_path: this.report_path,
      options: this.options,
      coverage: this.coverage,
      engine_probes: this.engine_probes,
      isolation_records: this.isolation_records,
      summary: {
        skills: this.skills.length,
        risk_counts: this.riskCounts,
        advisory_count: this.advisoryCount,
        review_count: this.reviewCount,
        unreviewed_findings: this.unreviewedFindings,
        complete_count: this.completeCount,
        partial_count: this.partialCount,
        failed_count: this.failedCount,
        divergent_count: this.divergentCount,
      },
      skills: this.skills.map((s) => s.toDict()),
    };
  }
}
