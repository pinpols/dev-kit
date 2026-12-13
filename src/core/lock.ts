/**
 * Lightweight cross-process file lock for module-level mutating operations.
 *
 * Uses O_CREAT|O_EXCL (`wx`) lock files with owner PID and timestamp metadata.
 * Detects and reclaims stale locks whose owning PID no longer exists, while
 * refusing to steal active locks held by live processes.
 */
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { registerCleanup } from "./cleanup.ts";

export class LockBusyError extends Error {}

export interface LockInfo {
  pid: number;
  created_at: string;
  purpose: string;
}

export interface LockOptions {
  purpose?: string;
  /** Reclaim locks older than this even if PID check is inconclusive (default 1h). */
  staleMs?: number;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (exc: any) {
    return exc?.code === "EPERM";
  }
}

function readLockInfo(path: string): LockInfo | null {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<LockInfo>;
    if (typeof raw.pid === "number" && typeof raw.created_at === "string") {
      return { pid: raw.pid, created_at: raw.created_at, purpose: String(raw.purpose ?? "") };
    }
    return null;
  } catch {
    return null;
  }
}

function tryAcquire(lockPath: string, info: LockInfo): boolean {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  try {
    const fd = openSync(lockPath, "wx", 0o600);
    try {
      writeSync(fd, `${JSON.stringify(info)}\n`);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (exc: any) {
    if (exc?.code === "EEXIST") return false;
    throw exc;
  }
}

/**
 * Execute `fn` while holding an exclusive module lock at `lockPath`.
 * Always releases the lock in `finally`.
 */
export async function withFileLock<T>(
  lockPath: string,
  fn: () => T | Promise<T>,
  opts: LockOptions = {},
): Promise<T> {
  const staleMs = opts.staleMs ?? 3_600_000;
  const mine: LockInfo = {
    pid: process.pid,
    created_at: new Date().toISOString(),
    purpose: opts.purpose ?? "devkit",
  };

  let acquired = tryAcquire(lockPath, mine);
  if (!acquired) {
    const existing = readLockInfo(lockPath);
    const dead = existing ? !isPidAlive(existing.pid) : false;
    const expired = existing ? Date.now() - Date.parse(existing.created_at) > staleMs : false;
    if (dead || expired) {
      try {
        unlinkSync(lockPath);
      } catch {}
      acquired = tryAcquire(lockPath, mine);
    }
  }

  if (!acquired) {
    const existing = readLockInfo(lockPath);
    const holder = existing ? `PID ${existing.pid} (${existing.purpose})` : "未知进程";
    throw new LockBusyError(`操作锁已被占用: ${lockPath} [${holder}]`);
  }

  const release = () => {
    const current = readLockInfo(lockPath);
    if (!current || current.pid === process.pid) {
      try {
        unlinkSync(lockPath);
      } catch {}
    }
  };
  const unregister = registerCleanup(release);
  try {
    return await fn();
  } finally {
    unregister();
    release();
  }
}
