/** Skills commands (port of devkit/commands/skills.py): scan / review / isolate / reports. */
import { readdirSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Registry } from "../cli/registry.ts";
import {
  append,
  type CommandSpec,
  type Ctx,
  flag,
  int,
  type OptionSpec,
  reportOptions,
  str,
} from "../cli/spec.ts";
import { expandUser } from "../core/config.ts";
import { Database } from "../core/db.ts";
import { throwIfAborted } from "../core/interrupt.ts";
import { openCommand } from "../core/platform.ts";
import type { Args } from "../core/policy.ts";
import { resolveReportFormats } from "../core/report.ts";
import { type Result, result, UsageError } from "../core/result.ts";
import { run as runCommand } from "../core/runner.ts";
import { runAudit, scanOptions } from "../modules/skills/audit.ts";
import { diffSkillRuns, formatSkillsDiffText } from "../modules/skills/diff.ts";
import { loadRoots } from "../modules/skills/inventory.ts";
import {
  applyPlan,
  createPlan,
  defaultPlansDir,
  defaultQuarantineDir,
  IsolationError,
  listRecords,
  restore,
} from "../modules/skills/isolation.ts";
import { pyStr, type ReviewStatus } from "../modules/skills/models.ts";
import {
  exists,
  isDir,
  isFile,
  isSymlink,
  pyNormPath,
  sortedUnique,
} from "../modules/skills/pyutil.ts";
import { findFinding, latestReviews, ReviewStore } from "../modules/skills/review.ts";
import { defaultCandidateRoots, runUnify } from "../modules/skills/unify.ts";
import { verifySkillsRemediation } from "../modules/skills/verify.ts";
import { showSummary, TerminalProgress } from "../ui/skills-terminal.ts";
import { tildePath } from "../ui/theme.ts";
import { formatUnifyTerminal } from "../ui/unify-terminal.ts";
import { present } from "./system.ts";

const positive = { positive: true };

/** getpass.getuser(): environment first, then the password database. */
function operatorName(value: string | undefined | null): string {
  if (value) return value;
  for (const name of ["LOGNAME", "USER", "LNAME", "USERNAME"]) {
    const found = process.env[name];
    if (found) return found;
  }
  try {
    return userInfo().username;
  } catch {
    return "unknown";
  }
}

/** `_database(args)`: read-only for list commands, otherwise the migrating writer. */
async function withDatabase<T>(
  args: Args,
  fn: (db: Database | null) => T | Promise<T>,
): Promise<T> {
  if (args.reviewCommand === "list" || args.isolateCommand === "list") {
    const path = expandUser(args.dbPath);
    if (!exists(path)) return fn(null);
    const db = Database.openReadonly(path, { busyTimeoutMs: args.busyTimeoutMs });
    try {
      return await fn(db);
    } finally {
      db.close();
    }
  }
  const db = new Database(args.dbPath, { busyTimeoutMs: args.busyTimeoutMs }).open();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/** Open a local file or directory with the OS default application via core/runner.ts. */
export async function openWithSystem(path: string): Promise<boolean> {
  try {
    const res = await runCommand(openCommand(path), { timeoutMs: 10_000 });
    return res.code === 0;
  } catch {
    return false;
  }
}

/** Open an HTML report in the system default browser; failures are ignored. */
async function openReport(path: string): Promise<void> {
  try {
    await runCommand(openCommand(pathToFileURL(path).href), { timeoutMs: 10_000 });
  } catch {
    /* webbrowser.open never raises for a missing browser */
  }
}

async function scanSkills(args: Args, ctx: { signal: AbortSignal; progress: (t: string) => void }) {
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
  const progress = new TerminalProgress(ctx.progress, { plain: args.plain, quiet: args.json });
  let run: Awaited<ReturnType<typeof runAudit>>;
  try {
    run = await runAudit(options, { progress: progress.call, signal: ctx.signal });
  } finally {
    progress.call("finish", {});
  }
  if (args.open && run.report_path) await openReport(run.report_path);
  return result(
    run.toDict(),
    () => showSummary(run, { plain: args.plain, verbose: args.verbose }),
    run.exitCode,
  );
}

function reviewSkills(args: Args, ctx: Ctx): Promise<Result> {
  return withDatabase(args, (db) => {
    if (args.reviewCommand === "list") {
      const rows = latestReviews(db);
      for (const row of rows) delete row.note;
      const text = rows
        .map(
          (r) =>
            `${String(r.status).padEnd(16)} ${String(r.finding_fingerprint).slice(0, 16)} ${r.engine}/${r.rule_id} ${r.finding_title || ""}`,
        )
        .join("\n");
      return result(rows, text || "没有复核记录。");
    }
    // `review set` writes a durable record without --yes (local, reversible).
    // Refuse before the write when the session was already interrupted.
    throwIfAborted(ctx.signal);
    const record = findFinding(db, args.fingerprint);
    if (record === null) throw new UsageError("未找到该 finding fingerprint 的扫描记录");
    const store = new ReviewStore(db);
    const saved = store.setReview({
      finding_fingerprint: args.fingerprint,
      status: args.status as ReviewStatus,
      note: args.note,
      reviewer: operatorName(args.reviewer),
      asset_id: record.asset_id,
      content_hash: record.content_hash || "",
      engine: record.engine,
      rule_id: record.rule_id,
      engine_version: record.engine_version,
      rules_fingerprint: record.rules_fingerprint,
      expires_days: args.expiresDays ?? null,
    });
    const { note: _note, ...data } = { ...saved };
    return result(
      data,
      `已记录复核 ${saved.review_id}：${saved.status} ${saved.engine}/${saved.rule_id}`,
    );
  });
}

async function isolateSkills(args: Args, ctx: Ctx): Promise<Result> {
  throwIfAborted(ctx.signal);
  try {
    return await withDatabase(args, (db): Result => {
      if (args.isolateCommand === "list") {
        const rows = listRecords(db);
        for (const row of rows) delete row.reason;
        const text = rows
          .map(
            (r) =>
              `${String(r.status).padEnd(10)} ${r.isolation_id}  ${r.real_path} -> ${r.quarantine_path || "(未执行)"}`,
          )
          .join("\n");
        return result(rows, text || "没有隔离记录。");
      }
      if (args.isolateCommand === "plan") {
        const plan = createPlan(db, {
          asset_id: args.assetId,
          reason: args.reason,
          operator: operatorName(args.operator),
          roots: loadRoots({ extra: args.extra }).map((r) => r.path),
          quarantine_root: args.quarantineDir
            ? expandUser(args.quarantineDir)
            : defaultQuarantineDir(),
        });
        const { reason: _reason, ...data } = plan.toDict();
        return result(
          data,
          `隔离计划 ${plan.plan_id} · 尚未移动\n目标 ${plan.real_path} · ${plan.expected_hash}\n影响 ${plan.agents.join(", ")} · 别名 ${plan.aliases.length}\n隔离到 ${plan.quarantine_root}/${plan.isolation_id}\n执行 devctl skills isolate apply --plan ${plan.plan_id} --yes\n回滚 devctl skills isolate restore --id ${plan.isolation_id} --yes`,
        );
      }
      let outcome: unknown;
      // The database open is synchronous, but an interrupt may have landed
      // while `withDatabase` was resolving; re-check before the mutation.
      throwIfAborted(ctx.signal);
      if (args.isolateCommand === "apply") {
        let candidate = expandUser(args.plan);
        if (!isFile(candidate)) {
          const name = String(args.plan);
          candidate = join(
            defaultPlansDir(),
            `${name.endsWith(".json") ? name.slice(0, -5) : name}.json`,
          );
        }
        outcome = applyPlan(db, candidate, { signal: ctx.signal });
      } else {
        outcome = restore(db, args.isolationId, {
          operator: operatorName(args.operator),
          signal: ctx.signal,
        });
      }
      return result(outcome, pyStr(outcome));
    });
  } catch (exc) {
    if (exc instanceof IsolationError) {
      throw new UsageError("隔离或恢复校验失败，请检查计划、内容哈希、目标路径和记录状态");
    }
    throw exc;
  }
}

const FORMAT_FILE: Readonly<Record<string, string>> = {
  html: "index.html",
  md: "summary.md",
  csv: "results.csv",
};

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

async function unifySkills(args: Args, ctx: Ctx): Promise<Result> {
  const res = await runUnify({
    apply: args.unifyCommand === "apply",
    master: args.master,
    extra: [...(args.extra ?? [])],
    backupBase: args.backupDir,
    signal: ctx.signal,
  });
  const { exitCode, ...data } = res;
  return result(
    data,
    formatUnifyTerminal(res, { verbose: Boolean(args.verbose), plain: Boolean(args.plain) }),
    exitCode,
  );
}

const db = (): OptionSpec => str(["--db-path"], "dbPath");
const jsonFlag = (help?: string): OptionSpec => flag(["--json"], "json", help);

export function registerSkills(reg: Registry): void {
  const groups = {
    skills: "Skills 安全审计（双引擎、只读、可复核）",
    "skills review": "人工复核与精确误报管理",
    "skills isolate": "可恢复隔离（计划/执行/恢复，禁止删除）",
    "skills unify": "重复 Skill 保守软链整理（默认只读预演，变更先备份）",
  };
  const add = (spec: CommandSpec) => reg.add(spec, "skills", groups);

  add({
    path: ["skills", "scan"],
    summary: "发现并扫描 Skills，生成 MD/HTML/CSV 报告",
    options: [
      flag(["--plain"], "plain", "纯文本终端输出", { exclusive: "mode" }),
      flag(["--json"], "json", "输出运行 JSON", { exclusive: "mode" }),
      flag(["--inventory-only"], "inventoryOnly", "只盘点，不调用扫描器"),
      flag(["--verbose", "-v"], "verbose", "显示规则、文件行号、复核 fingerprint 与证据路径"),
      append(["--engine"], "engines", "cisco 行为分析 · nvidia 静态规则（可重复）", {
        choices: ["cisco", "nvidia"],
      }),
      int(["--jobs"], "jobs", "并发任务数 1–32", positive),
      int(["--timeout"], "timeout", "单个引擎超时秒数", positive),
      int(["--cache-ttl-days"], "cacheTtlDays", "缓存有效天数", positive),
      flag(["--no-cache"], "noCache", "不读也不写扫描缓存"),
      flag(["--refresh"], "refresh", "忽略已有缓存并重扫"),
      flag(["--no-db"], "noDb", "不使用 SQLite（无缓存/复核）"),
      db(),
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

  add({
    path: ["skills", "review", "list"],
    summary: "列出复核记录",
    options: [jsonFlag(), db()],
    handler: reviewSkills,
  });
  add({
    path: ["skills", "review", "set"],
    summary: "按 finding fingerprint 写入复核",
    options: [
      str(["--fingerprint"], "fingerprint", undefined, { required: true }),
      str(["--status"], "status", undefined, {
        required: true,
        choices: ["ACKNOWLEDGED", "CONFIRMED_RISK", "FALSE_POSITIVE", "ACCEPTED_RISK", "MITIGATED"],
      }),
      str(["--note"], "note", undefined, { required: true }),
      str(["--reviewer"], "reviewer"),
      int(["--expires-days"], "expiresDays", undefined, positive),
      jsonFlag(),
      db(),
    ],
    handler: reviewSkills,
  });

  add({
    path: ["skills", "isolate", "plan"],
    summary: "生成隔离计划（默认不执行）",
    options: [
      str(["--asset-id"], "assetId", undefined, { required: true }),
      str(["--reason"], "reason", undefined, { required: true }),
      str(["--operator"], "operator"),
      str(["--quarantine-dir"], "quarantineDir"),
      append(["--extra"], "extra", undefined, { default: [] }),
      jsonFlag(),
      db(),
    ],
    handler: isolateSkills,
  });
  add({
    path: ["skills", "isolate", "apply"],
    summary: "执行隔离计划",
    mutates: true,
    requiresYes: true,
    describeMutation: (a) => ({
      summary: `执行隔离计划 ${a.plan}`,
      risk: "high",
      targets: typeof a.plan === "string" && a.plan.includes("/") ? [a.plan] : [],
      rollback: "可通过 skills isolate restore 恢复原路径",
    }),
    options: [
      str(["--plan"], "plan", "计划 ID 或 plan JSON 路径", { required: true }),
      flag(["--yes"], "yes", "确认移动；缺省拒绝执行"),
      jsonFlag(),
      db(),
    ],
    handler: isolateSkills,
  });
  add({
    path: ["skills", "isolate", "restore"],
    summary: "从隔离区恢复",
    mutates: true,
    requiresYes: true,
    describeMutation: (a) => ({
      summary: `恢复隔离记录 ${a.isolationId}`,
      risk: "medium",
      rollback: "恢复前强制校验清单 SHA-256，目标已存在时拒绝覆盖",
    }),
    options: [
      str(["--id"], "isolationId", undefined, { required: true }),
      str(["--operator"], "operator"),
      flag(["--yes"], "yes", "确认恢复；缺省拒绝执行"),
      jsonFlag(),
      db(),
    ],
    handler: isolateSkills,
  });
  add({
    path: ["skills", "isolate", "list"],
    summary: "列出隔离记录",
    options: [jsonFlag(), db()],
    handler: isolateSkills,
  });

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

  add({
    path: ["skills", "unify", "check"],
    summary: "预演重复 Skill 合并为软链（只读不写入）",
    options: [
      str(["--master"], "master", "主仓库目录（默认 ~/.cc-switch/skills）"),
      append(["--extra"], "extra", "额外 Skill 根目录", { default: [] }),
      flag(["--verbose", "-v"], "verbose", "显示 SKIP/SHARED/KEEP 完整日志"),
      flag(["--plain"], "plain", "纯文本输出", { exclusive: "mode" }),
      flag(["--json"], "json", "输出 JSON", { exclusive: "mode" }),
    ],
    handler: unifySkills,
  });
  add({
    path: ["skills", "unify", "apply"],
    summary: "将与主仓库完全一致的重复 Skill 备份后转为软链",
    mutates: true,
    requiresYes: true,
    describeMutation: (a) => {
      const master = String(a.master ?? "~/.cc-switch/skills");
      const backupDir = String(a.backupDir ?? "~/skills-reports");
      const extra = Array.isArray(a.extra) ? a.extra.map(String) : [];
      const home = process.env.HOME || homedir();
      const candidates = defaultCandidateRoots(home, extra);
      return {
        summary: `整理重复 Skills 为软链（主仓库 ${master}）`,
        risk: "high",
        targets: [...new Set([master, ...candidates])],
        backup: backupDir,
        rollback: "被替换的重复目录已完整备份，可随时还原",
      };
    },
    options: [
      str(["--master"], "master", "主仓库目录（默认 ~/.cc-switch/skills）"),
      append(["--extra"], "extra", "额外 Skill 根目录", { default: [] }),
      str(["--backup-dir"], "backupDir", "备份与报告根目录（默认 ~/skills-reports）"),
      flag(["--yes"], "yes", "确认整理；缺省拒绝执行"),
      flag(["--plain"], "plain", "纯文本输出", { exclusive: "mode" }),
      flag(["--json"], "json", "输出 JSON", { exclusive: "mode" }),
    ],
    handler: unifySkills,
  });

  add({
    path: ["skills", "diff"],
    summary: "对比两次历史扫描的新增/消除风险与资产变化（只读）",
    options: [
      str(["--from"], "fromRun", "起始 run_id（默认倒数第二次扫描）"),
      str(["--to"], "toRun", "目标 run_id（默认最近一次扫描）"),
      jsonFlag(),
      db(),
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
      db(),
    ],
    handler: verifySkills,
  });
}
