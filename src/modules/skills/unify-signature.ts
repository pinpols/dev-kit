/**
 * Skill tree signature, xattr probe, exclusion rules, and candidate root helpers for `skills unify`.
 */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { expandUser } from "../../core/config.ts";
import { isMac } from "../../core/platform.ts";
import { run as runCommand } from "../../core/runner.ts";
import { loadRoots } from "./inventory.ts";
import { isSymlink } from "./pyutil.ts";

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
const EXTRA_LEGACY_ROOTS: readonly string[] = [];

export class UnifyKeepError extends Error {}
export class UnifyAbortError extends Error {}

export function isExcludedSkill(name: string): boolean {
  return (
    name.startsWith(".") ||
    name.startsWith("arkcli-") ||
    name.startsWith("byted-") ||
    EXCLUDED_NAMES.has(name)
  );
}

export function lexists(path: string): boolean {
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

export function expandPath(path: string, home: string): string {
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
