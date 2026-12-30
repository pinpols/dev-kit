/**
 * Unified declarative authorization & path-safety fence for all mutating commands.
 *
 * Guarantees (AGENTS.md + docs/design.md §17.2):
 *   1. Single gate: every command that modifies user assets passes through `authorize()`.
 *   2. Fail-closed: `mutates` commands must declare `requiresYes: true`, require an
 *      explicit `--yes` on EVERY invocation, and never cache approval across calls.
 *   3. Path-safety fence: `assertSafeWritePath()` resolves symlinks and hard-blocks
 *      OS system directories, `$HOME` root, credential vaults (`~/.ssh`, `~/.aws`,
 *      `~/.gnupg`, `~/.kube`, Keychains), and escapes outside `allowedRoots`.
 *   4. Declarative previews: commands describe their own `MutationDescriptor` on
 *      `CommandSpec` instead of hardcoding command names inside `policy.ts`.
 */
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, normalize, relative, resolve, sep } from "node:path";
import { expandUser } from "./config.ts";
import { redactSecrets } from "./redact.ts";
import { UsageError } from "./result.ts";

export type Args = Record<string, any>;

export type RiskLevel = "low" | "medium" | "high";

export interface MutationDescriptor {
  /** Human-readable action summary shown in confirmation prompts. */
  summary: string;
  /** Risk tier controlling confirmation visual emphasis. */
  risk: RiskLevel;
  /** Target paths to validate through `assertSafeWritePath` before confirmation/execution. */
  targets?: readonly string[];
  /** Optional backup destination shown to the user before confirming. */
  backup?: string;
  /** Optional rollback guidance shown alongside the preview. */
  rollback?: string;
  /** Optional structured detail lines (e.g. real path, aliases, scope, hash verification). */
  details?: readonly string[];
}

export interface PolicySpec {
  mutates?: boolean;
  requiresYes?: boolean;
  describeMutation?: (args: Args) => MutationDescriptor;
}

export function interactive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI);
}

export type Confirm = (
  operation: string,
  descriptor?: MutationDescriptor,
) => boolean | Promise<boolean>;

function sanitizeDisplay(text: string): string {
  const noCtrl = [...text].filter((c) => !/\p{C}/u.test(c)).join("");
  return redactSecrets(noCtrl);
}

/**
 * Resolve a target path canonically even when the final file/folder does not yet exist,
 * including dangling symlinks pointing into forbidden directories.
 */
function canonicalizeTarget(rawPath: string, depth = 0): string {
  if (depth > 20) {
    throw new UsageError(`拒绝写入存在软链循环的路径: ${rawPath}`);
  }
  const expanded = resolve(expandUser(rawPath));
  const tail: string[] = [];
  let cur = expanded;
  while (true) {
    let st: ReturnType<typeof lstatSync> | null = null;
    try {
      st = lstatSync(cur);
    } catch {
      st = null;
    }
    if (st) {
      if (st.isSymbolicLink()) {
        try {
          const base = realpathSync(cur);
          return tail.length ? resolve(base, ...tail) : base;
        } catch {
          // Dangling symlink: resolve its link target recursively so symlinks into
          // forbidden directories (e.g. ~/.ssh/not-yet-created) are still caught.
          const linkTarget = readlinkSync(cur);
          const next = resolve(dirname(cur), linkTarget, ...tail);
          return canonicalizeTarget(next, depth + 1);
        }
      }
      let base = cur;
      try {
        base = realpathSync(cur);
      } catch {
        base = cur;
      }
      return tail.length ? resolve(base, ...tail) : base;
    }
    const parent = dirname(cur);
    if (parent === cur) {
      return tail.length ? resolve(cur, ...tail) : cur;
    }
    tail.unshift(cur.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
    cur = parent;
  }
}

function isSameOrInside(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

const POSIX_FORBIDDEN_ROOTS = [
  "/System",
  "/usr",
  "/bin",
  "/sbin",
  "/etc",
  "/private/etc",
  "/private/var/db",
  "/Library",
  "/Applications",
];

const HOME_FORBIDDEN_RELATIVES = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".netrc",
  ".docker/config.json",
  "Library/Keychains",
];

/**
 * Hard-block writes/deletes targeting OS roots, `$HOME` itself, credential vaults,
 * symlink escapes into forbidden zones, or paths escaping `allowedRoots`.
 */
export function assertSafeWritePath(
  rawPath: string,
  opts: { home?: string; allowedRoots?: readonly string[] } = {},
): string {
  if (!rawPath?.trim()) {
    throw new UsageError("拒绝写入空路径");
  }
  const canonical = canonicalizeTarget(rawPath);
  const norm = normalize(canonical);

  // Reject filesystem root (`/`, `C:\`, etc.)
  if (dirname(norm) === norm) {
    throw new UsageError(`拒绝写入受保护根目录: ${rawPath}`);
  }

  const homeRaw = opts.home ?? (process.env.HOME || homedir());
  const home = existsSync(homeRaw) ? realpathSync(homeRaw) : resolve(homeRaw);

  // Reject deleting/replacing `$HOME` itself
  if (norm === home) {
    throw new UsageError(`拒绝直接修改用户主目录: ${rawPath}`);
  }

  if (process.platform !== "win32") {
    for (const sysRoot of POSIX_FORBIDDEN_ROOTS) {
      if (isSameOrInside(norm, sysRoot)) {
        throw new UsageError(`拒绝写入系统受保护路径: ${rawPath}`);
      }
    }
  }

  for (const rel of HOME_FORBIDDEN_RELATIVES) {
    const vault = resolve(home, rel);
    if (isSameOrInside(norm, vault)) {
      throw new UsageError(`拒绝写入敏感凭据目录: ${rawPath}`);
    }
  }

  if (opts.allowedRoots && opts.allowedRoots.length > 0) {
    const insideAllowed = opts.allowedRoots.some((r) =>
      isSameOrInside(norm, canonicalizeTarget(r)),
    );
    if (!insideAllowed) {
      throw new UsageError(`目标路径超出允许写入范围: ${rawPath}`);
    }
  }

  return norm;
}

/** The only gate for operations that change user assets (design §17.2). */
export async function authorize(
  args: Args,
  confirm?: Confirm,
  spec?: PolicySpec,
): Promise<MutationDescriptor | undefined> {
  if (spec?.mutates && !spec.requiresYes) {
    throw new UsageError("变更命令缺少显式授权声明，操作已取消");
  }
  const requiresYes = Boolean(spec?.requiresYes ?? args.requiresYes);
  if (requiresYes && !args.yes) {
    throw new UsageError("需要本次显式 --yes，操作已取消");
  }

  let descriptor: MutationDescriptor | undefined;
  if (requiresYes) {
    if (spec?.describeMutation) {
      descriptor = spec.describeMutation(args);
    } else if (args.command === "storage") {
      if (!args.explicitTarget) throw new UsageError("恢复需要显式 --db-path 指向新文件");
      descriptor = {
        summary: `恢复快照 ${args.source} → ${args.dbPath}`,
        risk: "high",
        targets: args.dbPath ? [String(args.dbPath)] : [],
        rollback: "仅写入新文件，不覆盖原库",
      };
    } else {
      descriptor = {
        summary: "执行资产变更操作",
        risk: "high",
      };
    }

    // Validate every declared write target & backup destination BEFORE confirmation or execution.
    for (const target of descriptor.targets ?? []) {
      assertSafeWritePath(target);
    }
    if (descriptor.backup) {
      assertSafeWritePath(descriptor.backup);
    }

    const safeDescriptor: MutationDescriptor = {
      summary: sanitizeDisplay(descriptor.summary),
      risk: descriptor.risk,
      targets: descriptor.targets?.map(sanitizeDisplay),
      backup: descriptor.backup ? sanitizeDisplay(descriptor.backup) : undefined,
      rollback: descriptor.rollback ? sanitizeDisplay(descriptor.rollback) : undefined,
      details: descriptor.details?.map(sanitizeDisplay),
    };

    if (confirm) {
      if (!(await confirm(safeDescriptor.summary, safeDescriptor))) {
        throw new UsageError("操作已取消");
      }
    }
    descriptor = safeDescriptor;
  }

  if (args.open && (args.json || !interactive())) {
    throw new UsageError("--open 仅可用于交互终端的文本输出");
  }
  return descriptor;
}
