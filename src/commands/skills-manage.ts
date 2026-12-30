/** Skills governance commands: review, isolate, unify. */

import { homedir } from "node:os";
import { basename, join } from "node:path";
import { append, type Ctx, flag, int, str } from "../cli/spec.ts";
import { expandUser } from "../core/config.ts";
import { Database, DatabaseError } from "../core/db.ts";
import { throwIfAborted } from "../core/interrupt.ts";
import type { Args } from "../core/policy.ts";
import { type Result, result, UsageError } from "../core/result.ts";
import { loadRoots } from "../modules/skills/inventory.ts";
import {
  applyPlan,
  createPlan,
  defaultPlansDir,
  defaultQuarantineDir,
  IsolationError,
  listRecords,
  restore,
  validatePlanForApply,
} from "../modules/skills/isolation.ts";
import { pyStr, type ReviewStatus } from "../modules/skills/models.ts";
import { isFile } from "../modules/skills/pyutil.ts";
import { findFinding, latestReviews, ReviewStore } from "../modules/skills/review.ts";
import { defaultCandidateRoots, runUnify } from "../modules/skills/unify.ts";
import { formatUnifyTerminal } from "../ui/unify-terminal.ts";
import {
  type AddSkillsCommand,
  absoluteDbPath,
  dbOpt,
  isolateApplyCommand,
  isolateRestoreCommand,
  jsonFlag,
  operatorName,
  positive,
  withDatabase,
} from "./skills-common.ts";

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
  if (args.isolateCommand === "restore") {
    const dbPath = args.dbPath ? absoluteDbPath(String(args.dbPath)) : "";
    if (!dbPath || !isFile(dbPath)) {
      throw new UsageError("隔离数据库不存在，拒绝恢复");
    }
  }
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
        const dbPath = args.dbPath ? absoluteDbPath(String(args.dbPath)) : "";
        return result(
          data,
          `隔离计划 ${plan.plan_id} · 尚未移动\n目标 ${plan.real_path} · ${plan.expected_hash}\n影响 ${plan.agents.join(", ")} · 别名 ${plan.aliases.length}\n隔离到 ${plan.quarantine_root}/${plan.isolation_id}\n执行 ${isolateApplyCommand({ plan: plan.plan_id, dbPath, yes: true })}\n回滚 ${isolateRestoreCommand({ id: plan.isolation_id, dbPath, yes: true })}`,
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

export function registerSkillsReviewIsolate(add: AddSkillsCommand): void {
  add({
    path: ["skills", "review", "list"],
    summary: "列出复核记录",
    options: [jsonFlag(), dbOpt()],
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
      dbOpt(),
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
      dbOpt(),
    ],
    handler: isolateSkills,
  });
  add({
    path: ["skills", "isolate", "apply"],
    summary: "执行隔离计划",
    keywords: ["隔离", "高风险", "移动", "quarantine"],
    mutates: true,
    requiresYes: true,
    describeMutation: (a) => {
      const rawPlan = String(a.plan ?? "");
      let candidate = expandUser(rawPlan);
      if (!isFile(candidate)) {
        candidate = join(
          defaultPlansDir(),
          `${rawPlan.endsWith(".json") ? rawPlan.slice(0, -5) : rawPlan}.json`,
        );
      }
      if (!isFile(candidate)) {
        throw new UsageError(`隔离计划不存在，拒绝进入确认: ${rawPlan}`);
      }
      const dbPath = a.dbPath ? absoluteDbPath(String(a.dbPath)) : "";
      if (!dbPath || !isFile(dbPath)) {
        throw new UsageError("隔离数据库不存在，拒绝进入确认");
      }
      let db: Database | null = null;
      try {
        // Strictly read-only preflight: never creates dirs, DB files, WAL, or migrations.
        db = Database.openReadonly(dbPath, { busyTimeoutMs: a.busyTimeoutMs ?? 5000 });
        const { plan, real, quarantine, agents, aliases } = validatePlanForApply(db, candidate);
        const assetName = basename(real) || plan.asset_id;
        const linkedAliases = aliases.filter((p) => p !== real);
        const agentScope = agents.join(" · ");
        const details = [
          `真实目录  ${real}`,
          ...(linkedAliases.length > 0 ? [`关联入口  ${linkedAliases.join(" · ")}`] : []),
          ...(agentScope ? [`影响范围  ${agentScope}`] : []),
          `隔离位置  ${quarantine}`,
          "内容校验  ✓ 一致",
        ];
        return {
          summary: `隔离 Skill ${assetName}`,
          risk: "high",
          targets: [real, quarantine],
          details,
          rollback: isolateRestoreCommand({
            id: plan.isolation_id,
            dbPath,
            yes: true,
          }),
        };
      } catch (exc) {
        if (exc instanceof IsolationError) {
          throw new UsageError(
            `隔离或恢复校验失败：${exc.message}（请检查计划、内容哈希、目标路径和记录状态）`,
          );
        }
        if (exc instanceof DatabaseError) {
          throw new UsageError(`隔离数据库预检失败：${exc.message}`);
        }
        throw exc;
      } finally {
        db?.close();
      }
    },
    options: [
      str(["--plan"], "plan", "计划 ID 或 plan JSON 路径", { required: true }),
      flag(["--yes"], "yes", "确认移动；缺省拒绝执行"),
      jsonFlag(),
      dbOpt(),
    ],
    handler: isolateSkills,
  });
  add({
    path: ["skills", "isolate", "restore"],
    summary: "从隔离区恢复",
    mutates: true,
    requiresYes: true,
    describeMutation: (a) => {
      const dbPath = a.dbPath ? absoluteDbPath(String(a.dbPath)) : "";
      if (!dbPath || !isFile(dbPath)) {
        throw new UsageError("隔离数据库不存在，拒绝进入确认");
      }
      return {
        summary: `恢复隔离记录 ${a.isolationId}`,
        risk: "medium",
        rollback: "恢复前强制校验清单 SHA-256，目标已存在时拒绝覆盖",
      };
    },
    options: [
      str(["--id"], "isolationId", undefined, { required: true }),
      str(["--operator"], "operator"),
      flag(["--yes"], "yes", "确认恢复；缺省拒绝执行"),
      jsonFlag(),
      dbOpt(),
    ],
    handler: isolateSkills,
  });
  add({
    path: ["skills", "isolate", "list"],
    summary: "列出隔离记录",
    options: [jsonFlag(), dbOpt()],
    handler: isolateSkills,
  });
}

export function registerSkillsUnify(add: AddSkillsCommand): void {
  add({
    path: ["skills", "unify", "check"],
    summary: "预演重复 Skill 合并为软链（只读不写入）",
    keywords: ["重复", "收敛", "软链", "合并", "整理", "unify"],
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
}
