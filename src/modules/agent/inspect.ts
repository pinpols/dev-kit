import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { discoverAgentRules } from "../../adapters/agent-rules.ts";
import { discoverMcpServers } from "../../adapters/mcp.ts";
import type { Args } from "../../core/policy.ts";
import { run, which } from "../../core/runner.ts";
import type { Check } from "../../core/status.ts";
import { inspectPath } from "../package/inspect.ts";

export const AGENTS = [
  "claude",
  "codex",
  "gemini",
  "agy",
  "cursor",
  "opencode",
  "pi",
  "omp",
  "muse",
  "paseo",
  "t3",
  "orca",
  "dsh",
  "workbuddy",
] as const;

export function inspectAgents(args: Args): Check[] {
  return inspectPath(AGENTS, args.action === "duplicates");
}

/** 跨 Agent 只读盘点 MCP Server 配置、命令可用性与疑似明文凭据键（绝不输出密钥值）。 */
export function inspectMcp(): Check[] {
  const entries = discoverMcpServers();
  if (entries.length === 0) {
    return [{ name: "mcp", status: "SKIP", detail: "未发现已配置的 MCP Server" }];
  }

  // Group by MCP server name to surface cross-agent sharing & config drift
  const byName = new Map<string, typeof entries>();
  for (const entry of entries) {
    const list = byName.get(entry.name) ?? [];
    list.push(entry);
    byName.set(entry.name, list);
  }

  const rows: Check[] = [];
  for (const [name, list] of [...byName.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const agents = [...new Set(list.map((e) => e.agent))].sort();
    const targets = [...new Set(list.map((e) => `${e.transport}:${e.target}`))];
    const missingCmd = list.some((e) => e.commandAvailable === false);
    const secretKeys = [...new Set(list.flatMap((e) => e.hardcodedSecretKeys))].sort();
    const unpinned = [...new Set(list.map((e) => e.unpinnedRunner).filter(Boolean))] as string[];
    const drifted = targets.length > 1;

    const tags: string[] = [];
    if (missingCmd) tags.push("本地命令缺失");
    if (drifted) tags.push("跨 Agent 目标不一致");
    if (secretKeys.length > 0) tags.push(`明文凭据键: ${secretKeys.join(",")}`);
    if (unpinned.length > 0) tags.push(`未锁版本动态拉取: ${unpinned[0]}`);

    const status = missingCmd
      ? "ERROR"
      : drifted || secretKeys.length > 0 || unpinned.length > 0
        ? "WARN"
        : "OK";
    const summaryTarget = targets[0] ?? "";
    const detail = `${summaryTarget} · ${agents.join(", ")}${tags.length ? ` [${tags.join(" · ")}]` : ""}`;
    const hint = missingCmd
      ? "本地 stdio 命令不存在，请确认已安装或清理失效 MCP 配置"
      : secretKeys.length > 0
        ? "建议改用环境变量引用（如 $ENV_VAR），避免明文凭据落盘"
        : unpinned.length > 0
          ? "建议锁定明确版本号（如 pkg@1.2.3）或本地安装后再挂载，避免供应链漂移"
          : drifted
            ? "多个 Agent 中同名 MCP 配置目标不同，建议核对统一"
            : undefined;
    rows.push(hint ? { name, status, detail, hint } : { name, status, detail });
  }
  return rows;
}

/** 跨 Agent 盘点全局指令文件、Hooks 与自动放行/沙箱权限策略（只读不回显内容）。 */
export function inspectRules(): Check[] {
  const findings = discoverAgentRules();
  if (findings.length === 0) {
    return [{ name: "rules", status: "SKIP", detail: "未发现全局 Agent 规则或权限配置" }];
  }
  return findings.map((f) => {
    const label = `${f.agent}/${f.kind}`;
    return f.hint
      ? { name: label, status: f.risk, detail: f.summary, hint: f.hint }
      : { name: label, status: f.risk, detail: f.summary };
  });
}

const AGENT_CONFIG_DIRS: Readonly<Record<(typeof AGENTS)[number], string>> = {
  claude: ".claude",
  codex: ".codex",
  gemini: ".gemini",
  agy: ".gemini/antigravity",
  cursor: ".cursor",
  opencode: ".config/opencode",
  pi: ".pi/agent",
  omp: ".omp/agent",
  muse: ".config/muse",
  paseo: ".paseo",
  t3: ".t3",
  orca: ".orca",
  dsh: ".dsh",
  workbuddy: ".workbuddy-ai",
};

/** 离线只读体检常见 AI Agent 的 CLI 版本与配置目录健康度，不读取任何凭据。 */
export async function inspectAgentDoctor(home = homedir()): Promise<Check[]> {
  return Promise.all(
    AGENTS.map(async (name): Promise<Check> => {
      const exe = which(name);
      const configDir = join(home, AGENT_CONFIG_DIRS[name]);
      const hasConfig = existsSync(configDir);
      if (!exe && !hasConfig) {
        return { name, status: "SKIP", detail: "未安装且无本地配置目录" };
      }
      if (!exe) {
        return {
          name,
          status: "WARN",
          detail: `CLI 未在 PATH 中，但存在配置目录 ${configDir}`,
          hint: "若已卸载该 Agent，可核对残留配置目录",
        };
      }
      const ver = await run([exe, "--version"], { timeoutMs: 3000 });
      const rawLine =
        (ver.stdout || ver.stderr)
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(Boolean) ?? "";
      const versionText =
        !ver.missing && !ver.timedOut && !ver.aborted && ver.code === 0 && rawLine
          ? rawLine.slice(0, 60)
          : "version unknown";
      return {
        name,
        status: "OK",
        detail: `${versionText} · ${exe} · config=${hasConfig ? "present" : "missing"}`,
      };
    }),
  );
}

const PRIVACY_ENV_VARS: ReadonlyArray<{ env: string; scope: string }> = [
  { env: "DO_NOT_TRACK", scope: "通用遥测退出" },
  { env: "DISABLE_TELEMETRY", scope: "Claude/通用遥测" },
  { env: "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", scope: "Claude 非必要网络流量" },
  { env: "OPENCODE_DISABLE_AUTOUPDATE", scope: "OpenCode 自动更新" },
];

const isTruthyFlag = (v: string | undefined): boolean =>
  v !== undefined && /^(1|true|yes|on)$/i.test(v.trim());

/**
 * 离线只读核查 AI Agent 遥测/隐私配置证据（design §8：未知不能标为已关闭）。
 */
export function inspectPrivacy(
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): Check[] {
  const rows: Check[] = [];
  for (const item of PRIVACY_ENV_VARS) {
    const val = env[item.env];
    if (isTruthyFlag(val)) {
      rows.push({
        name: item.env,
        status: "OK",
        detail: `已显式关闭（${item.scope}，env=${item.env}）`,
      });
    } else {
      rows.push({
        name: item.env,
        status: "INFO",
        detail: `未显式配置（${item.scope}；未知不推断为已关闭）`,
      });
    }
  }

  // Inspect Claude settings.json for explicit env telemetry opt-outs (never read tokens)
  const claudeSettings = join(home, ".claude", "settings.json");
  if (existsSync(claudeSettings)) {
    try {
      const parsed = JSON.parse(readFileSync(claudeSettings, "utf8")) as Record<string, unknown>;
      const envObj =
        parsed.env && typeof parsed.env === "object" ? (parsed.env as Record<string, unknown>) : {};
      const disabled =
        isTruthyFlag(String(envObj.DISABLE_TELEMETRY ?? "")) ||
        isTruthyFlag(String(envObj.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC ?? ""));
      rows.push({
        name: "claude/settings",
        status: disabled ? "OK" : "INFO",
        detail: disabled
          ? "settings.json 已显式关闭遥测/非必要流量"
          : "settings.json 未显式配置遥测关闭（未知不推断为已关闭）",
      });
    } catch {
      rows.push({
        name: "claude/settings",
        status: "WARN",
        detail: "无法解析 ~/.claude/settings.json",
      });
    }
  }

  // Inspect Gemini settings.json for explicit telemetry.enabled boolean
  const geminiSettings = join(home, ".gemini", "settings.json");
  if (existsSync(geminiSettings)) {
    try {
      const parsed = JSON.parse(readFileSync(geminiSettings, "utf8")) as Record<string, unknown>;
      const tel =
        parsed.telemetry && typeof parsed.telemetry === "object"
          ? (parsed.telemetry as Record<string, unknown>)
          : undefined;
      if (tel && typeof tel.enabled === "boolean") {
        rows.push({
          name: "gemini/telemetry",
          status: tel.enabled ? "WARN" : "OK",
          detail: tel.enabled
            ? "settings.json 显式开启 telemetry.enabled=true"
            : "settings.json 显式关闭 telemetry.enabled=false",
        });
      } else {
        rows.push({
          name: "gemini/telemetry",
          status: "INFO",
          detail: "settings.json 未显式配置 telemetry.enabled（未知不推断为已关闭）",
        });
      }
    } catch {
      rows.push({
        name: "gemini/telemetry",
        status: "WARN",
        detail: "无法解析 ~/.gemini/settings.json",
      });
    }
  }

  return rows;
}
