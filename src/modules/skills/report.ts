/**
 * Markdown, HTML and CSV reports plus the evidence-ready run directory.
 *
 * Port of devkit/modules/skills/report.py. Pure file output: no terminal I/O.
 * Raw scanner JSON lives under `artifacts/raw` and is referenced by hash; it is
 * never rendered as HTML.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expandUser } from "../../core/config.ts";
import { ALL_REPORT_FORMATS, primaryReportFile, type ReportFormat } from "../../core/report.ts";
import { stampLocal } from "../../core/time.ts";
import { type AuditRun, Disposition, type Finding, ReviewStatus } from "./models.ts";
import {
  agentsOf,
  COMPLETENESS_ICON,
  csvEscape,
  csvRow,
  engineStatus,
  exitOrNA,
  findingRows,
  get,
  impactedOf,
  mdEscape,
  REVIEW_LABEL,
  RISK_ICON,
  type Row,
  rel,
  s,
  sn,
  sortedEntries,
  sortedSkills,
  suggestions,
  suppressedRows,
  VERDICT_ICON,
  warnings,
  yn,
} from "./report-helpers.ts";
import { renderHtmlReport } from "./report-html.ts";

export {
  COMPLETENESS_ICON,
  csvEscape,
  mdEscape,
  REVIEW_LABEL,
  RISK_ICON,
  VERDICT_ICON,
} from "./report-helpers.ts";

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

function writeCsv(path: string, header: string[], rows: Row[]): void {
  const body = rows.map((row) => csvRow(row.map((v) => csvEscape(v)))).join("");
  write(path, `\ufeff${csvRow(header)}${body}`);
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
      renderHtmlReport(run, runDir, skills, riskFindings, advisories, suppressed),
    );
  }
  run.report_path = primaryReportFile(runDir, [...want]);
  return run.report_path;
}
