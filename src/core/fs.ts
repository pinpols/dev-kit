/**
 * Safe filesystem and path-boundary primitives shared across modules.
 *
 * All path mutations in DevKit must enforce root boundaries, refuse unexpected
 * symlinks, and use atomic writes so interrupted runs never leave half-written
 * manifests or reports.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export class PathBoundaryError extends Error {}

export function lexists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

export function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

export function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * Resolve both `target` and `root` via realpath (when present) and verify
 * `target` does not escape `root` via `..` or symlinks.
 */
/**
 * True when a `relative()` result points outside its root. Takes the separator
 * as a parameter so Windows behaviour (`..\escape`) stays testable on POSIX.
 */
export function escapesRoot(rel: string, separator: string = sep): boolean {
  return rel === ".." || rel.startsWith(`..${separator}`) || isAbsolute(rel);
}

export function assertWithinRoot(target: string, root: string): string {
  const realRoot = lexists(root) ? realpathSync(root) : resolve(root);
  const realTarget = lexists(target) ? realpathSync(target) : resolve(target);
  const rel = relative(realRoot, realTarget);
  // `relative()` uses the platform separator, so `..` must be matched with `sep`
  // (on Windows `..\escape` never starts with the POSIX prefix).
  if (escapesRoot(rel)) {
    throw new PathBoundaryError(`路径越界: ${target} 不在 ${root} 范围内`);
  }
  return realTarget;
}

/**
 * Write a file atomically via a sibling temp file + rename.
 * Ensures restrictive permissions (default 0o600) and cleans up on failure.
 */
export function atomicWriteFile(
  path: string,
  content: string | Uint8Array,
  opts: { mode?: number; dirMode?: number } = {},
): void {
  const mode = opts.mode ?? 0o600;
  const dirMode = opts.dirMode ?? 0o700;
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: dirMode });

  const tmp = join(
    dir,
    `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
  );
  let fd: number | null = null;
  try {
    fd = openSync(tmp, "wx", mode);
    closeSync(fd);
    fd = null;
    writeFileSync(tmp, content);
    try {
      chmodSync(tmp, mode);
    } catch {}
    renameSync(tmp, path);
  } catch (exc) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {}
    }
    try {
      unlinkSync(tmp);
    } catch {}
    throw exc;
  }
}

export interface ExpiredFile {
  path: string;
  sizeBytes: number;
  mtimeMs: number;
}

/**
 * Read-only scan for regular files older than `ttlMs` (OpenCode `file-retention.ts`
 * pattern). Never follows symlinks and never deletes files — callers must plan
 * and obtain explicit authorization before any removal.
 */
export function findExpiredFiles(
  rootDir: string,
  ttlMs: number,
  opts: { now?: number; recursive?: boolean } = {},
): { files: ExpiredFile[]; totalBytes: number } {
  const files: ExpiredFile[] = [];
  let totalBytes = 0;
  if (!isDir(rootDir) || isSymlink(rootDir)) return { files, totalBytes };
  const cutoff = (opts.now ?? Date.now()) - ttlMs;

  const visit = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (opts.recursive) visit(full);
      } else if (st.isFile() && st.mtimeMs < cutoff) {
        files.push({ path: full, sizeBytes: st.size, mtimeMs: st.mtimeMs });
        totalBytes += st.size;
      }
    }
  };
  visit(rootDir);
  return { files, totalBytes };
}
