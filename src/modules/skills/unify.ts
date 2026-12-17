/**
 * Conservative, reversible Skills consolidation (replaces legacy skills-unify.sh).
 *
 * Read-only by default (check / dry-run): discovers duplicate physical Skill
 * directories across configured Agent roots whose full tree signature
 * (files, permissions, SHA-256) exactly matches the master repository.
 *
 * Apply mode requires explicit authorization (`core/policy.ts`), re-verifies
 * the signature immediately before mutating, moves the original directory into
 * a timestamped backup directory on the same filesystem, and replaces it with
 * a directory symlink to the master Skill.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { expandUser } from "../../core/config.ts";
import { dirSymlinkType, isMac } from "../../core/platform.ts";
import { assertSafeWritePath } from "../../core/policy.ts";
import { csvLine, md } from "../../core/report.ts";
import { run as runCommand } from "../../core/runner.ts";
import { stampLocal } from "../../core/time.ts";
import { loadRoots } from "./inventory.ts";
import { isDir, isFile, isSymlink } from "./pyutil.ts";

export type UnifyStatus =
  "PLAN" | "OK" | "SHARED" | "KEEP" | "SKIP" | "CONFLICT" | "WARN" | "ERROR";

export interface UnifyRecord {
  status: UnifyStatus;
  path: string;
  message: string;
}

export type UnifyStepPhase =
  "before-signature" | "after-signature" | "before-move" | "after-move" | "after-item";

export interface UnifyOptions {
  apply?: boolean;
  master?: string;
  extra?: string[];
  roots?: string[];
  backupBase?: string;
  home?: string;
  checkXattr?: boolean;
  signal?: AbortSignal;
  /** Optional deterministic hook for tests to trigger cancellation at exact phases. */
  onStep?: (phase: UnifyStepPhase, target: string) => void | Promise<void>;
}

export interface UnifyResult {
  schema_version: "1.0";
  mode: "apply" | "dry-run";
  master: string;
  backup_dir: string | null;
  counts: Record<string, number>;
  records: UnifyRecord[];
  aborted?: boolean;
  completed?: string[];
  unexecuted?: string[];
  exitCode: number;
}

const EXCLUDED_NAMES = new Set(["codex-primary-runtime", "claude-ban-clean", "claude-cleanup"]);

const EXTRA_LEGACY_ROOTS = [
  ".kimi/skills",
  ".glm/skills",
  ".deepseek/skills",
  ".omp/skills",
  ".oh-my-pi/skills",
  ".muse/skills",
  ".config/muse/skills",
  ".orca/skills",
  ".paseo/skills",
  ".t3code/skills",
];

class UnifyKeepError extends Error {}
class UnifyAbortError extends Error {}

export function isExcludedSkill(name: string): boolean {
  return (
    name.startsWith(".") ||
    name.startsWith("arkcli-") ||
    name.startsWith("byted-") ||
    EXCLUDED_NAMES.has(name)
  );
}

function lexists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

const IGNORED_XATTRS = new Set(["com.apple.provenance"]);

/** tri-state: an unreadable/timeout result must never be treated as "no attributes". */
export type XattrState = "present" | "absent" | "unknown";

async function probeExtendedAttributes(root: string, signal?: AbortSignal): Promise<XattrState> {
  if (!isMac()) return "absent";
  if (signal?.aborted) throw new UnifyAbortError("操作已中断");
  try {
    const res = await runCommand(["xattr", "-r", root], { timeoutMs: 5000, signal });
    if (signal?.aborted) throw new UnifyAbortError("操作已中断");
    if (res.code !== 0) return "unknown";
    for (const raw of res.stdout.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const sep = line.lastIndexOf(": ");
      const attr = sep >= 0 ? line.slice(sep + 2).trim() : line;
      if (attr && !IGNORED_XATTRS.has(attr)) return "present";
    }
    return "absent";
  } catch (exc) {
    if (exc instanceof UnifyAbortError || signal?.aborted) throw new UnifyAbortError("操作已中断");
    return "unknown";
  }
}

/** Test seam: lets the suite simulate xattr timeout or Windows EPERM symlink denial. */
export const unifyHooks = {
  xattr: probeExtendedAttributes,
  symlink: (target: string, path: string, type?: "dir" | "file" | "junction") =>
    symlinkSync(target, path, type),
  isWindows: () => process.platform === "win32",
};

export async function skillSignature(
  root: string,
  opts: { checkXattr?: boolean; signal?: AbortSignal } = {},
): Promise<string> {
  if (opts.signal?.aborted) throw new UnifyAbortError("操作已中断");
  if (isSymlink(root)) throw new UnifyKeepError("根目录是软链接");
  const rootStat = lstatSync(root);
  if (!rootStat.isDirectory()) throw new UnifyKeepError("非目录");

  if (opts.checkXattr !== false) {
    const xattr = await unifyHooks.xattr(root, opts.signal);
    if (xattr === "present") throw new UnifyKeepError("存在扩展属性，保留原样");
    if (xattr === "unknown") throw new UnifyKeepError("扩展属性检查失败，保留原样");
  }

  const entries: Record<string, unknown> = {};
  const visit = (dir: string) => {
    if (opts.signal?.aborted) throw new UnifyAbortError("操作已中断");
    const names = readdirSync(dir).sort();
    for (const name of names) {
      if (opts.signal?.aborted) throw new UnifyAbortError("操作已中断");
      const full = join(dir, name);
      const rel = relative(root, full);
      const st = lstatSync(full);
      const mode = st.mode & 0o7777;
      if (st.isSymbolicLink()) {
        throw new UnifyKeepError(`存在内部软链接: ${rel}`);
      }
      if (st.isDirectory()) {
        entries[rel] = ["dir", mode];
        visit(full);
      } else if (st.isFile()) {
        if (st.nlink !== 1) throw new UnifyKeepError(`存在硬链接: ${rel}`);
        const hash = createHash("sha256").update(readFileSync(full)).digest("hex");
        entries[rel] = ["file", mode, hash];
      } else {
        throw new UnifyKeepError(`特殊文件: ${rel}`);
      }
    }
  };
  visit(root);
  return JSON.stringify([rootStat.mode & 0o7777, entries]);
}

function expandPath(path: string, home: string): string {
  if (path === "~") return resolve(home);
  if (path.startsWith("~/")) return resolve(join(home, path.slice(2)));
  return resolve(expandUser(path));
}

export function defaultCandidateRoots(home: string, extra: string[]): string[] {
  const fromConfig = loadRoots({ home }).map((r) => r.path);
  const fromLegacy = EXTRA_LEGACY_ROOTS.map((rel) => join(home, rel));
  const fromExtra = extra.map((p) => expandPath(p, home));
  return [...fromConfig, ...fromLegacy, ...fromExtra];
}

function writeBackupSummary(dir: string, res: Omit<UnifyResult, "exitCode">): void {
  const lines = res.records.map(
    (r) => `[${r.status}] ${r.path}${r.message ? ` ${r.message}` : ""}`,
  );
  writeFileSync(join(dir, "unify.log"), `${lines.join("\n")}\n`, "utf8");

  const summary = [
    "# DevKit Skills Unify",
    "",
    `- 模式：${res.mode}`,
    `- 主仓库：${md(res.master)}`,
    `- 备份目录：${md(res.backup_dir ?? "-")}`,
    "",
    "| 状态 | 路径 | 说明 |",
    "|---|---|---|",
    ...res.records.map((r) => `| ${md(r.status)} | ${md(r.path)} | ${md(r.message)} |`),
    "",
  ].join("\n");
  writeFileSync(join(dir, "summary.md"), summary, "utf8");

  const csvRows = [
    csvLine(["status", "path", "message"]),
    ...res.records.map((r) => csvLine([r.status, r.path, r.message])),
  ];
  writeFileSync(join(dir, "results.csv"), `\ufeff${csvRows.join("")}`, "utf8");
}

export async function runUnify(options: UnifyOptions = {}): Promise<UnifyResult> {
  const home = options.home ?? (process.env.HOME || homedir());
  const apply = Boolean(options.apply);
  const master = expandPath(options.master ?? join(home, ".cc-switch", "skills"), home);
  const counts: Record<string, number> = {};
  const records: UnifyRecord[] = [];

  const log = (status: UnifyStatus, path: string, message = "") => {
    counts[status] = (counts[status] ?? 0) + 1;
    records.push({ status, path, message });
  };

  if (!isDir(master) || isSymlink(master)) {
    log("ERROR", master, "主仓库不存在或为软链接");
    return {
      schema_version: "1.0",
      mode: apply ? "apply" : "dry-run",
      master,
      backup_dir: null,
      counts,
      records,
      exitCode: 3,
    };
  }

  const candidates = options.roots
    ? [
        ...options.roots.map((r) => expandPath(r, home)),
        ...(options.extra ?? []).map((p) => expandPath(p, home)),
      ]
    : defaultCandidateRoots(home, options.extra ?? []);

  const signal = options.signal;
  const completed: string[] = [];
  const unexecuted: string[] = [];
  let aborted = false;

  if (signal?.aborted) {
    return {
      schema_version: "1.0",
      mode: apply ? "apply" : "dry-run",
      master,
      backup_dir: null,
      counts,
      records,
      aborted: true,
      completed,
      unexecuted,
      exitCode: 130,
    };
  }

  let backupDir: string | null = null;
  if (apply) {
    assertSafeWritePath(master, { home });
    const base = expandPath(options.backupBase ?? join(home, "skills-reports"), home);
    assertSafeWritePath(base, { home });
    for (const cand of candidates) {
      assertSafeWritePath(cand, { home });
    }
    backupDir = join(base, `unify-${stampLocal()}-${process.pid}`);
    assertSafeWritePath(backupDir, { home });
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  }

  const masterReal = realpathSync(master);
  const seen = new Set<string>();
  const sigCache = new Map<string, string>();
  const getMasterSig = async (source: string): Promise<string> => {
    const cached = sigCache.get(source);
    if (cached) return cached;
    const sig = await skillSignature(source, { checkXattr: options.checkXattr, signal });
    sigCache.set(source, sig);
    return sig;
  };

  for (const raw of candidates) {
    if (signal?.aborted) {
      aborted = true;
      break;
    }
    let realDir: string;
    let entryNames: string[];
    try {
      if (!lexists(raw)) {
        log("SKIP", raw, "目录不存在，已跳过");
        continue;
      }
      if (!isDir(raw)) {
        log("WARN", raw, "路径非目录或不可访问");
        continue;
      }
      realDir = realpathSync(raw);
      if (realDir === masterReal || seen.has(realDir)) {
        log("SKIP", raw, "重复物理目录");
        continue;
      }
      seen.add(realDir);
      entryNames = readdirSync(realDir).sort();
    } catch (exc) {
      log("ERROR", raw, String((exc as Error)?.message ?? exc));
      continue;
    }

    for (let idx = 0; idx < entryNames.length; idx++) {
      const name = entryNames[idx]!;
      const target = join(realDir, name);
      const source = join(masterReal, name);
      if (signal?.aborted) {
        aborted = true;
        for (let rest = idx; rest < entryNames.length; rest++) {
          const restTarget = join(realDir, entryNames[rest]!);
          if (!isExcludedSkill(entryNames[rest]!) && isDir(restTarget) && !isSymlink(restTarget)) {
            unexecuted.push(restTarget);
          }
        }
        break;
      }
      try {
        if (isExcludedSkill(name)) {
          log("SKIP", target, "独立管理或待审计");
          continue;
        }
        if (isSymlink(target)) {
          if (!existsSync(target)) {
            log("WARN", target, "失效软链接");
          } else if (isDir(source) && realpathSync(target) === realpathSync(source)) {
            log("SHARED", target, "已共享");
          } else {
            log("KEEP", target, "其他来源软链接，保持原样");
          }
          continue;
        }
        if (!isDir(target) || !isFile(join(target, "SKILL.md"))) continue;
        if (!isDir(source) || isSymlink(source) || !isFile(join(source, "SKILL.md"))) {
          log("KEEP", target, "主仓库无对应实体 Skill");
          continue;
        }
        if (options.onStep) await options.onStep("before-signature", target);
        if (signal?.aborted) {
          aborted = true;
          unexecuted.push(target);
          for (let rest = idx + 1; rest < entryNames.length; rest++) {
            const restTarget = join(realDir, entryNames[rest]!);
            if (
              !isExcludedSkill(entryNames[rest]!) &&
              isDir(restTarget) &&
              !isSymlink(restTarget)
            ) {
              unexecuted.push(restTarget);
            }
          }
          break;
        }
        const sourceSig = await getMasterSig(source);
        const targetSig = await skillSignature(target, { checkXattr: options.checkXattr, signal });
        if (options.onStep) await options.onStep("after-signature", target);
        if (signal?.aborted) {
          aborted = true;
          unexecuted.push(target);
          for (let rest = idx + 1; rest < entryNames.length; rest++) {
            const restTarget = join(realDir, entryNames[rest]!);
            if (
              !isExcludedSkill(entryNames[rest]!) &&
              isDir(restTarget) &&
              !isSymlink(restTarget)
            ) {
              unexecuted.push(restTarget);
            }
          }
          break;
        }
        if (sourceSig !== targetSig) {
          log("CONFLICT", target, "内容或权限不同，保留");
          continue;
        }
        if (!apply || !backupDir) {
          log("PLAN", target, `可转换为 ${source}`);
          continue;
        }

        // Compute backup destination on same filesystem; never overwrite.
        const relToHome = relative(home, realDir);
        const relBucket =
          relToHome && !relToHome.startsWith("..") && !relToHome.startsWith("/")
            ? relToHome
            : join("external", createHash("sha256").update(realDir).digest("hex").slice(0, 16));
        const backup = join(backupDir, "backup", relBucket, name);
        assertSafeWritePath(target, { home });
        assertSafeWritePath(backup, { home });
        mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
        if (lexists(backup)) throw new Error(`备份目标已存在: ${backup}`);

        // Recheck immediately before mutation.
        const freshSource = await skillSignature(source, {
          checkXattr: options.checkXattr,
          signal,
        });
        const freshTarget = await skillSignature(target, {
          checkXattr: options.checkXattr,
          signal,
        });
        if (freshSource !== freshTarget) {
          log("CONFLICT", target, "内容发生变化");
          continue;
        }

        if (options.onStep) await options.onStep("before-move", target);
        if (signal?.aborted) {
          aborted = true;
          unexecuted.push(target);
          for (let rest = idx + 1; rest < entryNames.length; rest++) {
            const restTarget = join(realDir, entryNames[rest]!);
            if (
              !isExcludedSkill(entryNames[rest]!) &&
              isDir(restTarget) &&
              !isSymlink(restTarget)
            ) {
              unexecuted.push(restTarget);
            }
          }
          break;
        }

        const canonicalSource = realpathSync(source);
        renameSync(target, backup);
        let createdLink = false;
        try {
          if (options.onStep) await options.onStep("after-move", target);
          if (signal?.aborted) {
            if (!lexists(target)) {
              renameSync(backup, target);
            } else {
              log("ERROR", target, `中断回滚时目标被占用，原件保留于 ${backup}`);
            }
            aborted = true;
            unexecuted.push(target);
            for (let rest = idx + 1; rest < entryNames.length; rest++) {
              const restTarget = join(realDir, entryNames[rest]!);
              if (
                !isExcludedSkill(entryNames[rest]!) &&
                isDir(restTarget) &&
                !isSymlink(restTarget)
              ) {
                unexecuted.push(restTarget);
              }
            }
            break;
          }

          unifyHooks.symlink(canonicalSource, target, dirSymlinkType());
          createdLink = true;

          // Verify symlink resolves to canonical source and SKILL.md content matches.
          if (
            !isSymlink(target) ||
            !existsSync(target) ||
            realpathSync(target) !== canonicalSource ||
            !isFile(join(target, "SKILL.md")) ||
            !readFileSync(join(target, "SKILL.md")).equals(
              readFileSync(join(canonicalSource, "SKILL.md")),
            )
          ) {
            throw new Error(`软链验证失败: ${target} -> ${canonicalSource}`);
          }
        } catch (exc) {
          if (createdLink && isSymlink(target)) {
            try {
              unlinkSync(target);
            } catch {}
          }
          if (!lexists(target)) {
            renameSync(backup, target);
          } else {
            log("ERROR", target, `目标被占用，原件保留于 ${backup}`);
          }
          if (unifyHooks.isWindows() && (exc as NodeJS.ErrnoException)?.code === "EPERM") {
            throw new Error(
              "Windows 创建目录软链被拒绝 (EPERM)：请开启「开发者模式」或以管理员身份运行后重试，原件已自动恢复",
            );
          }
          throw exc;
        }
        completed.push(target);
        log("OK", target, `原件备份: ${backup}`);
        if (options.onStep) await options.onStep("after-item", target);
      } catch (exc) {
        if (exc instanceof UnifyAbortError || signal?.aborted) {
          aborted = true;
          unexecuted.push(target);
          break;
        }
        if (exc instanceof UnifyKeepError) {
          log("KEEP", target, exc.message);
        } else {
          log("ERROR", target, String((exc as Error)?.message ?? exc));
        }
      }
    }
    if (aborted) break;
  }

  const payload: Omit<UnifyResult, "exitCode"> = {
    schema_version: "1.0",
    mode: apply ? "apply" : "dry-run",
    master,
    backup_dir: backupDir,
    counts,
    records,
    ...(aborted ? { aborted: true, completed, unexecuted } : {}),
  };
  if (backupDir) writeBackupSummary(backupDir, payload);

  return {
    ...payload,
    exitCode: aborted ? 130 : (counts.ERROR ?? 0) > 0 ? 3 : 0,
  };
}

const STATUS_LABELS: ReadonlyArray<[UnifyStatus, string]> = [
  ["PLAN", "待合并"],
  ["OK", "已合并"],
  ["CONFLICT", "冲突保留"],
  ["SHARED", "已共享"],
  ["KEEP", "原样保留"],
  ["SKIP", "跳过"],
  ["WARN", "警告"],
  ["ERROR", "错误"],
];

export function formatUnifyText(res: UnifyResult, opts: { verbose?: boolean } = {}): string {
  const quiet = new Set<UnifyStatus>(["SKIP", "SHARED", "KEEP"]);
  const modeLabel = res.mode === "apply" ? "执行（已备份）" : "预演（只读）";
  const lines: string[] = [`Skills 重复整理 · ${modeLabel}`, `主仓库: ${res.master}`];

  const shown = res.records.filter(
    (r) => opts.verbose || res.mode === "apply" || !quiet.has(r.status),
  );
  if (shown.length > 0) {
    lines.push("");
    for (const r of shown) {
      lines.push(`[${r.status.padEnd(8)}] ${r.path}${r.message ? `  ${r.message}` : ""}`);
    }
  }

  const parts = STATUS_LABELS.filter(([k]) => (res.counts[k] ?? 0) > 0).map(
    ([k, label]) => `${label} ${res.counts[k]}`,
  );
  lines.push("");
  lines.push(`汇总: ${parts.join(" · ") || "无记录"}`);
  if (res.backup_dir) {
    lines.push(`备份与报告: ${res.backup_dir}`);
  } else if (res.mode === "dry-run") {
    const planCount = res.counts.PLAN ?? 0;
    lines.push(
      planCount > 0
        ? `下一步: 确认无误后执行 devctl skills unify apply --yes（共 ${planCount} 项可合并）`
        : "状态: 无需合并",
    );
  }
  return lines.join("\n");
}
