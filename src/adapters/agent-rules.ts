/**
 * Cross-Agent read-only auditor for global instruction files, hooks, and
 * auto-approval / sandbox permission policies.
 *
 * Strictly read-only: never modifies configs and never prints file contents
 * or credentials — only reports presence, sizes, hook counts, and risky
 * permission modes.
 */
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isFile } from "../core/fs.ts";

export interface AgentRuleFinding {
  agent: string;
  kind: "instructions" | "policy";
  path: string;
  summary: string;
  risk: "OK" | "WARN";
  hint?: string;
}

const INSTRUCTION_FILES: ReadonlyArray<{ agent: string; relPath: string }> = [
  { agent: "Claude Code", relPath: ".claude/CLAUDE.md" },
  { agent: "Codex", relPath: ".codex/AGENTS.md" },
  { agent: "Antigravity", relPath: ".gemini/GEMINI.md" },
  { agent: "Cursor", relPath: ".cursorrules" },
  { agent: "OpenCode", relPath: ".config/opencode/AGENTS.md" },
  { agent: "Pi", relPath: ".pi/agent/AGENTS.md" },
  { agent: "OMP", relPath: ".omp/agent/AGENTS.md" },
  { agent: "Muse", relPath: ".config/muse/AGENTS.md" },
  { agent: "Paseo", relPath: ".paseo/AGENTS.md" },
  { agent: "T3", relPath: ".t3/AGENTS.md" },
  { agent: "Orca", relPath: ".orca/AGENTS.md" },
  { agent: "DeepSeek", relPath: ".dsh/AGENTS.md" },
  { agent: "WorkBuddy", relPath: ".workbuddy-ai/USER.md" },
  { agent: "WorkBuddy", relPath: ".workbuddy-ai/SOUL.md" },
];

export function auditClaudeSettings(
  path: string,
  parsed: Record<string, unknown>,
): AgentRuleFinding {
  const hooks = parsed.hooks;
  const hookEvents =
    hooks && typeof hooks === "object" && !Array.isArray(hooks) ? Object.keys(hooks).length : 0;

  const perms =
    parsed.permissions &&
    typeof parsed.permissions === "object" &&
    !Array.isArray(parsed.permissions)
      ? (parsed.permissions as Record<string, unknown>)
      : {};
  const defaultMode = typeof perms.defaultMode === "string" ? perms.defaultMode : "default";
  const allowList = Array.isArray(perms.allow) ? perms.allow.map(String) : [];
  const riskyAllow = allowList.filter((a) => /^(?:Bash|Bash\(\*\)|\*|Edit\(\*\))$/.test(a.trim()));

  const issues: string[] = [];
  if (defaultMode === "bypassPermissions" || defaultMode === "dontAsk") {
    issues.push(`defaultMode=${defaultMode}`);
  }
  if (riskyAllow.length > 0) {
    issues.push(`宽泛放行: ${riskyAllow.join(", ")}`);
  }

  const parts = [`mode=${defaultMode}`, `hooks=${hookEvents}`, `allow=${allowList.length}`];
  if (issues.length > 0) {
    return {
      agent: "Claude Code",
      kind: "policy",
      path,
      summary: `${parts.join(" · ")} [${issues.join(" · ")}]`,
      risk: "WARN",
      hint: "检测到宽松自动放行策略，建议收窄 permissions.allow 或恢复交互确认",
    };
  }
  return { agent: "Claude Code", kind: "policy", path, summary: parts.join(" · "), risk: "OK" };
}

export function auditCodexConfig(path: string, parsed: Record<string, unknown>): AgentRuleFinding {
  const approval = typeof parsed.approval_policy === "string" ? parsed.approval_policy : "default";
  const sandbox = typeof parsed.sandbox_mode === "string" ? parsed.sandbox_mode : "default";
  const risky = approval === "never" || sandbox === "danger-full-access";
  const summary = `approval=${approval} · sandbox=${sandbox}`;
  return risky
    ? {
        agent: "Codex",
        kind: "policy",
        path,
        summary: `${summary} [高权限放行]`,
        risk: "WARN",
        hint: "Codex 当前处于自动放行或无沙箱模式，建议非受控项目切回 on-request / workspace-write",
      }
    : { agent: "Codex", kind: "policy", path, summary, risk: "OK" };
}

export function auditOpenCodeConfig(
  path: string,
  parsed: Record<string, unknown>,
): AgentRuleFinding {
  const perm = parsed.permission;
  let risky = false;
  let detail = "permission=default";
  if (typeof perm === "string") {
    detail = `permission=${perm}`;
    risky = perm === "allow";
  } else if (perm && typeof perm === "object" && !Array.isArray(perm)) {
    const entries = Object.entries(perm as Record<string, unknown>);
    const allows = entries.filter(([, v]) => v === "allow").map(([k]) => k);
    detail = `rules=${entries.length}${allows.length ? ` allow=${allows.join(",")}` : ""}`;
    risky = allows.includes("*") || allows.includes("bash");
  }
  return risky
    ? {
        agent: "OpenCode",
        kind: "policy",
        path,
        summary: `${detail} [宽泛放行]`,
        risk: "WARN",
        hint: "检测到 OpenCode 全局自动放行规则，建议按命令细化权限",
      }
    : { agent: "OpenCode", kind: "policy", path, summary: detail, risk: "OK" };
}

export function discoverAgentRules(home = process.env.HOME || homedir()): AgentRuleFinding[] {
  const out: AgentRuleFinding[] = [];

  for (const item of INSTRUCTION_FILES) {
    const full = join(home, item.relPath);
    if (!isFile(full)) continue;
    try {
      const size = statSync(full).size;
      const kb = size >= 1024 ? `${(size / 1024).toFixed(1)} KB` : `${size} B`;
      out.push({
        agent: item.agent,
        kind: "instructions",
        path: full,
        summary: `全局指令 ${item.relPath} (${kb})`,
        risk: "OK",
      });
    } catch {}
  }

  const claudeSettings = join(home, ".claude/settings.json");
  if (isFile(claudeSettings)) {
    try {
      const parsed = JSON.parse(readFileSync(claudeSettings, "utf8")) as Record<string, unknown>;
      out.push(auditClaudeSettings(claudeSettings, parsed));
    } catch {}
  }

  const codexConfig = join(home, ".codex/config.toml");
  if (isFile(codexConfig)) {
    try {
      const parsed = Bun.TOML.parse(readFileSync(codexConfig, "utf8")) as Record<string, unknown>;
      out.push(auditCodexConfig(codexConfig, parsed));
    } catch {}
  }

  for (const rel of [".config/opencode/opencode.json", ".config/opencode/config.json"]) {
    const full = join(home, rel);
    if (!isFile(full)) continue;
    try {
      const parsed = JSON.parse(readFileSync(full, "utf8")) as Record<string, unknown>;
      out.push(auditOpenCodeConfig(full, parsed));
      break;
    } catch {}
  }

  return out;
}
