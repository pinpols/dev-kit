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
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { dirSymlinkType } from "../../core/platform.ts";
import { assertSafeWritePath } from "../../core/policy.ts";
import { stampLocal } from "../../core/time.ts";
import { isDir, isFile, isSymlink } from "./pyutil.ts";
import { writeBackupSummary } from "./unify-report.ts";
import {
  defaultCandidateRoots,
  expandPath,
  isExcludedSkill,
  lexists,
  skillSignature,
  UnifyAbortError,
  UnifyKeepError,
  type UnifyOptions,
  type UnifyRecord,
  type UnifyResult,
  type UnifyStatus,
  unifyHooks,
} from "./unify-signature.ts";

export { formatUnifyText } from "./unify-report.ts";
export {
  defaultCandidateRoots,
  isExcludedSkill,
  skillSignature,
  type UnifyOptions,
  type UnifyRecord,
  type UnifyResult,
  type UnifyStatus,
  type UnifyStepPhase,
  unifyHooks,
  type XattrState,
} from "./unify-signature.ts";

function recordUnexecuted(
  realDir: string,
  entryNames: string[],
  startIdx: number,
  unexecuted: string[],
): void {
  for (let rest = startIdx; rest < entryNames.length; rest++) {
    const restTarget = join(realDir, entryNames[rest]!);
    if (!isExcludedSkill(entryNames[rest]!) && isDir(restTarget) && !isSymlink(restTarget)) {
      unexecuted.push(restTarget);
    }
  }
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
        recordUnexecuted(realDir, entryNames, idx, unexecuted);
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
          recordUnexecuted(realDir, entryNames, idx + 1, unexecuted);
          break;
        }
        const sourceSig = await getMasterSig(source);
        const targetSig = await skillSignature(target, { checkXattr: options.checkXattr, signal });
        if (options.onStep) await options.onStep("after-signature", target);
        if (signal?.aborted) {
          aborted = true;
          unexecuted.push(target);
          recordUnexecuted(realDir, entryNames, idx + 1, unexecuted);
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
          recordUnexecuted(realDir, entryNames, idx + 1, unexecuted);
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
            recordUnexecuted(realDir, entryNames, idx + 1, unexecuted);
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
