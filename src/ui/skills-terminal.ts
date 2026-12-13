/**
 * Terminal presentation for a completed skills audit (replaces Rich).
 *
 * Returns strings / writes through an injected sink; never touches process
 * streams. Status, completeness, risk and review stay visually separate:
 * colour is only an auxiliary cue and every row keeps its text label.
 */
import {
  type AuditRun,
  Disposition,
  type EngineResult,
  ReviewStatus,
  type SkillAudit,
} from "../modules/skills/models.ts";
import { fitVisible, palette, termWidth } from "./theme.ts";

const ANSI: Record<string, string> = {
  red: "31",
  yellow: "33",
  cyan: "36",
  green: "32",
  magenta: "35",
  dim: "2",
  bold: "1",
};
const paint = (text: string, style: string | undefined): string =>
  style && ANSI[style] ? `\x1b[${ANSI[style]}m${text}\x1b[0m` : text;

const RISK_STYLE: Readonly<Record<string, string>> = {
  CRITICAL: "red",
  HIGH: "red",
  MEDIUM: "yellow",
  LOW: "yellow",
  INFO: "cyan",
  NONE: "green",
  UNKNOWN: "magenta",
};
const COMPLETENESS_STYLE: Readonly<Record<string, string>> = {
  COMPLETE: "green",
  PARTIAL: "yellow",
  FAILED: "red",
  NOT_RUN: "dim",
};
const RISK_ICON: Readonly<Record<string, string>> = {
  CRITICAL: "⛔",
  HIGH: "⛔",
  MEDIUM: "⚠️",
  LOW: "⚠️",
  INFO: "ℹ️",
  NONE: "✅",
  UNKNOWN: "❓",
};
const REVIEW_LABEL: Readonly<Record<string, string>> = {
  UNREVIEWED: "未复核",
  ACKNOWLEDGED: "已确认",
  CONFIRMED_RISK: "确认风险",
  FALSE_POSITIVE: "误报",
  ACCEPTED_RISK: "接受风险",
  MITIGATED: "已缓解",
};

export type Sink = (text: string) => void;

function engineCell(skill: SkillAudit): string {
  return ["cisco", "nvidia"]
    .map((name) => {
      const engine = Object.hasOwn(skill.engines, name) ? skill.engines[name] : undefined;
      return engine
        ? `${name.toUpperCase()} ${engine.riskLevel}/${engine.status}`
        : `${name.toUpperCase()} 未运行`;
    })
    .join("  ");
}

function reviewCell(skill: SkillAudit): string {
  if (skill.unreviewedCount) return `🔎 ${skill.unreviewedCount} 未复核`;
  const reviewable = skill.findings.filter(
    (f) => f.effective && f.disposition !== Disposition.ADVISORY,
  );
  if (!reviewable.length) return "—";
  const statuses = new Set(reviewable.map((f) => f.review_status));
  if (statuses.size === 1 && statuses.has(ReviewStatus.FALSE_POSITIVE)) return "误报";
  if (statuses.has(ReviewStatus.CONFIRMED_RISK)) return "确认风险";
  return "已复核";
}

function detailLines(skill: SkillAudit): string[] {
  const lines: string[] = [];
  for (const finding of [...skill.riskFindings, ...skill.advisories]) {
    let location = finding.file || "（未提供文件）";
    if (finding.line) location += `:${finding.line}`;
    lines.push(
      `    - ${finding.engine}/${finding.rule_id} ${finding.normalizedSeverity} ` +
        `${location} · ${finding.title} · ${REVIEW_LABEL[finding.review_status] ?? finding.review_status}`,
    );
    if (finding.fingerprint) {
      lines.push(
        `      fingerprint ${finding.fingerprint}${finding.evidence_ref ? ` · 证据 ${finding.evidence_ref}` : ""}`,
      );
    }
  }
  for (const reason of skill.incomplete_reasons) lines.push(`    ! 不完整：${reason}`);
  for (const reason of skill.source.reasons) lines.push(`    ! 来源：${reason}`);
  for (const advisory of skill.source.advisories) lines.push(`    ℹ 来源：${advisory}`);
  for (const note of skill.impact.notes) lines.push(`    ℹ 影响：${note}`);
  return lines;
}

export function summaryLines(run: AuditRun): string[] {
  const counts = run.riskCounts;
  const riskText = ["CRITICAL", "HIGH", "MEDIUM", "LOW"]
    .map((level) => `${level} ${counts[level] ?? 0}`)
    .join(" · ");
  const versions = Object.entries(run.engine_versions)
    .sort((a, b) => Buffer.compare(Buffer.from(a[0]), Buffer.from(b[0])))
    .map(([name, version]) => `${name} ${version}`)
    .join(" · ");
  const lines = [
    "DevKit / Skills · 双引擎安全审计",
    `${versions} · 缓存 ${run.cache_enabled ? "开启" : "关闭"} 命中 ${run.cache_hits}`,
  ];
  if (run.inventory_only) {
    lines.push(
      `仅盘点：${run.skills.length} 个内容唯一 Skill · 未调用扫描器 · 不产生风险或复核结论`,
    );
    lines.push("提示：盘点结果不是安全结论；需要风险审计时去掉 --inventory-only。");
    return lines;
  }
  lines.push(
    `${riskText} · 提示 INFO ${run.advisoryCount} · ` +
      `审计完整 ${run.completeCount}/${run.skills.length} · ` +
      `待复核 ${run.reviewCount} · 不完整 ${run.failedCount}`,
  );
  lines.push("提示：风险等级不是恶意判定；INFO 不计入风险；审计不完整不得当作通过。");
  return lines;
}

const width = (text: string): number => Bun.stringWidth(text);
const pad = (text: string, w: number): string => text + " ".repeat(Math.max(0, w - width(text)));
const padEnd = (text: string, n: number): string => pad(text, n);

/** Render the summary as text (no trailing newline). */
export function showSummary(
  run: AuditRun,
  opts: { plain?: boolean; verbose?: boolean; maxRows?: number } = {},
): string {
  const plain = opts.plain ?? false;
  const verbose = opts.verbose ?? false;
  const maxRows = opts.maxRows ?? 40;
  const out: string[] = [];
  const head = summaryLines(run);
  const shown = run.skills.slice(0, maxRows);

  if (plain) {
    out.push(...head);
    for (const skill of shown) {
      out.push(
        `${padEnd(skill.riskLevel, 8)} ${padEnd(skill.completeness, 8)} ` +
          `${skill.name}: ${engineCell(skill)} · ${reviewCell(skill)} · ` +
          `${skill.agents.join(", ") || "未知 Agent"}`,
      );
      if (verbose) out.push(...detailLines(skill));
    }
    if (run.skills.length > maxRows)
      out.push(`... 其余 ${run.skills.length - maxRows} 个 Skill 见报告`);
    if (run.report_path) out.push(run.report_path);
    return out.join("\n");
  }

  out.push(paint(head[0] as string, "bold"));
  for (const line of head.slice(1)) out.push(paint(line, "dim"));
  const heads = ["风险", "完整性", "Skill", "引擎 风险/状态", "复核", "影响 Agent"];
  const body = shown.map((skill) => ({
    cols: [
      `${RISK_ICON[skill.riskLevel] ?? ""} ${skill.riskLevel}`,
      skill.completeness as string,
      skill.name,
      engineCell(skill),
      reviewCell(skill),
      skill.agents.join(", ") || "未知",
    ],
    styles: [RISK_STYLE[skill.riskLevel], COMPLETENESS_STYLE[skill.completeness]],
  }));
  const widths = heads.map((h, i) =>
    Math.max(width(h), ...body.map((b) => width(b.cols[i] as string))),
  );
  const line = (l: string, m: string, r: string) =>
    l + widths.map((w) => "─".repeat(w + 2)).join(m) + r;
  const row = (cols: string[], styles: (string | undefined)[] = []) =>
    `│ ${cols.map((c, i) => paint(pad(c, widths[i] as number), styles[i])).join(" │ ")} │`;
  out.push(line("┌", "┬", "┐"));
  out.push(
    row(
      heads,
      heads.map(() => "bold"),
    ),
  );
  out.push(line("├", "┼", "┤"));
  for (const b of body) out.push(row(b.cols, b.styles));
  out.push(line("└", "┴", "┘"));
  if (verbose) {
    let detailCount = 0;
    for (const skill of shown) {
      const lines = detailLines(skill);
      if (!lines.length) continue;
      out.push(paint(skill.name, "bold"));
      for (const l of lines) {
        if (detailCount >= 200) {
          out.push(paint("... 其余详情见报告", "dim"));
          break;
        }
        out.push(paint(l, "dim"));
        detailCount++;
      }
    }
  }
  if (run.skills.length > maxRows) {
    out.push(paint(`其余 ${run.skills.length - maxRows} 个 Skill 见报告`, "dim"));
  }
  if (run.report_path) out.push(`📄 ${run.report_path}`);
  return out.join("\n");
}

function asInt(value: unknown): number {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : 0;
}

/**
 * Progress callback `(event, data)`; writes through `sink` (stderr).
 * Plain mode prints a single start line; otherwise a single-line bar that is
 * rewritten in place. `quiet` suppresses everything, and becomes true after
 * the `finish` event, like the Python original.
 */
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

export class TerminalProgress {
  plain: boolean;
  quiet: boolean;
  private sink: Sink;
  private skills = 0;
  private total: number | null = null;
  private completed = 0;
  private cached = 0;
  private latest = "";
  private startedAt = 0;
  private active = false;

  constructor(sink: Sink, opts: { plain?: boolean; quiet?: boolean } = {}) {
    this.sink = sink;
    this.plain = opts.plain ?? false;
    this.quiet = opts.quiet ?? false;
  }

  private render(): void {
    const p = palette(this.plain);
    const total = this.total as number;
    const pct = Math.min(100, Math.floor((this.completed / total) * 100));
    const slots = 16;
    const filled = Math.min(slots, Math.floor((this.completed / total) * slots));
    const bar = p.accent("━".repeat(filled)) + p.border("─".repeat(slots - filled));
    const secs = Math.floor((Date.now() - this.startedAt) / 1000);
    const clock = `${Math.floor(secs / 3600)}:${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`;
    const spin = p.accent(SPINNER[this.completed % SPINNER.length]!);
    const scope = this.skills > 0 ? p.dim(`(${this.skills} Skills)`) : "";
    const cachePart = this.cached > 0 ? ` · ${p.ok(`缓存 ${this.cached}`)}` : "";
    const tail = this.latest ? ` · ${p.dim(this.latest)}` : "";
    const line = `${spin} ${p.bold("扫描中")}${scope ? ` ${scope}` : ""} ${bar} ${p.white(`${this.completed}/${total}`)} ${p.dim(`(${pct}%)`)}${cachePart} ${p.dim(clock)}${tail}`;
    const cols = Math.max(40, termWidth() - 1);
    this.sink(`\r\x1b[2K${fitVisible(line, cols)}`);
  }

  readonly call = (event: string, data: Record<string, unknown> = {}): void => {
    if (event === "start") {
      if (this.plain) {
        if (!this.quiet) {
          this.sink(`开始扫描 ${data.skills ?? 0} 个 Skill / ${data.total_tasks ?? 0} 个任务\n`);
        }
        return;
      }
      if (this.quiet) return;
      this.skills = asInt(data.skills);
      this.total = asInt(data.total_tasks) || 1;
      this.completed = 0;
      this.cached = 0;
      this.latest = "";
      this.startedAt = Date.now();
      this.active = true;
      this.render();
      return;
    }
    if (event === "engine_done") {
      if (this.active && this.total !== null) {
        this.completed += 1;
        const res = data.result as EngineResult | undefined;
        if (res?.cache_hit) this.cached += 1;
        const skillName = typeof data.skill === "string" ? data.skill : "";
        const engineName = typeof data.engine === "string" ? data.engine.toUpperCase() : "";
        if (skillName) {
          const tag = res
            ? `${engineName} ${res.riskLevel === "NONE" ? "✓" : res.riskLevel}`
            : engineName;
          this.latest = tag ? `${skillName} [${tag}]` : skillName;
        }
        this.render();
      }
      return;
    }
    if (event === "finish") {
      if (this.active) {
        this.sink("\n");
        this.active = false;
        this.total = null;
      }
      this.quiet = true;
    }
  };
}
