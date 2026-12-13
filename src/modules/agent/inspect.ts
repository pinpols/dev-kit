import { discoverAgentRules } from "../../adapters/agent-rules.ts";
import { discoverMcpServers } from "../../adapters/mcp.ts";
import type { Args } from "../../core/policy.ts";
import type { Check } from "../../core/status.ts";
import { inspectPath } from "../package/inspect.ts";

export const AGENTS = ["claude", "codex", "gemini", "kimi", "cursor", "opencode"] as const;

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
    const drifted = targets.length > 1;

    const tags: string[] = [];
    if (missingCmd) tags.push("本地命令缺失");
    if (drifted) tags.push("跨 Agent 目标不一致");
    if (secretKeys.length > 0) tags.push(`明文凭据键: ${secretKeys.join(",")}`);

    const status = missingCmd ? "ERROR" : drifted || secretKeys.length > 0 ? "WARN" : "OK";
    const summaryTarget = targets[0] ?? "";
    const detail = `${summaryTarget} · ${agents.join(", ")}${tags.length ? ` [${tags.join(" · ")}]` : ""}`;
    const hint = missingCmd
      ? "本地 stdio 命令不存在，请确认已安装或清理失效 MCP 配置"
      : secretKeys.length > 0
        ? "建议改用环境变量引用（如 $ENV_VAR），避免明文凭据落盘"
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
