import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { Registry } from "../cli/registry.ts";
import { type CommandSpec, flag, modeOptions, reportOptions, str } from "../cli/spec.ts";
import { expandUser } from "../core/config.ts";
import { openRawReadonly } from "../core/db.ts";
import { throwIfAborted } from "../core/interrupt.ts";
import type { Args } from "../core/policy.ts";
import { primaryReportFile, resolveReportFormats, writeReport } from "../core/report.ts";
import { type Result, result, UsageError } from "../core/result.ts";
import { which } from "../core/runner.ts";
import type { Check } from "../core/status.ts";
import * as storage from "../core/storage.ts";
import { describe, latest } from "../core/summary.ts";
import { inspectAgentDoctor, inspectMcp, inspectRules } from "../modules/agent/inspect.ts";
import { permissions as securityPermissions } from "../modules/security/inspect.ts";
import { evaluatePolicy, parsePolicyFile } from "../modules/security/policy-eval.ts";
import { inspectPurgeSafety } from "../modules/uninstall/inspect.ts";
import { showChecks } from "../ui/console.ts";

export function present(args: Args, rows: Check[], doctor = false): Result {
  const code = doctor
    ? 0
    : rows.some((c) => c.status === "ERROR")
      ? 3
      : rows.some((c) => c.status === "WARN")
        ? 1
        : 0;
  const formats = resolveReportFormats({
    report: Boolean(args.report),
    reportFormats: args.reportFormats,
  });
  const path = formats.length
    ? writeReport(rows, expandUser(args.outputDir), { module: args.command, formats })
    : null;
  const primary = path ? primaryReportFile(path, formats) : null;
  const display = () => {
    const text = showChecks(rows, args.plain);
    return primary ? `${text}\n  📄 ${primary}` : text;
  };
  const reports = primary
    ? [
        {
          path: primary,
          format: primary.endsWith(".html")
            ? "HTML"
            : primary.endsWith(".csv")
              ? "CSV"
              : primary.endsWith(".md")
                ? "MD"
                : "FILE",
        },
      ]
    : undefined;
  return result(
    {
      schema_version: "1.0",
      checks: rows.map((r) => ({ name: r.name, status: r.status, detail: r.detail })),
      report: path,
    },
    display,
    code,
    reports,
  );
}

const TOOLS = ["bun", "uv", "git", "java", "mvn", "node", "psql", "skill-scanner", "skillspector"];
const TOOL_HINTS: Readonly<Record<string, string>> = {
  bun: "curl -fsSL https://bun.sh/install | bash",
  uv: "brew install uv",
  git: "xcode-select --install",
  java: "mise use -g java@21 或 brew install openjdk",
  mvn: "brew install maven",
  node: "mise use -g node@lts 或 brew install node",
  psql: "brew install libpq",
  "skill-scanner": "uv tool install cisco-ai-skill-scanner",
  skillspector: "uv tool install skillspector",
};

async function diagnose(args: Args): Promise<Result> {
  const rows: Check[] = TOOLS.map((name) => {
    const ok = which(name) !== null;
    if (ok) return { name, status: "OK", detail: "available" };
    return { name, status: "WARN", detail: "not found", hint: TOOL_HINTS[name] };
  });

  if (args.bundle) {
    const permChecks = await securityPermissions();
    const agentDocs = await inspectAgentDoctor();
    const mcpChecks = inspectMcp();
    const ruleChecks = inspectRules();
    const prefix = (ns: string, list: Check[]): Check[] =>
      list.map((c) => ({ ...c, name: `${ns}/${c.name}` }));
    rows.push(
      ...prefix("security", permChecks),
      ...prefix("agent", agentDocs),
      ...prefix("mcp", mcpChecks),
      ...prefix("rules", ruleChecks),
    );
  }

  if (args.policy) {
    let policyCfg: ReturnType<typeof parsePolicyFile>;
    try {
      policyCfg = parsePolicyFile(expandUser(String(args.policy)));
    } catch (e) {
      throw new UsageError(String((e as Error)?.message ?? e));
    }
    const policyRows = await evaluatePolicy(policyCfg);
    return present(args, args.bundle ? [...rows, ...policyRows] : policyRows, false);
  }

  return present(args, rows, !args.bundle);
}

function store(args: Args, ctx: { signal: AbortSignal }): Result {
  const path = expandUser(args.dbPath);
  if (args.action === "check") {
    const state = storage.check(path);
    return result({ status: state }, state, state === "ok" ? 0 : 3);
  }
  if (args.action === "restore") {
    // Snapshot restore writes a brand-new file; refuse before the copy starts.
    throwIfAborted(ctx.signal);
    const restored = storage.restore(expandUser(args.source), path, { confirmed: args.yes });
    return result({ restored }, restored);
  }
  let isFile = false;
  try {
    isFile = statSync(path).isFile();
  } catch {}
  if (!isFile) return result({ status: "not initialized" }, "not initialized", 3);
  const conn = openRawReadonly(resolve(path));
  try {
    conn.run(`PRAGMA busy_timeout = ${Math.trunc(args.busyTimeoutMs)}`);
    const version = (conn.query("SELECT max(version) AS v FROM schema_migrations").get() as any).v;
    if (args.action === "backup") {
      const target = storage.snapshot(conn, storage.backupPath(path));
      return result({ backup: target }, target);
    }
    if (args.action === "prune") {
      const count = (
        conn
          .query(
            "SELECT count(*) AS c FROM scan_cache WHERE julianday(expires_at)<=julianday('now')",
          )
          .get() as any
      ).c;
      return result({ expired: count, dry_run: true }, `过期缓存 ${count} 条，未删除`);
    }
    const folder = join(dirname(path), "backups");
    const base = basename(path);
    let names: string[] = [];
    try {
      names = readdirSync(folder).filter((f) => f.endsWith(".db") && f.startsWith(`${base}-`));
    } catch {}
    const data = {
      schema: version,
      bytes: statSync(path).size,
      last_backup: names.length ? names.sort().at(-1)! : null,
      status: storage.check(path),
    };
    return result(
      data,
      Object.entries(data)
        .map(([k, v]) => `${k}: ${v}`)
        .join("\n"),
      data.status === "ok" ? 0 : 3,
    );
  } finally {
    conn.close();
  }
}

function history(args: Args): Result {
  const data = latest(expandUser(args.dbPath));
  return result(data, describe(data), data.state === "busy" || data.state === "incomplete" ? 3 : 0);
}

export function registerSystem(reg: Registry, modules: () => string[]): void {
  const groups = { storage: "本地 SQLite 存储、快照与恢复" };
  const add = (s: CommandSpec) => reg.add(s, "system", groups);
  add({
    path: ["doctor"],
    summary: "轻量只读环境探测（支持 --policy 合规基线与 --bundle 脱敏诊断汇总）",
    options: [
      str(["--policy"], "policy", "声明式安全基线 TOML 文件路径（违规返回退出码 3）"),
      flag(["--bundle"], "bundle", "聚合权限、Agent、MCP 与规则体检为单份脱敏诊断汇总"),
      ...modeOptions(),
      ...reportOptions(),
    ],
    handler: diagnose,
  });
  add({
    path: ["status"],
    summary: "只读查看上一次 Skills 任务摘要",
    options: [str(["--db-path"], "dbPath"), flag(["--json"], "json")],
    handler: history,
  });
  const actions: Record<string, string> = {
    check: "SQLite 完整性快检",
    status: "库版本与最近备份",
    backup: "创建一致性快照",
    restore: "恢复快照到新文件",
    prune: "预览过期缓存数量",
  };
  for (const [name, summary] of Object.entries(actions)) {
    add({
      path: ["storage", name],
      summary,
      mutates: name === "restore",
      requiresYes: name === "restore",
      ...(name === "restore"
        ? {
            describeMutation: (a) => {
              if (!a.explicitTarget) throw new UsageError("恢复需要显式 --db-path 指向新文件");
              return {
                summary: `恢复快照 ${a.source} → ${a.dbPath}`,
                risk: "high" as const,
                targets: a.dbPath ? [String(a.dbPath)] : [],
                rollback: "仅写入指定新文件，不覆盖原数据库",
              };
            },
          }
        : {}),
      options: [
        str(["--db-path"], "dbPath", "数据库路径，恢复时指定不存在的新文件"),
        flag(["--json"], "json"),
        ...(name === "restore"
          ? [str(["--from"], "source", undefined, { required: true }), flag(["--yes"], "yes")]
          : []),
        ...(name === "prune" ? [flag(["--dry-run"], "dryRun", undefined, { required: true })] : []),
      ],
      handler: store,
    });
  }
  add({
    path: ["storage", "purge-check"],
    summary: "只读核验卸载清理前是否存在未恢复隔离资产",
    options: [
      str(["--data-dir"], "dataDir", "待检查的数据目录（默认 ~/.local/share/devkit）"),
      flag(["--json"], "json"),
    ],
    handler: (a) => {
      const home = process.env.HOME || homedir();
      const targetDir = a.dataDir ? String(a.dataDir) : join(home, ".local", "share", "devkit");
      const report = inspectPurgeSafety(targetDir);
      if (!report.safe) {
        return result(
          report,
          [
            `拒绝清理用户数据：检测到未恢复或无法确认的隔离状态（${report.data_dir}）`,
            ...report.reasons.map((r) => `  - ${r}`),
            "请先执行 devctl skills isolate restore 恢复资产，或手动核对后再清理。",
          ].join("\n"),
          3,
        );
      }
      return result(report, `清理安全核验通过（无未恢复隔离资产）: ${report.data_dir}`, 0);
    },
  });
  add({
    path: ["modules"],
    summary: "显示模块及实施状态",
    options: [flag(["--json"], "json")],
    handler: (_a, ctx) => {
      const details = ctx.registry.moduleSummary(modules());
      return result(
        details,
        Object.entries(details)
          .map(([k, v]) => `${k}: ${v}`)
          .join("\n"),
      );
    },
  });
}
