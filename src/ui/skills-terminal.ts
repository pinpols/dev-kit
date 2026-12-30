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
import { type PipelineStep, renderPipeline } from "./layout.ts";
import { type ScanStageId, type ScanStageState, scanStageLabel } from "./scan-stage.ts";
import {
  divider,
  fileLink,
  fitVisible,
  padVisible,
  palette,
  termWidth,
  tildePath,
} from "./theme.ts";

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

  const p = palette(false);
  const cols = Math.max(50, termWidth() - 1);

  const counts = run.riskCounts;
  const riskLine = [
    (counts.CRITICAL ?? 0) > 0 ? p.critical(`CRITICAL ${counts.CRITICAL}`) : p.muted("CRITICAL 0"),
    (counts.HIGH ?? 0) > 0 ? p.high(`HIGH ${counts.HIGH}`) : p.muted("HIGH 0"),
    (counts.MEDIUM ?? 0) > 0 ? p.medium(`MEDIUM ${counts.MEDIUM}`) : p.muted("MEDIUM 0"),
    (counts.LOW ?? 0) > 0 ? p.low(`LOW ${counts.LOW}`) : p.muted("LOW 0"),
    p.info(`INFO ${run.advisoryCount}`),
  ].join(p.border(" · "));

  const healthLine = [
    p.dim(`审计完整 ${run.completeCount}/${run.skills.length}`),
    run.reviewCount > 0 ? p.dim(`待复核 ${run.reviewCount}`) : p.muted("待复核 0"),
    run.failedCount > 0 ? p.critical(`不完整 ${run.failedCount}`) : p.muted("不完整 0"),
  ].join(p.border(" · "));

  out.push(`  ${p.bold(head[0] as string)}`);
  if (head[1]) out.push(`  ${p.dim(head[1])}`);
  if (!run.inventory_only) {
    const steps: PipelineStep[] = [
      { label: "盘点", status: "ok", detail: `${run.skills.length}` },
      {
        label: "缓存",
        status: run.cache_enabled ? "ok" : "skip",
        detail: run.cache_enabled ? `命中 ${run.cache_hits}` : "关闭",
      },
      {
        label: "双引擎",
        status:
          run.failedCount > 0 ? "error" : run.completeCount < run.skills.length ? "warn" : "ok",
        detail: `${run.completeCount}/${run.skills.length}`,
      },
      { label: "报告", status: run.report_path ? "ok" : "skip" },
    ];
    out.push(renderPipeline(steps, { width: cols, indent: 2 }));
    out.push(`  ${riskLine}`);
    out.push(`  ${healthLine}`);
    out.push(
      `  ${p.muted("提示：风险等级不是恶意判定；INFO 不计入风险；审计不完整不得当作通过。")}`,
    );
    const missingHints: string[] = [];
    for (const [eng, probe] of Object.entries(run.engine_probes)) {
      if (probe.available) continue;
      if (eng === "cisco") missingHints.push("cisco: uv tool install cisco-ai-skill-scanner");
      else if (eng === "nvidia") missingHints.push("nvidia: uv tool install skillspector");
      else missingHints.push(eng);
    }
    if (missingHints.length > 0) {
      out.push(
        `  ${p.medium(`▲ 缺失扫描引擎：${missingHints.join(" · ")}（仅盘点可加 --inventory-only）`)}`,
      );
    }
  } else {
    for (const line of head.slice(2)) out.push(`  ${p.dim(line)}`);
  }
  out.push(`  ${divider(Math.max(34, cols - 6), p)}`);

  const fmtRisk = (level: string): string => {
    const label = padVisible(level, 8);
    if (level === "CRITICAL") return p.critical(`● ${label}`);
    if (level === "HIGH") return p.high(`◆ ${label}`);
    if (level === "MEDIUM") return p.medium(`◐ ${label}`);
    if (level === "LOW") return p.low(`◔ ${label}`);
    if (level === "INFO") return p.info(`○ ${label}`);
    if (level === "NONE") return p.ok(`✓ ${label}`);
    return p.brandEnd(`? ${label}`);
  };
  const fmtComp = (comp: string): string => {
    const label = padVisible(comp, 8);
    // Calm muted baseline for COMPLETE so PARTIAL / FAILED stand out immediately
    if (comp === "COMPLETE") return p.muted(label);
    if (comp === "PARTIAL") return p.medium(label);
    if (comp === "FAILED") return p.critical(label);
    return p.muted(label);
  };
  const fmtReview = (skill: SkillAudit): string => {
    if (skill.unreviewedCount) return p.dim(`${skill.unreviewedCount} 待复核`);
    const label = reviewCell(skill);
    if (label === "确认风险") return p.critical(label);
    if (label === "已复核" || label === "误报") return p.ok(label);
    return p.muted(label);
  };
  const fmtAgents = (agents: string[]): string => {
    if (!agents.length) return "未知";
    if (agents.length <= 2) return agents.join(", ");
    return `${agents.slice(0, 2).join(", ")} +${agents.length - 2}`;
  };

  const nameW = Math.min(26, Math.max(12, ...shown.map((s) => width(s.name))) + 2);
  // Fixed visible width of `  <risk:10> <comp:8> <name:nameW> ` = 2 + 10 + 1 + 8 + 1 + nameW + 1
  const metaW = Math.max(14, cols - (23 + nameW));
  for (const skill of shown) {
    const left = `${fmtRisk(skill.riskLevel)} ${fmtComp(skill.completeness)} ${p.white(padVisible(skill.name, nameW))}`;
    // Truncate only the plain segments so ANSI colors on the left are NEVER stripped!
    const enginePlain = engineCell(skill);
    const agentsPlain = fmtAgents(skill.agents);
    const reviewCol = fmtReview(skill);
    const engW = Math.min(34, Math.max(12, Math.floor(metaW * 0.55)));
    const agentW = Math.max(8, metaW - engW - 14);
    const tailText = `${p.dim(fitVisible(enginePlain, engW))} ${p.border("·")} ${reviewCol} ${p.border("·")} ${p.dim(fitVisible(agentsPlain, agentW))}`;
    out.push(`  ${left} ${tailText}`);
  }
  out.push(`  ${divider(Math.max(34, cols - 6), p)}`);

  if (verbose) {
    let detailCount = 0;
    for (const skill of shown) {
      const lines = detailLines(skill);
      if (!lines.length) continue;
      out.push(p.bold(skill.name));
      for (const l of lines) {
        if (detailCount >= 200) {
          out.push(p.dim("... 其余详情见报告"));
          break;
        }
        out.push(p.dim(l));
        detailCount++;
      }
    }
  }
  if (run.report_path) {
    const linked = fileLink(run.report_path, tildePath(run.report_path));
    out.push(
      `  📄 ${p.accent(linked)}  ${p.dim("(Cmd+点击 或输入")} ${p.accent("open")} ${p.dim("打开)")}`,
    );
    if (run.skills.length > maxRows) {
      out.push(p.muted(`  其余 ${run.skills.length - maxRows} 个 Skill 见报告`));
    }
  } else if (run.skills.length > maxRows) {
    out.push(p.muted(`  其余 ${run.skills.length - maxRows} 个 Skill 见报告`));
  }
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
  private onStages?: (stages: ScanStageState[]) => void;
  private stages: ScanStageState[] = [
    { id: "discover", label: "资产发现", status: "pending" },
    { id: "dedup", label: "内容去重", status: "pending" },
    { id: "cache", label: "缓存检查", status: "pending" },
    { id: "scan", label: "双引擎扫描", status: "pending" },
    { id: "summarize", label: "风险汇总", status: "pending" },
    { id: "report", label: "报告生成", status: "pending" },
  ];
  private skills = 0;
  private total: number | null = null;
  private completed = 0;
  private cached = 0;
  private latest = "";
  private startedAt = 0;
  private active = false;

  constructor(
    sink: Sink,
    opts: { plain?: boolean; quiet?: boolean; onStages?: (stages: ScanStageState[]) => void } = {},
  ) {
    this.sink = sink;
    this.plain = opts.plain ?? false;
    this.quiet = opts.quiet ?? false;
    this.onStages = opts.onStages;
  }

  private emitStages(): void {
    if (!this.onStages) return;
    this.onStages(this.stages.map((s) => ({ ...s })));
  }

  private updateStage(id: ScanStageId, patch: Partial<ScanStageState>): void {
    const idx = this.stages.findIndex((s) => s.id === id);
    if (idx < 0) return;
    this.stages[idx] = { ...this.stages[idx]!, ...patch };
    this.emitStages();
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
    if (event === "stage") {
      const stageId = data.stage as ScanStageId | undefined;
      const status = data.status as ScanStageState["status"] | undefined;
      if (stageId && status) {
        this.updateStage(stageId, {
          status,
          detail: typeof data.detail === "string" ? data.detail : undefined,
          ...(stageId === "scan" && data.engines !== undefined
            ? { label: scanStageLabel(data.engines as readonly string[] | Record<string, unknown>) }
            : {}),
        });
      }
      return;
    }
    if (event === "start") {
      const totalTasks = asInt(data.total_tasks);
      this.skills = asInt(data.skills);
      this.total = totalTasks;
      this.completed = 0;
      this.cached = 0;
      this.latest = "";
      this.startedAt = Date.now();
      const label = scanStageLabel(
        data.engines as readonly string[] | Record<string, unknown> | undefined,
      );
      if (totalTasks <= 0) {
        this.updateStage("scan", {
          label,
          status: "skipped",
          detail: "无扫描任务",
          completed: 0,
          total: 0,
        });
        if (this.plain && !this.quiet) {
          this.sink(`开始扫描 ${data.skills ?? 0} 个 Skill / ${data.total_tasks ?? 0} 个任务\n`);
        }
        return;
      }
      this.updateStage("scan", {
        label,
        status: "active",
        completed: 0,
        total: totalTasks,
      });
      if (this.plain) {
        if (!this.quiet) {
          this.sink(`开始扫描 ${data.skills ?? 0} 个 Skill / ${data.total_tasks ?? 0} 个任务\n`);
        }
        return;
      }
      if (this.quiet) return;
      this.active = true;
      this.render();
      return;
    }
    if (event === "engine_done") {
      if (this.total !== null && this.total > 0) {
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
        this.updateStage("scan", {
          status: this.completed >= this.total ? "done" : "active",
          completed: this.completed,
          total: this.total,
        });
        if (this.active) this.render();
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
