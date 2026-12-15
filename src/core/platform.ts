/**
 * Cross-platform OS abstraction layer (macOS / Linux / Windows).
 *
 * Centralizes platform-specific paths, commands, symlink kinds, and process-tree
 * termination recipes so business modules stay OS-agnostic. Never spawns
 * processes directly (process execution stays exclusively in `src/core/runner.ts`).
 */
import { delimiter } from "node:path";

export type Platform = "darwin" | "linux" | "win32";

export function currentPlatform(raw: string = process.platform): Platform {
  if (raw === "darwin") return "darwin";
  if (raw === "win32") return "win32";
  return "linux";
}

export const isMac = (p: Platform = currentPlatform()): boolean => p === "darwin";
export const isWindows = (p: Platform = currentPlatform()): boolean => p === "win32";
export const isLinux = (p: Platform = currentPlatform()): boolean => p === "linux";

/** Platform null device path (`NUL` on Windows, `/dev/null` on POSIX). */
export function nullDevice(p: Platform = currentPlatform()): string {
  return p === "win32" ? "NUL" : "/dev/null";
}

/** Platform PATH separator (`;` on Windows, `:` on POSIX). */
export function pathDelimiter(p: Platform = currentPlatform()): string {
  if (p === currentPlatform()) return delimiter;
  return p === "win32" ? ";" : ":";
}

/**
 * Directory symlink type for `fs.symlinkSync`:
 * `"junction"` on Windows works without Administrator/Developer Mode;
 * `"dir"` on POSIX.
 */
export function dirSymlinkType(p: Platform = currentPlatform()): "dir" | "junction" {
  return p === "win32" ? "junction" : "dir";
}

/** OS command argv to open a local file or directory with the system default app. */
export function openCommand(target: string, p: Platform = currentPlatform()): string[] {
  if (p === "darwin") return ["open", target];
  if (p === "win32") return ["cmd", "/c", "start", "", target];
  return ["xdg-open", target];
}

/**
 * Windows process-tree kill argv (`taskkill /PID <pid> /T /F`), or `null` on
 * POSIX where `process.kill(-pid, "SIGKILL")` terminates the detached group.
 */
export function killTreeCommand(pid: number, p: Platform = currentPlatform()): string[] | null {
  if (p !== "win32") return null;
  return ["taskkill", "/PID", String(pid), "/T", "/F"];
}

/**
 * Portable absolute-path test for config values: POSIX `/x`, Windows `C:\x`
 * or `C:/x`, and UNC `\\server\share`. Node's `path.isAbsolute` only knows the
 * host platform's form, but a config file may be authored on either.
 */
export function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]/.test(p);
}

/** Safe fallback PATH for isolated external tool invocations (e.g. read-only git). */
export function defaultSafePath(p: Platform = currentPlatform()): string {
  if (p === "win32") {
    return process.env.PATH ?? "C:\\Windows\\System32;C:\\Windows";
  }
  return "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin";
}
