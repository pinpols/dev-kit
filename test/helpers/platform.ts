/**
 * Platform-aware test helpers.
 *
 * Two Windows facts drive these:
 * - `os.homedir()` reads USERPROFILE, not HOME, so a temp HOME only isolates
 *   POSIX runs. Isolated spawns must set USERPROFILE too.
 * - POSIX uid/mode bits (0o600, setuid, world-writable) have no Windows
 *   equivalent; `stat().mode` is fabricated by libuv. Assertions about them are
 *   skipped there instead of being weakened into meaninglessness.
 */
import { delimiter } from "node:path";
import { safeGitEnv } from "../../src/adapters/git.ts";

export const posixModes = process.platform !== "win32";
export const windows = process.platform === "win32";

/** PATH usable by child processes on this platform. */
export const basePath = windows
  ? (process.env.PATH ?? "C:\\Windows\\System32")
  : "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin";

/** Env that makes a spawned devctl read/write only inside `home`. */
export function isolatedHome(home: string, extra: Record<string, string> = {}) {
  return { HOME: home, USERPROFILE: home, DEVKIT_HOME: home, PATH: basePath, ...extra };
}

/** PATH with several directories, using the platform delimiter. */
export function joinPath(entries: string[]): string {
  return entries.join(delimiter);
}

/**
 * Identity plus the constrained environment the product uses for read-only git
 * (`safeGitEnv`), so the tests exercise the same PATH/config isolation.
 */
export function gitEnv(): Record<string, string> {
  return {
    ...safeGitEnv(),
    GIT_AUTHOR_NAME: "DevKit",
    GIT_AUTHOR_EMAIL: "dev@local",
    GIT_COMMITTER_NAME: "DevKit",
    GIT_COMMITTER_EMAIL: "dev@local",
  };
}
