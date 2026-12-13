/**
 * Markdown, HTML and CSV reports plus the evidence-ready run directory.
 *
 * Port of devkit/modules/skills/report.py. Pure file output: no terminal I/O.
 * Raw scanner JSON lives under `artifacts/raw` and is referenced by hash; it is
 * never rendered as HTML.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";
import { expandUser } from "../../core/config.ts";
import {
  ALL_REPORT_FORMATS,
  escapeHtml,
  primaryReportFile,
  type ReportFormat,
} from "../../core/report.ts";
import { stampLocal } from "../../core/time.ts";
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

const e = escapeHtml;
type Cell = string | number | boolean | null | undefined;
type Row = Cell[];

/** Python str() of a report cell (None → "None"). */
const s = (v: unknown): string => pyStr(v);
/** Python `"" if v is None else str(v)`. */
const sn = (v: unknown): string => (v === null || v === undefined ? "" : pyStr(v));

/** Code-point order, like Python str comparison (UTF-8 byte order). */
function cmpStr(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function sortedEntries(obj: Record<string, string>): [string, string][] {
  return Object.entries(obj).sort((x, y) => cmpStr(x[0], y[0]) || cmpStr(x[1], y[1]));
}

/** Python dict.get(key, default) on a loosely typed coverage row. */
const get = (row: Record<string, any>, key: string, fallback: unknown): unknown =>
  Object.hasOwn(row, key) ? row[key] : fallback;

/** Python `row.get("warnings") or []` joined. */
function warnings(row: Record<string, any>, sep_: string): string {
  const w = row.warnings;
  return Array.isArray(w) ? w.map(s).join(sep_) : "";
}

export function createRunDir(base: string, opts: { module?: string } = {}): string {
  const module = opts.module ?? "skills";
  const root = expandUser(base);
  mkdirSync(root, { recursive: true });
  const stamp = stampLocal(new Date());
  let candidate = "";
  for (let i = 0; i < 20; i++) {
    const path = join(root, `devkit-${module}-${stamp}-${randomBytes(2).toString("hex")}`);
    try {
      mkdirSync(path, { mode: 0o700 });
      candidate = path;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw err;
    }
  }
  if (!candidate) throw new Error("could not create a unique report directory");
  mkdirSync(join(candidate, "artifacts", "raw"), { recursive: true });
  mkdirSync(join(candidate, "artifacts", "meta"), { recursive: true });
  mkdirSync(join(candidate, "logs"), { recursive: true });
  return candidate;
}

/** Atomic UTF-8 write (temp file + rename), final mode 0600. */
function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path);
    chmodSync(path, 0o600);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* already gone */
    }
    throw err;
  }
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
function csvRow(fields: string[]): string {
  if (fields.length === 1 && fields[0] === "") return '""\r\n';
  return `${fields.map((f) => (/[",\r\n]/.test(f) ? `"${f.replaceAll('"', '""')}"` : f)).join(",")}\r\n`;
}

function writeCsv(path: string, header: string[], rows: Row[]): void {
  const body = rows.map((row) => csvRow(row.map((v) => csvEscape(v)))).join("");
  write(path, `\ufeff${csvRow(header)}${body}`);
}

/** Path relative to run_dir when inside it, else unchanged (Python _rel). */
function rel(path: string, runDir: string): string {
  if (!path) return "";
  if (!isAbsolute(path)) return path;
  const p = normalize(path);
  const base = normalize(runDir).replace(/[/\\]+$/, "");
  if (p === base) return ".";
  return p.startsWith(base + sep) ? p.slice(base.length + 1) : path;
}

const agentsOf = (skill: SkillAudit): string => skill.agents.join(", ") || "（未知）";
const impactedOf = (skill: SkillAudit): string =>
  skill.impact.impacted_agents.join(", ") || agentsOf(skill);

function reviewable(skill: SkillAudit): Finding[] {
  return skill.findings.filter((f) => f.effective && f.disposition !== Disposition.ADVISORY);
}

function reviewLabel(skill: SkillAudit): string {
  const items = reviewable(skill);
  if (!items.length) return "—";
  const statuses = new Set(items.map((f) => f.review_status));
  if (statuses.size === 1 && statuses.has(ReviewStatus.FALSE_POSITIVE)) return "误报";
  if (statuses.has(ReviewStatus.CONFIRMED_RISK)) return "确认为风险";
  if (statuses.has(ReviewStatus.UNREVIEWED)) return "未复核";
  return "已复核";
}

function reviewTokens(skill: SkillAudit): string {
  const values = [...new Set(reviewable(skill).map((f) => f.review_status as string))].sort(cmpStr);
  return values.join(",") || "NONE";
}

function engineTokens(skill: SkillAudit): string {
  const values = [...new Set(Object.values(skill.engines).map((x) => x.status as string))].sort(
    cmpStr,
  );
  return values.join(",") || "NOT_RUN";
}

function evidenceLinks(skill: SkillAudit, runDir: string): string {
  const links: string[] = [];
  for (const engine of Object.values(skill.engines)) {
    if (!engine.evidence_path) continue;
    links.push(`<a href="${e(rel(engine.evidence_path, runDir))}">${e(engine.engine)}</a>`);
  }
  return links.join(" ") || "—";
}

function engineStatus(skill: SkillAudit): string {
  return ["cisco", "nvidia"]
    .map((key) => {
      const engine = Object.hasOwn(skill.engines, key) ? skill.engines[key] : undefined;
      return engine ? `${key.toUpperCase()} ${engine.status}` : `${key.toUpperCase()} 未运行`;
    })
    .join(" / ");
}

function sortedSkills(run: AuditRun): SkillAudit[] {
  return [...run.skills].sort(
    (a, b) =>
      riskRank(b.riskLevel) - riskRank(a.riskLevel) ||
      completenessRank(b.completeness) - completenessRank(a.completeness) ||
      cmpStr(a.name.toLowerCase(), b.name.toLowerCase()),
  );
}

function findingRows(run: AuditRun): Row[] {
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

function suppressedRows(run: AuditRun): Row[] {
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

const yn = (v: boolean): string => (v ? "yes" : "no");
const exitOrNA = (engine: EngineResult): string =>
  engine.exit_code !== null && engine.exit_code !== undefined ? String(engine.exit_code) : "N/A";

function suggestions(skills: SkillAudit[]): string[] {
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

export function writeReports(
  run: AuditRun,
  runDir: string,
  formats: readonly ReportFormat[] = ALL_REPORT_FORMATS,
): string {
  const want = new Set<ReportFormat>(formats.length ? formats : ALL_REPORT_FORMATS);
  write(join(runDir, "artifacts", "audit.json"), JSON.stringify(run.toDict(), null, 2));

  const skills = sortedSkills(run);
  const riskCounts = run.riskCounts;
  const findings = findingRows(run);
  const riskFindings = findings.filter((r) => r[5] === Disposition.RISK);
  const advisories = findings.filter((r) => r[5] === Disposition.ADVISORY);
  const suppressed = suppressedRows(run);

  // ---- CSV ---------------------------------------------------------------
  if (want.has("csv")) {
    writeCsv(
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

  // ---- Markdown ----------------------------------------------------------
  if (want.has("md")) {
    const m = mdEscape;
    const lines: string[] = [];
    lines.push("# DevKit Skills 安全审计", "");
    lines.push(`- 运行 ID：\`${m(run.run_id)}\``);
    lines.push(`- 开始：${m(run.started_at)}`);
    lines.push(`- 结束：${m(run.finished_at || "未完成")}`);
    lines.push(`- 范围：${m(run.scope)}`);
    lines.push(
      `- 引擎：${sortedEntries(run.engine_versions)
        .map(([k, v]) => `${m(k)} ${m(v)}`)
        .join("；")}`,
    );
    lines.push(`- 缓存：${run.cache_enabled ? "开启" : "关闭"} · 命中 ${run.cache_hits}`);
    if (run.inventory_only) lines.push("- 模式：仅盘点，未调用扫描器；本报告没有风险或复核结论");
    lines.push("");
    lines.push(
      "> 风险等级是检查结果，不是恶意判定。未报告风险不代表安全；审计不完整不得当作通过。INFO 仅作提示，不计入风险。",
    );
    lines.push("");
    lines.push("## 审计结论", "");
    lines.push("| 指标 | 数量 |", "|---|---|");
    lines.push(`| Skills | ${skills.length} |`);
    if (run.inventory_only) {
      lines.push("| 扫描状态 | 未运行扫描器；无风险、完整性或复核结论 |");
    } else {
      for (const level of ["CRITICAL", "HIGH", "MEDIUM", "LOW", "NONE", "UNKNOWN"]) {
        lines.push(`| 风险 ${level} | ${riskCounts[level] ?? 0} |`);
      }
      lines.push(`| 提示 INFO（非风险） | ${run.advisoryCount} |`);
      lines.push(`| 审计完整 | ${run.completeCount} |`);
      lines.push(`| 审计部分 | ${run.partialCount} |`);
      lines.push(`| 审计失败/未运行 | ${run.failedCount} |`);
      lines.push(`| 双引擎分歧 | ${run.divergentCount} |`);
      lines.push(`| 待复核 Skills | ${run.reviewCount} |`);
      lines.push(`| 未复核发现 | ${run.unreviewedFindings} |`);
    }
    lines.push("");
    lines.push("## 风险发现", "");
    if (riskFindings.length) {
      lines.push(
        "| Skill | 风险 | 完整性 | 引擎状态 | 规则 | 文件:行 | 复核 | 影响 Agent | 证据 |",
      );
      lines.push("|---|---|---|---|---|---|---|---|---|");
      const bySkill = new Map<string, Row[]>();
      for (const row of riskFindings) {
        const key = s(row[0]);
        const list = bySkill.get(key);
        if (list) list.push(row);
        else bySkill.set(key, [row]);
      }
      for (const skill of skills) {
        const rows = bySkill.get(skill.asset_id);
        if (!rows) continue;
        for (const row of rows) {
          lines.push(
            `| ${m(row[1])} | ${m(row[4])} | ` +
              `${COMPLETENESS_ICON[skill.completeness] ?? ""} ` +
              `${skill.completeness} | ${m(engineStatus(skill))} | ` +
              `\`${m(row[3])}\` | ${m(row[9])}:${m(row[10])} | ` +
              `${REVIEW_LABEL[s(row[6])] ?? s(row[6])} | ${m(row[11])} | ` +
              `[原始](${m(rel(s(row[12]), runDir))}) |`,
          );
        }
      }
    } else if (run.inventory_only) {
      lines.push("仅盘点模式未运行扫描器，因此没有风险结论。");
    } else {
      lines.push("本次范围内没有 LOW 及以上的风险发现。");
    }
    lines.push("");
    lines.push("## 提示与建议（INFO）", "");
    if (advisories.length) {
      lines.push("| Skill | 引擎 | 规则 | 说明 | 复核 | 证据 |");
      lines.push("|---|---|---|---|---|---|");
      for (const row of advisories) {
        lines.push(
          `| ${m(row[1])} | ${m(row[2])} | \`${m(row[3])}\` | ` +
            `${m(row[8])} | ${REVIEW_LABEL[s(row[6])] ?? s(row[6])} | ` +
            `[原始](${m(rel(s(row[12]), runDir))}) |`,
        );
      }
    } else if (run.inventory_only) {
      lines.push("仅盘点模式未运行扫描器，因此没有引擎提示。");
    } else {
      lines.push("没有 INFO 提示。");
    }
    lines.push("");
    lines.push("## 被策略抑制（仍记录，不计入风险）", "");
    if (suppressed.length) {
      lines.push("| Skill | 引擎 | 规则 | 严重度 | 说明 | 证据 |");
      lines.push("|---|---|---|---|---|---|");
      for (const row of suppressed) {
        lines.push(
          `| ${m(row[1])} | ${m(row[2])} | \`${m(row[3])}\` | ` +
            `${m(row[4])} | ${m(row[5])} | ` +
            `[原始](${m(rel(s(row[8]), runDir))}) |`,
        );
      }
    } else if (run.inventory_only) {
      lines.push("仅盘点模式未运行扫描器，因此没有抑制记录。");
    } else {
      lines.push("没有被引擎策略抑制的发现。");
    }
    lines.push("");
    lines.push("## Skill 明细", "");
    lines.push(
      "| Skill | 风险 | 完整性 | 结论 | 引擎状态 | 分歧 | 提示 | 未复核 | 来源 | 影响 Agent |",
    );
    lines.push("|---|---|---|---|---|---|---|---|---|---|");
    for (const skill of skills) {
      if (run.inventory_only) {
        lines.push(
          `| ${m(skill.name)} | — 未扫描 | — 未运行 | 仅盘点 | ` +
            `${m(engineStatus(skill))} | — | — | — | ` +
            `${skill.source.status} | ${m(agentsOf(skill))} |`,
        );
        continue;
      }
      lines.push(
        `| ${m(skill.name)} | ${RISK_ICON[skill.riskLevel] ?? ""} ` +
          `${skill.riskLevel} | ${COMPLETENESS_ICON[skill.completeness] ?? ""} ` +
          `${skill.completeness} | ${VERDICT_ICON[skill.verdict] ?? ""} ` +
          `${skill.verdict} | ${m(engineStatus(skill))} | ` +
          `${skill.divergent ? "是" : "否"} | ${skill.advisoryCount} | ` +
          `${skill.unreviewedCount} | ${skill.source.status} | ` +
          `${m(agentsOf(skill))} |`,
      );
    }
    lines.push("");
    lines.push("## 双引擎分歧", "");
    const divergent = skills.filter((skill) => skill.divergent);
    if (divergent.length) {
      for (const skill of divergent) {
        const detail = Object.values(skill.engines)
          .map((x) => `${x.display_name}: ${x.riskLevel}/${x.status}`)
          .join("；");
        lines.push(`- **${m(skill.name)}**：${m(detail)}，需人工复核。`);
      }
    } else if (run.inventory_only) {
      lines.push("仅盘点模式未运行扫描器，因此没有双引擎分歧结论。");
    } else {
      lines.push("未发现双引擎对同一内容给出高风险/低风险的对立结论。");
    }
    lines.push("");
    lines.push("## 来源校验与影响面", "");
    lines.push("| Skill | 来源状态 | 原因/提示 | 影响 Agent | 别名数 | 共享 |");
    lines.push("|---|---|---|---|---|---|");
    for (const skill of skills) {
      const notes = [...skill.source.reasons, ...skill.source.advisories];
      lines.push(
        `| ${m(skill.name)} | ${skill.source.status} | ` +
          `${m(notes.join("；") || "无异常")} | ${m(agentsOf(skill))} | ` +
          `${skill.aliases.length} | ${skill.impact.shared ? "是" : "否"} |`,
      );
    }
    lines.push("");
    lines.push("## 覆盖与执行", "");
    lines.push("| Agent | 路径 | 状态 | Skills | 警告 |");
    lines.push("|---|---|---|---|---|");
    for (const row of run.coverage) {
      lines.push(
        `| ${m(get(row, "agent", ""))} | ${m(get(row, "path", ""))} | ` +
          `${m(get(row, "status", ""))} | ${s(get(row, "skills", 0))} | ` +
          `${m(warnings(row, "; ") || "无")} |`,
      );
    }
    lines.push("");
    lines.push("| Skill | 引擎 | 状态 | 完整性 | 退出码 | 耗时 | 缓存 | 失败/降级原因 |");
    lines.push("|---|---|---|---|---|---|---|---|");
    for (const skill of skills) {
      for (const engine of Object.values(skill.engines)) {
        const reason = engine.completeness_detail || engine.error || "无";
        lines.push(
          `| ${m(skill.name)} | ${engine.engine} | ${engine.status} | ` +
            `${engine.completeness} | ${exitOrNA(engine)} | ` +
            `${engine.elapsed_ms}ms | ${engine.cache_hit ? "命中" : "否"} | ` +
            `${m(reason)} |`,
        );
      }
    }
    lines.push("");
    lines.push("## 证据附件", "");
    lines.push("| Skill | 引擎 | 版本 | 退出码 | 耗时 | 缓存 | 原始证据 | SHA-256 |");
    lines.push("|---|---|---|---|---|---|---|---|");
    for (const skill of skills) {
      for (const engine of Object.values(skill.engines)) {
        lines.push(
          `| ${m(skill.name)} | ${engine.engine} | ` +
            `${m(engine.engine_version)} | ${exitOrNA(engine)} | ` +
            `${engine.elapsed_ms}ms | ${engine.cache_hit ? "命中" : "否"} | ` +
            `[JSON](${m(rel(engine.evidence_path, runDir))}) | ` +
            `\`${m(engine.evidence_sha256)}\` |`,
        );
      }
    }
    lines.push("");
    lines.push("## 处置建议", "");
    const todo = suggestions(skills);
    if (todo.length) {
      for (const item of todo) lines.push(`- ${m(item)}`);
    } else {
      lines.push("- 无需立即处置；继续关注引擎/规则更新与未审计的插件、Hooks、MCP 配置。");
    }
    lines.push("");
    lines.push("## 已知限制", "");
    lines.push("- 两个扫描器均为静态/规则分析；NVIDIA 使用 `--no-llm`，不代表完整语义审计。");
    lines.push("- 来源校验只覆盖本地文件系统与 SKILL.md 元数据，未验证发布者签名或网络信誉。");
    lines.push("- 插件配置、Hooks、MCP 与运行时网络行为不在本次完整审计范围。");
    lines.push("- 报告不包含凭据；原始 JSON 仍可能含本地路径，请按敏感数据处理。");
    lines.push("- 未报告风险不代表安全；审计不完整的 Skill 不得据此判定通过。");
    lines.push("");
    lines.push("## 附件", "");
    for (const name of [
      "results.csv",
      "findings.csv",
      "coverage.csv",
      "impact.csv",
      "reviews.csv",
      "suppressed.csv",
      "evidence.csv",
      "index.html",
    ]) {
      lines.push(`- [${name}](${name})`);
    }
    lines.push("");
    write(join(runDir, "summary.md"), lines.join("\n"));
  }

  // ---- HTML --------------------------------------------------------------
  if (want.has("html")) {
    write(
      join(runDir, "index.html"),
      htmlReport(run, runDir, skills, riskFindings, advisories, suppressed),
    );
  }
  run.report_path = primaryReportFile(runDir, [...want]);
  return run.report_path;
}

function htmlReport(
  run: AuditRun,
  runDir: string,
  skills: SkillAudit[],
  riskFindings: Row[],
  advisories: Row[],
  suppressed: Row[],
): string {
  const counts = run.riskCounts;
  let incompleteEngines = 0;
  for (const skill of skills) {
    for (const engine of Object.values(skill.engines)) {
      if (engine.completeness !== Completeness.COMPLETE) incompleteEngines++;
    }
  }
  const cards: [string, string | number][] = run.inventory_only
    ? [
        ["盘点 Skills", skills.length],
        ["扫描状态", "未运行扫描器"],
        ["缓存命中", run.cache_hits],
      ]
    : [
        ["CRITICAL", counts.CRITICAL ?? 0],
        ["HIGH", counts.HIGH ?? 0],
        ["MEDIUM", counts.MEDIUM ?? 0],
        ["LOW", counts.LOW ?? 0],
        ["提示 INFO", run.advisoryCount],
        ["审计完整", `${run.completeCount}/${skills.length}`],
        ["未完成引擎", incompleteEngines],
        ["待复核", run.reviewCount],
        ["缓存命中", run.cache_hits],
      ];
  const cardHtml = cards
    .map(
      ([label, value]) =>
        `<div class="card"><span>${e(label)}</span><strong>${e(String(value))}</strong></div>`,
    )
    .join("");

  const skillRows: string[] = [];
  for (const skill of skills) {
    let riskCell: string;
    let completenessCell: string;
    let verdictCell: string;
    let divergenceCell: string;
    let advisoryCell: string;
    let reviewCell: string;
    let riskToken: string;
    if (run.inventory_only) {
      riskCell = "— 未扫描";
      completenessCell = "— 未运行";
      verdictCell = "仅盘点";
      divergenceCell = "—";
      advisoryCell = "—";
      reviewCell = "—";
      riskToken = "UNSCANNED";
    } else {
      riskCell =
        `${RISK_ICON[skill.riskLevel] ?? ""} ${e(skill.riskLevel)}` +
        `<br><small>最高单条 ${e(skill.findingMaxSeverity)}</small>`;
      completenessCell = `${COMPLETENESS_ICON[skill.completeness] ?? ""} ${e(skill.completeness)}`;
      verdictCell = `${VERDICT_ICON[skill.verdict] ?? ""} ${e(skill.verdict)}`;
      divergenceCell = skill.divergent ? "是" : "否";
      advisoryCell = String(skill.advisoryCount);
      reviewCell = `${e(reviewLabel(skill))}<br><small>${skill.unreviewedCount} 条未复核</small>`;
      riskToken = skill.riskLevel;
    }
    skillRows.push(
      "<tr " +
        `data-risk="${e(riskToken)}" ` +
        `data-completeness="${e(skill.completeness)}" ` +
        `data-review="${skill.reviewRequired ? "yes" : "no"}" ` +
        `data-review-status="${e(reviewTokens(skill))}" ` +
        `data-engine="${e(engineTokens(skill))}" ` +
        `data-source="${e(skill.source.status)}" ` +
        `data-text="${e(`${skill.name} ${skill.agents.join(" ")}`.toLowerCase())}">` +
        `<td><strong>${e(skill.name)}</strong><br><small>${e(skill.path)}</small></td>` +
        `<td>${riskCell}</td>` +
        `<td>${completenessCell}</td>` +
        `<td>${verdictCell}</td>` +
        `<td>${e(engineStatus(skill))}</td>` +
        `<td>${divergenceCell}</td>` +
        `<td>${advisoryCell}</td>` +
        `<td>${reviewCell}</td>` +
        `<td>${e(agentsOf(skill))}</td>` +
        `<td>${e(skill.source.status)}</td>` +
        `<td>${evidenceLinks(skill, runDir)}</td>` +
        "</tr>",
    );
  }

  const findingTable = (rows: Row[]): string => {
    if (!rows.length) return '<p class="empty">没有记录。</p>';
    const body = rows.map((row) => {
      const evidence = rel(s(row[12]), runDir);
      return (
        `<tr><td>${e(s(row[1]))}</td>` +
        `<td>${e(s(row[2]))}</td>` +
        `<td><code>${e(s(row[3]))}</code></td>` +
        `<td>${e(s(row[4]))}</td>` +
        `<td>${e(s(row[6]))}</td>` +
        `<td>${e(s(row[7]))}</td>` +
        `<td>${e(s(row[8]))}<br><small>${e(s(row[9]))}:${e(s(row[10]))}</small></td>` +
        `<td>${e(s(row[11]))}</td>` +
        `<td><a href="${e(evidence)}">原始 JSON</a></td></tr>`
      );
    });
    return (
      '<table class="findings"><thead><tr><th>Skill</th><th>引擎</th><th>规则</th>' +
      "<th>严重度</th><th>复核</th><th>类别</th><th>说明</th><th>影响 Agent</th><th>证据</th>" +
      `</tr></thead><tbody>${body.join("")}</tbody></table>`
    );
  };

  const suppressedHtml = suppressed.length
    ? "<table><thead><tr><th>Skill</th><th>引擎</th><th>规则</th>" +
      "<th>严重度</th><th>说明</th><th>证据</th></tr></thead><tbody>" +
      suppressed
        .map(
          (row) =>
            `<tr><td>${e(s(row[1]))}</td>` +
            `<td>${e(s(row[2]))}</td>` +
            `<td><code>${e(s(row[3]))}</code></td>` +
            `<td>${e(s(row[4]))}</td>` +
            `<td>${e(s(row[5]))}</td>` +
            `<td><a href="${e(rel(s(row[8]), runDir))}">原始 JSON</a></td></tr>`,
        )
        .join("") +
      "</tbody></table>"
    : '<p class="empty">没有被引擎策略抑制的发现。</p>';

  const coverageRows = run.coverage
    .map(
      (row) =>
        `<tr><td>${e(s(get(row, "agent", "")))}</td>` +
        `<td>${e(s(get(row, "path", "")))}</td>` +
        `<td>${e(s(get(row, "status", "")))}</td>` +
        `<td>${s(get(row, "skills", 0))}</td>` +
        `<td>${e(warnings(row, "; ") || "无")}</td></tr>`,
    )
    .join("");

  const engineCoverageRows = skills
    .flatMap((skill) => Object.values(skill.engines).map((engine) => ({ skill, engine })))
    .map(
      ({ skill, engine }) =>
        `<tr><td>${e(skill.name)}</td>` +
        `<td>${e(engine.engine)}</td>` +
        `<td>${e(engine.status)}</td>` +
        `<td>${e(engine.completeness)}</td>` +
        `<td>${e(exitOrNA(engine))}</td>` +
        `<td>${engine.elapsed_ms}ms</td>` +
        `<td>${engine.cache_hit ? "命中" : "否"}</td>` +
        `<td>${e(engine.completeness_detail || engine.error || "无")}</td></tr>`,
    )
    .join("");

  const evidenceRows = skills
    .flatMap((skill) => Object.values(skill.engines).map((engine) => ({ skill, engine })))
    .map(
      ({ skill, engine }) =>
        `<tr><td>${e(skill.name)}</td>` +
        `<td>${e(engine.engine)}</td>` +
        `<td>${e(engine.engine_version)}</td>` +
        `<td>${e(exitOrNA(engine))}</td>` +
        `<td>${engine.elapsed_ms}ms</td>` +
        `<td>${engine.cache_hit ? "命中" : "否"}</td>` +
        `<td><a href="${e(rel(engine.evidence_path, runDir))}">JSON</a></td>` +
        `<td><code>${e(engine.evidence_sha256)}</code></td></tr>`,
    )
    .join("");

  const suggestionItems =
    suggestions(skills)
      .map((item) => `<li>${e(item)}</li>`)
      .join("") || "<li>无需立即处置。</li>";

  const noticeHtml = run.inventory_only
    ? "仅盘点：未调用扫描器，本报告不含风险或复核结论。风险等级是检查结果，不是恶意判定；禁止依据本报告自动删除 Skills。"
    : "风险等级是检查结果，不是恶意判定。未报告风险不代表安全；审计不完整不得当作通过。INFO 仅作提示，不计入风险。禁止依据本报告自动删除 Skills。";

  const title = `DevKit Skills 安全审计 · ${run.run_id}`;
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(title)}</title>
<style>
:root{--fg:#172332;--muted:#586474;--line:#d8dee8;--bg:#fff;--card:#f6f8fb;--accent:#145c9e;--warn:#8a5a00;--bad:#a4232b;--ok:#1d6b3a}
@media (prefers-color-scheme:dark){:root{--fg:#e8edf4;--muted:#a9b4c2;--line:#39424f;--bg:#11161d;--card:#1a222c;--accent:#7ab8ff;--warn:#f0c36a;--bad:#ff8790;--ok:#7ddba0}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1180px;margin:0 auto;padding:36px 22px 64px}h1{font-size:28px;letter-spacing:-.02em;margin:0 0 6px}h2{font-size:19px;margin:34px 0 12px}small,.muted{color:var(--muted)}a{color:var(--accent)}
.meta{display:flex;flex-wrap:wrap;gap:8px 22px;color:var(--muted);font-size:13px;margin:10px 0 18px}
.notice{border-left:3px solid var(--warn);background:var(--card);padding:10px 14px;margin:16px 0;color:var(--fg)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:18px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px} .card span{display:block;color:var(--muted);font-size:12px} .card strong{font-size:22px}
.filters{display:flex;flex-wrap:wrap;gap:10px;margin:14px 0}input,select{font:inherit;padding:7px 9px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);max-width:100%}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}th{color:var(--muted);font-weight:600;background:var(--card)}
code{font-size:12px} .empty{color:var(--muted)} .scroll{overflow:auto;border:1px solid var(--line);border-radius:8px}
footer{margin-top:40px;color:var(--muted);font-size:12px} @media print{.filters{display:none}body{background:#fff;color:#000}a{color:#000}}
</style>
<main>
<h1>DevKit · Skills 安全审计</h1>
<div class="meta"><span>运行 ${e(run.run_id)}</span><span>${e(run.started_at)}</span><span>${e(run.finished_at || "未完成")}</span><span>${e(run.scope)}</span></div>
<div class="notice">${e(noticeHtml)}</div>
<div class="cards">${cardHtml}</div>
<p class="muted">引擎：${e(
    sortedEntries(run.engine_versions)
      .map(([k, v]) => `${k} ${v}`)
      .join("；"),
  )} · 缓存 ${run.cache_enabled ? "开启" : "关闭"}</p>
<h2>Skills 总览</h2>
<div class="filters">
<label>搜索 <input id="q" type="search" placeholder="Skill 或 Agent"></label>
<label>风险 <select id="risk"><option value="">全部</option><option>CRITICAL</option><option>HIGH</option><option>MEDIUM</option><option>LOW</option><option>NONE</option><option>UNKNOWN</option><option value="UNSCANNED">未扫描（仅盘点）</option></select></label>
<label>完整性 <select id="completeness"><option value="">全部</option><option>COMPLETE</option><option>PARTIAL</option><option>FAILED</option><option>NOT_RUN</option></select></label>
<label>复核 <select id="review"><option value="">全部</option><option value="yes">需复核</option><option value="no">否</option></select></label>
<label>复核状态 <select id="review-status"><option value="">全部</option><option>UNREVIEWED</option><option>ACKNOWLEDGED</option><option>CONFIRMED_RISK</option><option>FALSE_POSITIVE</option><option>ACCEPTED_RISK</option><option>MITIGATED</option><option>NONE</option></select></label>
<label>引擎状态 <select id="engine-status"><option value="">全部</option><option>OK</option><option>PARTIAL</option><option>TIMEOUT</option><option>EXIT_ERROR</option><option>CONFIG_ERROR</option><option>PARSE_ERROR</option><option>SCHEMA_MISMATCH</option><option>MISSING_ENGINE</option><option>SKIPPED</option><option>INTERRUPTED</option><option>NOT_RUN</option></select></label>
<label>来源 <select id="source"><option value="">全部</option><option>VERIFIED_LOCAL</option><option>ADVISORY</option><option>SUSPICIOUS</option><option>BROKEN</option><option>UNKNOWN</option></select></label>
</div>
<div class="scroll"><table id="skills"><thead><tr><th>Skill</th><th>风险</th><th>完整性</th><th>结论</th><th>引擎状态</th><th>分歧</th><th>INFO</th><th>复核</th><th>影响 Agent</th><th>来源</th><th>证据</th></tr></thead><tbody>${skillRows.join("")}</tbody></table></div>
<h2>风险发现</h2>
${findingTable(riskFindings)}
<h2>提示与建议（INFO）</h2>
${findingTable(advisories)}
<h2>被策略抑制（仍记录，不计入风险）</h2>
${suppressedHtml}
<h2>目录覆盖</h2>
<div class="scroll"><table><thead><tr><th>Agent</th><th>路径</th><th>状态</th><th>Skills</th><th>警告</th></tr></thead><tbody>${coverageRows}</tbody></table></div>
<h3>引擎执行覆盖</h3>
<div class="scroll"><table><thead><tr><th>Skill</th><th>引擎</th><th>状态</th><th>完整性</th><th>退出码</th><th>耗时</th><th>缓存</th><th>失败/降级原因</th></tr></thead><tbody>${engineCoverageRows}</tbody></table></div>
<h2>证据附件</h2>
<div class="scroll"><table><thead><tr><th>Skill</th><th>引擎</th><th>版本</th><th>退出码</th><th>耗时</th><th>缓存</th><th>原始 JSON</th><th>SHA-256</th></tr></thead><tbody>${evidenceRows}</tbody></table></div>
<h2>处置建议</h2><ul>${suggestionItems}</ul>
<h2>已知限制</h2>
<ul><li>静态/规则分析不等于完整语义审计；NVIDIA 使用 <code>--no-llm</code>。</li><li>来源校验未验证发布者签名或网络信誉。</li><li>插件、Hooks、MCP 与运行时行为未完整审计。</li><li>原始 JSON 可能含本地路径，请按敏感数据处理。</li></ul>
<footer>Markdown <a href="summary.md">summary.md</a> · CSV <a href="results.csv">results</a> / <a href="findings.csv">findings</a> / <a href="coverage.csv">coverage</a> / <a href="impact.csv">impact</a> / <a href="reviews.csv">reviews</a> / <a href="suppressed.csv">suppressed</a> / <a href="evidence.csv">evidence</a></footer>
</main>
<script>
(function(){
  const q=document.getElementById('q'), risk=document.getElementById('risk'),
    comp=document.getElementById('completeness'), rev=document.getElementById('review'),
    revStatus=document.getElementById('review-status'),
    engineStatus=document.getElementById('engine-status'),
    src=document.getElementById('source');
  const rows=[...document.querySelectorAll('#skills tbody tr')];
  function has(value, list){ return !value || list.split(',').includes(value); }
  function apply(){
    const text=(q.value||'').toLowerCase();
    for(const row of rows){
      const okText=!text||row.dataset.text.includes(text);
      const okRisk=!risk.value||row.dataset.risk===risk.value;
      const okComp=!comp.value||row.dataset.completeness===comp.value;
      const okRev=!rev.value||row.dataset.review===rev.value;
      const okRevStatus=has(revStatus.value, row.dataset.reviewStatus||'');
      const okEngine=has(engineStatus.value, row.dataset.engine||'');
      const okSrc=!src.value||row.dataset.source===src.value;
      row.hidden=!(okText&&okRisk&&okComp&&okRev&&okRevStatus&&okEngine&&okSrc);
    }
  }
  for(const el of [q,risk,comp,rev,revStatus,engineStatus,src]) el.addEventListener('input',apply);
})();
</script>
</html>
`;
}
