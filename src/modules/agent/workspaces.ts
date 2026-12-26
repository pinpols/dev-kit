/**
 * Offline, read-only audit of recorded historical project/workspace paths across
 * local AI Coding Agents (OpenCode, Claude Code, Codex).
 *
 * Flags:
 *   - missing: recorded directory no longer exists on disk
 *   - duplicate: same directory recorded multiple times in one Agent
 *   - broad: $HOME, filesystem root, or an Agent config directory opened as a project
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, normalize, resolve } from "node:path";
import { openRawReadonly } from "../../core/db.ts";
import type { Check } from "../../core/status.ts";

export interface AgentWorkspaceEntry {
  agent: string;
  path: string;
  archived?: boolean;
  sessions?: number;
}

function normPath(p: string): string {
  const out = normalize(p);
  return out.length > 1 && (out.endsWith("/") || out.endsWith("\\")) ? out.slice(0, -1) : out;
}

function isBroadOrConfigDir(path: string, home: string): boolean {
  const p = normPath(path);
  const h = normPath(home);
  if (p === h) return true;
  if (p.startsWith(`${h}/.config/`) || p === `${h}/.config`) return true;
  if (p.startsWith(`${h}/.paseo/`) || p === `${h}/.paseo`) return true;
  if (p.startsWith(`${h}/.local/`) || p === `${h}/.local`) return true;
  return false;
}

function readOpenCodeWorkspaces(home: string): { entries: AgentWorkspaceEntry[]; error?: string } {
  const dbPath = join(home, ".local", "share", "opencode", "opencode.db");
  if (!existsSync(dbPath)) return { entries: [] };
  let db: ReturnType<typeof openRawReadonly> | null = null;
  try {
    db = openRawReadonly(dbPath);
    const hasSessionV2 = Boolean(
      db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_v2'").get(),
    );
    const sql = hasSessionV2
      ? "SELECT p.id, p.worktree, p.time_archived, (SELECT count(*) FROM session_v2 s WHERE s.project_id = p.id) AS sessions FROM project p"
      : "SELECT p.id, p.worktree, p.time_archived, 0 AS sessions FROM project p";
    const rows = db.query(sql).all() as Array<{
      id: string;
      worktree: string;
      time_archived: number | null;
      sessions: number;
    }>;
    const entries: AgentWorkspaceEntry[] = [];
    for (const r of rows) {
      if (!r.worktree || r.id === "global" || r.worktree === "/") continue;
      entries.push({
        agent: "OpenCode",
        path: r.worktree,
        archived: r.time_archived !== null && r.time_archived !== undefined,
        sessions: Number(r.sessions ?? 0),
      });
    }
    return { entries };
  } catch (exc) {
    return {
      entries: [],
      error: `无法只读打开 OpenCode 数据库（可能被运行中进程锁定）: ${(exc as Error)?.message ?? exc}`,
    };
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function readClaudeWorkspaces(home: string): AgentWorkspaceEntry[] {
  const path = join(home, ".claude.json");
  if (!existsSync(path)) return [];
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const projects = data?.projects;
    if (!projects || typeof projects !== "object" || Array.isArray(projects)) return [];
    return Object.keys(projects as Record<string, unknown>)
      .filter((k) => k && k !== "/")
      .map((k) => ({ agent: "Claude Code", path: k }));
  } catch {
    return [];
  }
}

function readCodexWorkspaces(home: string): AgentWorkspaceEntry[] {
  const path = join(home, ".codex", "config.toml");
  if (!existsSync(path)) return [];
  try {
    const data = Bun.TOML.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const projects = data?.projects;
    if (!projects || typeof projects !== "object" || Array.isArray(projects)) return [];
    return Object.keys(projects as Record<string, unknown>)
      .filter((k) => k && k !== "/")
      .map((k) => ({ agent: "Codex", path: k }));
  } catch {
    return [];
  }
}

export function inspectAgentWorkspaces(opts: { home?: string } = {}): Check[] {
  const home = resolve(opts.home ?? (process.env.HOME || homedir()));
  const checks: Check[] = [];

  const oc = readOpenCodeWorkspaces(home);
  if (oc.error) {
    checks.push({ name: "OpenCode", status: "WARN", detail: oc.error });
  }
  const all: AgentWorkspaceEntry[] = [
    ...oc.entries,
    ...readClaudeWorkspaces(home),
    ...readCodexWorkspaces(home),
  ];

  let missingCount = 0;
  let broadCount = 0;
  let dupCount = 0;
  let activeCount = 0;

  const seenPerAgent = new Map<string, number>();
  for (const e of all) {
    const key = `${e.agent}\0${normPath(e.path)}`;
    seenPerAgent.set(key, (seenPerAgent.get(key) ?? 0) + 1);
  }
  const reportedDups = new Set<string>();

  for (const e of all) {
    const np = normPath(e.path);
    const key = `${e.agent}\0${np}`;
    const count = seenPerAgent.get(key) ?? 1;
    const existsOnDisk = existsSync(np);
    const broad = isBroadOrConfigDir(np, home);
    const sessNote = e.sessions !== undefined ? ` · 会话 ${e.sessions}` : "";
    const archNote = e.archived ? " · 已归档" : "";

    if (!existsOnDisk) {
      missingCount++;
      checks.push({
        name: `${e.agent}:missing`,
        status: "WARN",
        detail: `${np}（本地目录已不存在${archNote}${sessNote}）`,
      });
    } else if (broad) {
      broadCount++;
      checks.push({
        name: `${e.agent}:broad`,
        status: "WARN",
        detail: `${np}（将主目录或配置目录误作项目打开${archNote}${sessNote}）`,
      });
    } else {
      activeCount++;
    }

    if (count > 1 && !reportedDups.has(key)) {
      reportedDups.add(key);
      dupCount++;
      checks.push({
        name: `${e.agent}:duplicate`,
        status: "WARN",
        detail: `${np} 在 ${e.agent} 中重复记录了 ${count} 次`,
      });
    }
  }

  const issues = missingCount + broadCount + dupCount + (oc.error ? 1 : 0);
  const summary: Check = {
    name: "agent-workspaces",
    status: issues > 0 ? "WARN" : all.length > 0 ? "OK" : "INFO",
    detail:
      all.length === 0 && !oc.error
        ? "未发现 OpenCode / Claude Code / Codex 的历史项目记录"
        : `共盘点 ${all.length} 条记录（活跃 ${activeCount} · 失效目录 ${missingCount} · 异常根/配置目录 ${broadCount} · 重复记录 ${dupCount}）`,
  };
  return [summary, ...checks];
}
