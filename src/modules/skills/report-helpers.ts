/**
 * Shared report formatting helpers: escaping, row derivation and labels used by
 * both the Markdown/CSV writer and the HTML renderer.
 */
import { isAbsolute, normalize, sep } from "node:path";
import { escapeHtml } from "../../core/report.ts";
import {
  type AuditRun,
  Completeness,
  completenessRank,
  Disposition,
  type EngineResult,
  type Finding,
  pyStr,
  ReviewStatus,
  RiskLevel,
  riskRank,
  type SkillAudit,
} from "./models.ts";

export const RISK_ICON: Readonly<Record<string, string>> = {
  CRITICAL: "❌",
  HIGH: "❌",
  MEDIUM: "⚠️",
  LOW: "⚠️",
  INFO: "ℹ️",
  NONE: "✅",
  UNKNOWN: "❓",
};
export const VERDICT_ICON: Readonly<Record<string, string>> = {
  AUDIT_INCOMPLETE: "❌",
  REVIEW_REQUIRED: "⚠️",
  RISK_REPORTED: "⚠️",
  ADVISORY_ONLY: "ℹ️",
  NO_RISK_REPORTED: "✅",
};
export const COMPLETENESS_ICON: Readonly<Record<string, string>> = {
  COMPLETE: "✅",
  PARTIAL: "⚠️",
  FAILED: "❌",
  NOT_RUN: "⏭️",
};
export const REVIEW_LABEL: Readonly<Record<string, string>> = {
  UNREVIEWED: "未复核",
  ACKNOWLEDGED: "已确认",
  CONFIRMED_RISK: "确认为风险",
  FALSE_POSITIVE: "误报",
  ACCEPTED_RISK: "接受风险",
  MITIGATED: "已缓解",
};

export const e = escapeHtml;
export type Cell = string | number | boolean | null | undefined;
export type Row = Cell[];

/** Python str() of a report cell (None → "None"). */
export const s = (v: unknown): string => pyStr(v);
/** Python `"" if v is None else str(v)`. */
export const sn = (v: unknown): string => (v === null || v === undefined ? "" : pyStr(v));

/** Code-point order, like Python str comparison (UTF-8 byte order). */
export function cmpStr(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

export function sortedEntries(obj: Record<string, string>): [string, string][] {
  return Object.entries(obj).sort((x, y) => cmpStr(x[0], y[0]) || cmpStr(x[1], y[1]));
}

/** Python dict.get(key, default) on a loosely typed coverage row. */
export const get = (row: Record<string, any>, key: string, fallback: unknown): unknown =>
  Object.hasOwn(row, key) ? row[key] : fallback;

/** Python `row.get("warnings") or []` joined. */
export function warnings(row: Record<string, any>, sep_: string): string {
  const w = row.warnings;
  return Array.isArray(w) ? w.map(s).join(sep_) : "";
}

/** Python md_escape: HTML-escape, flatten newlines, escape Markdown specials. */
export function mdEscape(value: unknown): string {
  const text = sn(value).replaceAll("\r\n", " ").replaceAll("\r", " ").replaceAll("\n", " ");
  return e(text)
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("`", "\\`")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]");
}

/** Python csv_escape: neutralize spreadsheet formulas (exact first-char check). */
export function csvEscape(value: unknown): string {
  const text = sn(value);
  return /^[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
}

/** csv.writer(QUOTE_MINIMAL, lineterminator="\r\n") for one row. */
export function csvRow(fields: string[]): string {
  if (fields.length === 1 && fields[0] === "") return '""\r\n';
  return `${fields.map((f) => (/[",\r\n]/.test(f) ? `"${f.replaceAll('"', '""')}"` : f)).join(",")}\r\n`;
}

/** Path relative to run_dir when inside it, else unchanged (Python _rel). */
export function rel(path: string, runDir: string): string {
  if (!path) return "";
  if (!isAbsolute(path)) return path;
  const p = normalize(path);
  const base = normalize(runDir).replace(/[/\\]+$/, "");
  if (p === base) return ".";
  return p.startsWith(base + sep) ? p.slice(base.length + 1) : path;
}

export const agentsOf = (skill: SkillAudit): string => skill.agents.join(", ") || "（未知）";
export const impactedOf = (skill: SkillAudit): string =>
  skill.impact.impacted_agents.join(", ") || agentsOf(skill);

export function reviewable(skill: SkillAudit): Finding[] {
  return skill.findings.filter((f) => f.effective && f.disposition !== Disposition.ADVISORY);
}

export function reviewLabel(skill: SkillAudit): string {
  const items = reviewable(skill);
  if (!items.length) return "—";
  const statuses = new Set(items.map((f) => f.review_status));
  if (statuses.size === 1 && statuses.has(ReviewStatus.FALSE_POSITIVE)) return "误报";
  if (statuses.has(ReviewStatus.CONFIRMED_RISK)) return "确认为风险";
  if (statuses.has(ReviewStatus.UNREVIEWED)) return "未复核";
  return "已复核";
}

export function reviewTokens(skill: SkillAudit): string {
  const values = [...new Set(reviewable(skill).map((f) => f.review_status as string))].sort(cmpStr);
  return values.join(",") || "NONE";
}

export function engineTokens(skill: SkillAudit): string {
  const values = [...new Set(Object.values(skill.engines).map((x) => x.status as string))].sort(
    cmpStr,
  );
  return values.join(",") || "NOT_RUN";
}

export function evidenceLinks(skill: SkillAudit, runDir: string): string {
  const links: string[] = [];
  for (const engine of Object.values(skill.engines)) {
    if (!engine.evidence_path) continue;
    links.push(`<a href="${e(rel(engine.evidence_path, runDir))}">${e(engine.engine)}</a>`);
  }
  return links.join(" ") || "—";
}

export function engineStatus(skill: SkillAudit): string {
  return ["cisco", "nvidia"]
    .map((key) => {
      const engine = Object.hasOwn(skill.engines, key) ? skill.engines[key] : undefined;
      return engine ? `${key.toUpperCase()} ${engine.status}` : `${key.toUpperCase()} 未运行`;
    })
    .join(" / ");
}

export function sortedSkills(run: AuditRun): SkillAudit[] {
  return [...run.skills].sort(
    (a, b) =>
      riskRank(b.riskLevel) - riskRank(a.riskLevel) ||
      completenessRank(b.completeness) - completenessRank(a.completeness) ||
      cmpStr(a.name.toLowerCase(), b.name.toLowerCase()),
  );
}

export function findingRows(run: AuditRun): Row[] {
  const rows: Row[] = [];
  for (const skill of sortedSkills(run)) {
    for (const finding of skill.findings) {
      const engine = Object.hasOwn(skill.engines, finding.engine)
        ? skill.engines[finding.engine]
        : undefined;
      rows.push([
        skill.asset_id,
        skill.name,
        finding.engine,
        finding.rule_id,
        finding.normalizedSeverity,
        finding.disposition,
        finding.review_status,
        finding.category,
        finding.title,
        finding.file,
        finding.line || "",
        impactedOf(skill),
        finding.evidence_ref,
        finding.fingerprint,
        finding.content_hash || "",
        engine ? engine.evidence_sha256 : "",
      ]);
    }
  }
  return rows;
}

export function suppressedRows(run: AuditRun): Row[] {
  const rows: Row[] = [];
  for (const skill of sortedSkills(run)) {
    for (const engine of Object.values(skill.engines)) {
      for (const finding of engine.suppressed) {
        rows.push([
          skill.asset_id,
          skill.name,
          engine.engine,
          finding.rule_id,
          finding.normalizedSeverity,
          finding.title,
          finding.file,
          finding.line || "",
          finding.evidence_ref,
          finding.fingerprint,
        ]);
      }
    }
  }
  return rows;
}

export const yn = (v: boolean): string => (v ? "yes" : "no");
export const exitOrNA = (engine: EngineResult): string =>
  engine.exit_code !== null && engine.exit_code !== undefined ? String(engine.exit_code) : "N/A";

export function suggestions(skills: SkillAudit[]): string[] {
  const items: string[] = [];
  for (const skill of skills) {
    if (skill.completeness === Completeness.FAILED || skill.completeness === Completeness.NOT_RUN) {
      items.push(`${skill.name}：审计不完整，先修复引擎/超时/解析问题再判断。`);
    } else if (riskRank(skill.riskLevel) >= riskRank(RiskLevel.HIGH)) {
      items.push(`${skill.name}：高风险，人工复核证据；如确认，先计划隔离，禁止直接删除。`);
    } else if (skill.divergent) {
      items.push(`${skill.name}：双引擎分歧，优先人工复核原始 JSON。`);
    } else if (skill.reviewRequired) {
      items.push(`${skill.name}：存在需确认的发现或来源异常，进入复核队列。`);
    }
  }
  return items.slice(0, 20);
}
