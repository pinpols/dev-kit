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
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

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
export function assertWithinRoot(target: string, root: string): string {
  const realRoot = lexists(root) ? realpathSync(root) : resolve(root);
  const realTarget = lexists(target) ? realpathSync(target) : resolve(target);
  const rel = relative(realRoot, realTarget);
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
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
