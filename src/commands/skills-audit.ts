/** Read-only skills audit commands: scan, reports, diff, verify. */
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { append, flag, int, reportOptions, str } from "../cli/spec.ts";
import { expandUser } from "../core/config.ts";
import type { Args } from "../core/policy.ts";
import { resolveReportFormats } from "../core/report.ts";
import { type Result, result, UsageError } from "../core/result.ts";
import { runAudit, scanOptions } from "../modules/skills/audit.ts";
import { inspectSkillCollisions } from "../modules/skills/collisions.ts";
import { diffSkillRuns, formatSkillsDiffText } from "../modules/skills/diff.ts";
import { loadRoots } from "../modules/skills/inventory.ts";
import { isDir, isFile, isSymlink, pyNormPath, sortedUnique } from "../modules/skills/pyutil.ts";
import { verifySkillsRemediation } from "../modules/skills/verify.ts";
import { showSummary, TerminalProgress } from "../ui/skills-terminal.ts";
import { tildePath } from "../ui/theme.ts";
import {
  type AddSkillsCommand,
  dbOpt,
  jsonFlag,
  openReport,
  openWithSystem,
  positive,
} from "./skills-common.ts";
import { present } from "./system.ts";

const FORMAT_FILE: Readonly<Record<string, string>> = {
  html: "index.html",
  md: "summary.md",
  csv: "results.csv",
};

async function scanSkills(args: Args, ctx: import("../cli/spec.ts").Ctx) {
  const roots = args.full ? loadRoots({ extra: args.extra, full: true }) : null;
  const options = scanOptions({
    roots,
    full: args.full,
    busy_timeout_ms: args.busyTimeoutMs,
    output_dir: args.outputDir,
    report_formats: resolveReportFormats({
      report: Boolean(args.report),
      reportFormats: args.reportFormats,
      explicitOutput: Boolean(args.explicitOutput),
      open: Boolean(args.open),
    }),
    db_path: args.noDb ? null : args.dbPath,
    extra: [...(args.extra ?? [])],
    jobs: args.jobs,
    timeout: args.timeout,
    no_cache: args.noCache,
    refresh: args.refresh,
    cache_ttl_days: args.cacheTtlDays,
    engines: args.engines?.length ? [...args.engines] : ["cisco", "nvidia"],
    inventory_only: args.inventoryOnly,
    limit: args.limit ?? null,
    open_report: Boolean(args.open),
    no_open: !args.open,
  });
  const progress = new TerminalProgress(ctx.progress, {
    plain: args.plain,
    quiet: args.json,
    onStages: ctx.onStages,
  });
  let run: Awaited<ReturnType<typeof runAudit>>;
  try {
    run = await runAudit(options, { progress: progress.call, signal: ctx.signal });
  } finally {
    progress.call("finish", {});
  }
  if (args.open && run.report_path) await openReport(run.report_path);
  const reports = run.report_path
    ? [
        {
          path: run.report_path,
          format: run.report_path.endsWith(".html")
            ? "HTML"
            : run.report_path.endsWith(".csv")
              ? "CSV"
              : run.report_path.endsWith(".md")
                ? "MD"
                : "FILE",
        },
      ]
    : undefined;
  return result(
    run.toDict(),
    () => showSummary(run, { plain: args.plain, verbose: args.verbose }),
    run.exitCode,
    reports,
  );
}

async function listReports(args: Args): Promise<Result> {
  const root = pyNormPath(expandUser(args.outputDir));
  const roots = args.explicitOutput
    ? [root]
    : [root, pyNormPath(join(process.env.HOME || homedir(), "agent-security-reports"))];
  const found: string[] = [];
  for (const base of roots) {
    let names: string[];
    try {
      names = readdirSync(base);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!(name.startsWith("devkit-skills-") || name.startsWith("agent-security-"))) continue;
      const directory = join(base, name);
      if (!isDir(directory) || isSymlink(directory)) continue;
      for (const file of ["index.html", "inventory.json"]) {
        const p = join(directory, file);
        if (isFile(p) && !isSymlink(p)) found.push(p);
      }
    }
  }
  const paths = sortedUnique(found).reverse();

  if (args.open) {
    let target: string | null = null;
    if (args.path) {
      target = pyNormPath(expandUser(args.path));
    } else if (paths.length > 0) {
      const latestDir = dirname(paths[0]!);
      const fmt = String(args.format ?? "html");
      target = fmt === "dir" ? latestDir : join(latestDir, FORMAT_FILE[fmt] ?? "index.html");
    }
    if (!target || (!isFile(target) && !isDir(target))) {
      throw new UsageError(target ? `未找到报告文件: ${target}` : "没有找到可打开的扫描报告");
    }
    const ok = await openWithSystem(target);
    if (!ok) throw new UsageError(`无法使用系统默认应用打开: ${tildePath(target)}`);
    return result({ opened: target }, `  已打开 ${tildePath(target)}`);
  }

  return result(paths, paths.join("\n") || "没有找到扫描报告");
}

async function diffSkills(args: Args): Promise<Result> {
  const diff = diffSkillRuns(args.dbPath, {
    fromRunId: args.fromRun,
    toRunId: args.toRun,
    busyTimeoutMs: args.busyTimeoutMs,
  });
  const { exitCode, ...data } = diff;
  return result(data, formatSkillsDiffText(diff), exitCode);
}

async function verifySkills(args: Args): Promise<Result> {
  const checks = verifySkillsRemediation({
    dbPath: args.dbPath,
    extra: [...(args.extra ?? [])],
    busyTimeoutMs: args.busyTimeoutMs,
  });
  return present(args, checks);
}

async function collisionsSkills(args: Args): Promise<Result> {
  const checks = inspectSkillCollisions({
    extra: [...(args.extra ?? [])],
    full: Boolean(args.full),
  });
  return present(args, checks);
}

export function registerSkillsScan(add: AddSkillsCommand): void {
  add({
    path: ["skills", "scan"],
    summary: "发现并扫描 Skills，生成 MD/HTML/CSV 报告",
    keywords: ["审计", "扫描", "安全", "skill", "scan"],
    options: [
      flag(["--plain"], "plain", "纯文本终端输出", { exclusive: "mode" }),
      flag(["--json"], "json", "输出运行 JSON", { exclusive: "mode" }),
      flag(["--inventory-only"], "inventoryOnly", "只盘点，不调用扫描器"),
      flag(["--verbose", "-v"], "verbose", "显示规则、文件行号、复核 fingerprint 与证据路径"),
      append(["--engine"], "engines", "cisco 行为分析 · nvidia 静态规则（可重复）", {
        choices: ["cisco", "nvidia"],
      }),
      int(["--jobs"], "jobs", "并发任务数 1–32", { ...positive, min: 1, max: 32 }),
      int(["--timeout"], "timeout", "单个引擎超时秒数", { ...positive, min: 1, max: 2147483 }),
      int(["--cache-ttl-days"], "cacheTtlDays", "缓存有效天数", {
        ...positive,
        min: 1,
        max: 365000,
      }),
      flag(["--no-cache"], "noCache", "不读也不写扫描缓存"),
      flag(["--refresh"], "refresh", "忽略已有缓存并重扫"),
      flag(["--no-db"], "noDb", "不使用 SQLite（无缓存/复核）"),
      dbOpt(),
      ...reportOptions(),
      append(["--extra"], "extra", "额外 Skill 根目录", { default: [] }),
      int(["--limit"], "limit", "仅扫描前 N 个内容唯一项", positive),
      flag(["--open"], "open", "生成后打开 HTML", { exclusive: "open" }),
      flag(["--no-open"], "noOpen", "不打开报告（默认）", { exclusive: "open" }),
      flag(["--full"], "full", "额外纳入配置的插件目录"),
      flag(["--incremental"], "incremental", "允许增量缓存"),
    ],
    handler: scanSkills,
  });
}

export function registerSkillsReports(add: AddSkillsCommand): void {
  add({
    path: ["skills", "reports"],
    summary: "列出或用系统默认应用打开扫描报告（HTML/MD/CSV）",
    options: [
      str(["--output-dir"], "outputDir"),
      flag(["--open"], "open", "使用系统默认应用打开最新报告"),
      str(["--format"], "format", "打开格式：html · md · csv · dir（默认 html）", {
        choices: ["html", "md", "csv", "dir"],
      }),
      str(["--path"], "path", "指定要打开的本地报告文件路径"),
      jsonFlag(),
    ],
    handler: listReports,
  });
}

export function registerSkillsDiffVerify(add: AddSkillsCommand): void {
  add({
    path: ["skills", "diff"],
    summary: "对比两次历史扫描的新增/消除风险与资产变化（只读）",
    options: [
      str(["--from"], "fromRun", "起始 run_id（默认倒数第二次扫描）"),
      str(["--to"], "toRun", "目标 run_id（默认最近一次扫描）"),
      jsonFlag(),
      dbOpt(),
    ],
    handler: diffSkills,
  });

  add({
    path: ["skills", "verify"],
    summary: "处置后复核隔离记录完整性、同内容残留与软链健康度（只读）",
    options: [
      append(["--extra"], "extra", "额外 Skill 根目录", { default: [] }),
      flag(["--plain"], "plain", "纯文本输出", { exclusive: "mode" }),
      jsonFlag(),
      dbOpt(),
    ],
    handler: verifySkills,
  });

  add({
    path: ["skills", "collisions"],
    summary: "按 Skill 名直查跨 Agent 同名冲突、重复物理副本与内容漂移（只读）",
    keywords: ["重复", "冲突", "同名", "漂移", "collision"],
    options: [
      append(["--extra"], "extra", "额外 Skill 根目录", { default: [] }),
      flag(["--full"], "full", "额外纳入配置的插件目录"),
      flag(["--plain"], "plain", "纯文本输出", { exclusive: "mode" }),
      jsonFlag(),
    ],
    handler: collisionsSkills,
  });
}
