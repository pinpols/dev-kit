/**
 * Privacy-safe command usage ranking backed by SQLite.
 *
 * Mirrors Claude Code's `skillUsageTracking.ts` (`3da94d5`):
 *   - Stores ONLY normalized command IDs (e.g. "/skills scan"), NEVER arguments,
 *     file paths, search queries, or confirmation answers.
 *   - 60-second per-command write debounce avoids redundant SQLite I/O.
 *   - Exponential decay with a 7-day half-life and 0.1 floor balances recency
 *     with long-term frequency.
 *   - Read path is strictly read-only and never creates a missing database.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Database, openRawReadonly } from "./db.ts";

const DEBOUNCE_MS = 60_000;
const DAY_MS = 1000 * 60 * 60 * 24;
const HALF_LIFE_DAYS = 7;

const lastWriteByCommand = new Map<string, number>();

/** Exponential decay score with 7-day half-life and 0.1 floor. */
export function usageScore(usageCount: number, lastUsedAt: number, now = Date.now()): number {
  if (usageCount <= 0) return 0;
  const days = Math.max(0, (now - lastUsedAt) / DAY_MS);
  const recency = Math.max(0.5 ** (days / HALF_LIFE_DAYS), 0.1);
  return usageCount * recency;
}

/**
 * Strictly read-only load of decayed usage scores.
 * Returns an empty map if the DB does not exist, has an active WAL, or lacks
 * the `command_usage` table — never creates files or blocks startup.
 */
export function loadUsageScores(dbPath: string, now = Date.now()): Map<string, number> {
  const scores = new Map<string, number>();
  const resolved = resolve(dbPath);
  if (!existsSync(resolved)) return scores;
  try {
    const conn = openRawReadonly(resolved);
    try {
      const rows = conn
        .query("SELECT command_id, usage_count, last_used_at FROM command_usage")
        .all() as Array<{ command_id: string; usage_count: number; last_used_at: number }>;
      for (const r of rows) {
        scores.set(r.command_id, usageScore(r.usage_count, r.last_used_at, now));
      }
    } finally {
      conn.close();
    }
  } catch {
    // Missing table on older schema or busy DB: degrade gracefully to empty scores.
  }
  return scores;
}

/**
 * Strictly read-only load of recently used normalized command names (ordered
 * most-recent first) for cross-session `↑`/`↓` recall. Never contains
 * arguments, paths, or secrets because `command_usage` stores only canonical IDs.
 */
export function loadRecentCommands(dbPath: string, limit = 20): string[] {
  const resolved = resolve(dbPath);
  if (!existsSync(resolved)) return [];
  try {
    const conn = openRawReadonly(resolved);
    try {
      const rows = conn
        .query("SELECT command_id FROM command_usage ORDER BY last_used_at DESC LIMIT $limit")
        .all({ limit }) as Array<{ command_id: string }>;
      return rows.map((r) => (r.command_id.startsWith("/") ? r.command_id.slice(1) : r.command_id));
    } finally {
      conn.close();
    }
  } catch {
    return [];
  }
}

/**
 * Record one usage of a normalized command ID (e.g. "/skills scan").
 * Debounced per command for 60s to avoid redundant writes; failures are
 * swallowed so usage tracking never breaks command execution.
 */
export function recordCommandUsage(
  dbPath: string,
  commandId: string,
  opts: { now?: number; bypassDebounce?: boolean } = {},
): boolean {
  if (!commandId.startsWith("/")) return false;
  const now = opts.now ?? Date.now();
  const key = `${resolve(dbPath)}\0${commandId}`;
  const prev = lastWriteByCommand.get(key);
  if (!opts.bypassDebounce && prev !== undefined && now - prev < DEBOUNCE_MS) {
    return false;
  }
  lastWriteByCommand.set(key, now);

  try {
    const db = new Database(dbPath).open();
    try {
      db.run(
        `INSERT INTO command_usage (command_id, usage_count, last_used_at)
         VALUES ($id, 1, $now)
         ON CONFLICT(command_id) DO UPDATE SET
           usage_count = usage_count + 1,
           last_used_at = $now`,
        { id: commandId, now },
      );
      return true;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}
