/**
 * Offline, read-only audit of recorded historical project/workspace paths across
 * local AI Coding Agents (OpenCode, Claude Code, Codex).
 *
 * Flags:
 *   - missing: recorded directory confirmed absent via lstatSync ENOENT
 *   - unreadable: parent/target returned EACCES/EPERM (never misreported as missing)
 *   - duplicate: same directory recorded multiple times in one Agent
 *   - broad: $HOME, filesystem root, or an Agent config directory opened as a project
 */
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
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

function toPosix(p: string): string {
  const out = p.replace(/\\/g, "/").replace(/\/+/g, "/");
  return out.length > 1 && out.endsWith("/") ? out.slice(0, -1) : out;
}

function normPath(p: string): string {
  const out = normalize(p);
  return out.length > 1 && (out.endsWith("/") || out.endsWith("\\")) ? out.slice(0, -1) : out;
}

const AGENT_CONFIG_DIRS = [
  ".config",
  ".local",
  ".paseo",
  ".claude",
  ".codex",
  ".gemini",
  ".cursor",
  ".pi",
  ".omp",
  ".kimi",
  ".qwen",
  ".dsh",
  ".agents",
  ".cc-switch",
] as const;

export function isBroadOrConfigDir(path: string, home: string): boolean {
  const p = toPosix(path);
  if (p === "/" || /^[A-Za-z]:$/.test(p)) return true;
  const homes = new Set<string>([toPosix(home)]);
  try {
    homes.add(toPosix(realpathSync(home)));
  } catch {}
  for (const h of homes) {
    if (p === h) return true;
    for (const sub of AGENT_CONFIG_DIRS) {
      if (p === `${h}/${sub}` || p.startsWith(`${h}/${sub}/`)) return true;
    }
  }
  return false;
}

type FileProbeState = "present" | "missing" | "unreadable";

function probeFilePath(path: string): { state: FileProbeState; code?: string } {
  try {
    lstatSync(path);
    return { state: "present" };
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException)?.code;
    return code === "ENOENT" || code === "ENOTDIR"
      ? { state: "missing", code }
      : { state: "unreadable", code: code ?? "STAT_ERROR" };
  }
}

type WorkspaceDirState =
  "present" | "missing" | "dangling_symlink" | "not_dir" | "symlink_loop" | "unreadable";

/** Validate that a recorded workspace path resolves to an actual accessible directory. */
function probeWorkspaceDir(path: string): WorkspaceDirState {
  try {
    const st = statSync(path);
    return st.isDirectory() ? "present" : "not_dir";
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException)?.code;
    if (code === "ELOOP") return "symlink_loop";
    if (code === "ENOENT" || code === "ENOTDIR") {
      try {
        if (lstatSync(path).isSymbolicLink()) return "dangling_symlink";
      } catch {}
      return "missing";
    }
    return "unreadable";
  }
}

/** Never echo raw parser messages or JS stack line/column (which point to TS source, not config). */
function safeParseError(kind: "JSON" | "TOML", label: string, exc: unknown): string {
  const err = exc as { code?: unknown } | null;
  if (typeof err?.code === "string" && /^[A-Z0-9_]+$/.test(err.code)) {
    return `无法读取 ${label}（${err.code}，已跳过）`;
  }
  return `无法解析 ${label}（${kind} 格式错误，原始内容已省略）`;
}

function readOpenCodeWorkspaces(home: string): { entries: AgentWorkspaceEntry[]; error?: string } {
  const dbPath = join(home, ".local", "share", "opencode", "opencode.db");
  const probed = probeFilePath(dbPath);
  if (probed.state === "missing") return { entries: [] };
  if (probed.state === "unreadable") {
    return { entries: [], error: `无法访问 OpenCode 数据库（${probed.code}，已跳过）` };
  }
  try {
    if (lstatSync(dbPath).isSymbolicLink()) {
      return { entries: [], error: "OpenCode 数据库路径为符号链接，已跳过只读打开" };
    }
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException)?.code ?? "STAT_ERROR";
    return { entries: [], error: `无法检查 OpenCode 数据库（${code}）` };
  }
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
      if (!r.worktree || r.id === "global") continue;
      entries.push({
        agent: "OpenCode",
        path: r.worktree,
        archived: r.time_archived !== null && r.time_archived !== undefined,
        sessions: Number(r.sessions ?? 0),
      });
    }
    return { entries };
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException)?.code ?? "SQLITE_ERROR";
    return {
      entries: [],
      error: `无法只读打开 OpenCode 数据库（${code}，可能被运行中进程锁定）`,
    };
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function readClaudeWorkspaces(home: string): { entries: AgentWorkspaceEntry[]; error?: string } {
  const path = join(home, ".claude.json");
  const probed = probeFilePath(path);
  if (probed.state === "missing") return { entries: [] };
  if (probed.state === "unreadable") {
    return { entries: [], error: `无法访问 ~/.claude.json（${probed.code}，已跳过）` };
  }
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const projects = data?.projects;
    if (!projects || typeof projects !== "object" || Array.isArray(projects))
      return { entries: [] };
    return {
      entries: Object.keys(projects as Record<string, unknown>)
        .filter((k) => Boolean(k))
        .map((k) => ({ agent: "Claude Code", path: k })),
    };
  } catch (exc) {
    return {
      entries: [],
      error: safeParseError("JSON", "~/.claude.json", exc),
    };
  }
}

function readCodexWorkspaces(home: string): { entries: AgentWorkspaceEntry[]; error?: string } {
  const path = join(home, ".codex", "config.toml");
  const probed = probeFilePath(path);
  if (probed.state === "missing") return { entries: [] };
  if (probed.state === "unreadable") {
    return { entries: [], error: `无法访问 ~/.codex/config.toml（${probed.code}，已跳过）` };
  }
  try {
    const data = Bun.TOML.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const projects = data?.projects;
    if (!projects || typeof projects !== "object" || Array.isArray(projects))
      return { entries: [] };
    return {
      entries: Object.keys(projects as Record<string, unknown>)
        .filter((k) => Boolean(k))
        .map((k) => ({ agent: "Codex", path: k })),
    };
  } catch (exc) {
    return {
      entries: [],
      error: safeParseError("TOML", "~/.codex/config.toml", exc),
    };
  }
}

export function inspectAgentWorkspaces(opts: { home?: string } = {}): Check[] {
  const home = resolve(opts.home ?? (process.env.HOME || homedir()));
  const checks: Check[] = [];
  let sourceErrors = 0;

  const oc = readOpenCodeWorkspaces(home);
  if (oc.error) {
    sourceErrors++;
    checks.push({ name: "OpenCode", status: "WARN", detail: oc.error });
  }
  const claude = readClaudeWorkspaces(home);
  if (claude.error) {
    sourceErrors++;
    checks.push({ name: "Claude Code", status: "WARN", detail: claude.error });
  }
  const codex = readCodexWorkspaces(home);
  if (codex.error) {
    sourceErrors++;
    checks.push({ name: "Codex", status: "WARN", detail: codex.error });
  }

  const all: AgentWorkspaceEntry[] = [...oc.entries, ...claude.entries, ...codex.entries];

  let missingCount = 0;
  let unreadableCount = 0;
  let broadCount = 0;
  let dupCount = 0;
  let activeCount = 0;

  const seenPerAgent = new Map<string, number>();
  for (const e of all) {
    const key = `${e.agent}\0${toPosix(e.path)}`;
    seenPerAgent.set(key, (seenPerAgent.get(key) ?? 0) + 1);
  }
  const reportedDups = new Set<string>();

  for (const e of all) {
    const np = normPath(e.path);
    const key = `${e.agent}\0${toPosix(e.path)}`;
    const count = seenPerAgent.get(key) ?? 1;
    const dirState = probeWorkspaceDir(np);
    const broad = isBroadOrConfigDir(np, home);
    const sessNote = e.sessions !== undefined ? ` · 会话 ${e.sessions}` : "";
    const archNote = e.archived ? " · 已归档" : "";

    if (dirState === "missing") {
      missingCount++;
      checks.push({
        name: `${e.agent}:missing`,
        status: "WARN",
        detail: `${np}（本地目录已不存在${archNote}${sessNote}）`,
      });
    } else if (dirState === "dangling_symlink") {
      missingCount++;
      checks.push({
        name: `${e.agent}:missing`,
        status: "WARN",
        detail: `${np}（失效软链接，目标目录已不存在${archNote}${sessNote}）`,
      });
    } else if (dirState === "not_dir") {
      missingCount++;
      checks.push({
        name: `${e.agent}:invalid`,
        status: "WARN",
        detail: `${np}（指向普通文件而非有效项目目录${archNote}${sessNote}）`,
      });
    } else if (dirState === "symlink_loop") {
      unreadableCount++;
      checks.push({
        name: `${e.agent}:unreadable`,
        status: "WARN",
        detail: `${np}（软链接循环，无法解析项目目录${archNote}${sessNote}）`,
      });
    } else if (dirState === "unreadable") {
      unreadableCount++;
      checks.push({
        name: `${e.agent}:unreadable`,
        status: "WARN",
        detail: `${np}（无权限访问，无法确认目录是否存在${archNote}${sessNote}）`,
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

  const issues = missingCount + unreadableCount + broadCount + dupCount + sourceErrors;
  const summary: Check = {
    name: "agent-workspaces",
    status: issues > 0 ? "WARN" : all.length > 0 ? "OK" : "INFO",
    detail:
      all.length === 0 && sourceErrors === 0
        ? "未发现 OpenCode / Claude Code / Codex 的历史项目记录"
        : `共盘点 ${all.length} 条记录（活跃 ${activeCount} · 失效目录 ${missingCount} · 不可读 ${unreadableCount} · 异常根/配置目录 ${broadCount} · 重复记录 ${dupCount}）`,
  };
  return [summary, ...checks];
}
