/**
 * Offline, read-only Agent configuration drift detector.
 *
 * Builds a deterministic, secret-free snapshot of MCP servers and global rules,
 * then compares it against a saved baseline JSON file (default:
 * `~/.local/share/devkit/agent-baseline.json`, or `--baseline <path>`).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { discoverAgentRules } from "../../adapters/agent-rules.ts";
import { discoverMcpServers } from "../../adapters/mcp.ts";
import { expandUser } from "../../core/config.ts";
import type { Args } from "../../core/policy.ts";
import type { Check } from "../../core/status.ts";

export interface AgentBaselineSnapshot {
  schema_version: "1.0";
  digest: string;
  mcp: Array<{
    agent: string;
    name: string;
    transport: string;
    target: string;
    hardcodedSecretKeys: string[];
    unpinnedRunner?: string;
  }>;
  rules: Array<{
    agent: string;
    kind: string;
    path?: string;
    risk: string;
    summary: string;
  }>;
}

export function buildAgentSnapshot(home = process.env.HOME || homedir()): AgentBaselineSnapshot {
  const mcp = discoverMcpServers(home)
    .map((e) => ({
      agent: e.agent,
      name: e.name,
      transport: e.transport,
      target: e.target,
      hardcodedSecretKeys: [...e.hardcodedSecretKeys].sort(),
      ...(e.unpinnedRunner ? { unpinnedRunner: e.unpinnedRunner } : {}),
    }))
    .sort((a, b) => `${a.agent}:${a.name}`.localeCompare(`${b.agent}:${b.name}`));

  const rules = discoverAgentRules(home)
    .map((r) => ({
      agent: r.agent,
      kind: r.kind,
      path: r.path,
      risk: r.risk,
      summary: r.summary,
    }))
    .sort((a, b) =>
      `${a.agent}:${a.kind}:${a.path}:${a.summary}`.localeCompare(
        `${b.agent}:${b.kind}:${b.path}:${b.summary}`,
      ),
    );

  const digest = createHash("sha256")
    .update(JSON.stringify({ mcp, rules }))
    .digest("hex")
    .slice(0, 16);
  return { schema_version: "1.0", digest, mcp, rules };
}

function diffByKey<T>(
  prev: readonly T[],
  curr: readonly T[],
  keyOf: (item: T) => string,
): { added: string[]; removed: string[]; changed: string[] } {
  const prevMap = new Map(prev.map((x) => [keyOf(x), JSON.stringify(x)]));
  const currMap = new Map(curr.map((x) => [keyOf(x), JSON.stringify(x)]));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [k, v] of currMap) {
    const old = prevMap.get(k);
    if (old === undefined) added.push(k);
    else if (old !== v) changed.push(k);
  }
  for (const k of prevMap.keys()) {
    if (!currMap.has(k)) removed.push(k);
  }
  return { added, removed, changed };
}

/** 离线对比当前 Agent MCP/规则配置与基线快照的漂移情况（默认只读）。 */
export function inspectAgentDrift(args: Args = {}, home = process.env.HOME || homedir()): Check[] {
  const current = buildAgentSnapshot(home);
  const baselinePath = args.baseline
    ? expandUser(String(args.baseline))
    : join(home, ".local", "share", "devkit", "agent-baseline.json");

  if (!existsSync(baselinePath)) {
    return [
      {
        name: "drift",
        status: "INFO",
        detail: `未找到基线文件 (${baselinePath})；当前指纹 ${current.digest}（MCP ${current.mcp.length} · 规则 ${current.rules.length}）`,
        hint: "可执行 devctl agent drift --snapshot > ~/.local/share/devkit/agent-baseline.json 建立基线，或用 --baseline <file> 指定快照",
      },
    ];
  }

  let baseline: AgentBaselineSnapshot;
  try {
    const raw = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, unknown>;
    const snap = (raw.snapshot ?? raw) as Partial<AgentBaselineSnapshot>;
    if (!Array.isArray(snap.mcp) || !Array.isArray(snap.rules)) {
      throw new Error("missing mcp/rules arrays");
    }
    baseline = {
      schema_version: "1.0",
      digest: String(snap.digest ?? ""),
      mcp: snap.mcp,
      rules: snap.rules,
    };
  } catch {
    return [
      {
        name: "drift",
        status: "ERROR",
        detail: `无法解析基线快照: ${baselinePath}`,
        hint: "请确认基线文件为合法 JSON（包含 mcp 与 rules 数组）",
      },
    ];
  }

  const mcpDiff = diffByKey(baseline.mcp, current.mcp, (m) => `${m.agent}/${m.name}`);
  const ruleDiff = diffByKey(
    baseline.rules,
    current.rules,
    (r) => `${r.agent}/${r.kind}${r.path ? `:${r.path}` : ""}`,
  );

  const rows: Check[] = [];
  for (const k of mcpDiff.added) {
    rows.push({ name: `mcp:${k}`, status: "WARN", detail: "新增 MCP Server（相对基线）" });
  }
  for (const k of mcpDiff.changed) {
    rows.push({ name: `mcp:${k}`, status: "WARN", detail: "MCP Server 配置发生变化（相对基线）" });
  }
  for (const k of mcpDiff.removed) {
    rows.push({ name: `mcp:${k}`, status: "INFO", detail: "MCP Server 已移除（相对基线）" });
  }
  for (const k of ruleDiff.added) {
    rows.push({
      name: `rule:${k}`,
      status: "WARN",
      detail: "新增 Agent 规则/权限配置（相对基线）",
    });
  }
  for (const k of ruleDiff.changed) {
    rows.push({
      name: `rule:${k}`,
      status: "WARN",
      detail: "Agent 规则/权限策略发生变化（相对基线）",
    });
  }
  for (const k of ruleDiff.removed) {
    rows.push({ name: `rule:${k}`, status: "INFO", detail: "Agent 规则配置已移除（相对基线）" });
  }

  if (rows.length === 0) {
    return [
      {
        name: "drift",
        status: "OK",
        detail: `未检测到配置漂移（指纹 ${current.digest} · MCP ${current.mcp.length} · 规则 ${current.rules.length}）`,
      },
    ];
  }
  return rows;
}
