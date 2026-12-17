/**
 * Offline declarative security policy evaluator (`devctl doctor --policy <file.toml>`).
 *
 * Supported TOML schema:
 *   [security]
 *   forbid_exposed_ports = [5432, 6379, 27017]
 *
 *   [agent]
 *   forbid_unpinned_mcp = true
 *   forbid_hardcoded_mcp_secrets = true
 *   forbid_risky_rules = true
 */
import { existsSync, readFileSync } from "node:fs";
import { discoverAgentRules } from "../../adapters/agent-rules.ts";
import { discoverMcpServers } from "../../adapters/mcp.ts";
import { listListeningPorts } from "../../adapters/ports.ts";
import type { Check } from "../../core/status.ts";

export interface PolicyFileConfig {
  security?: {
    forbid_exposed_ports?: number[];
  };
  agent?: {
    forbid_unpinned_mcp?: boolean;
    forbid_hardcoded_mcp_secrets?: boolean;
    forbid_risky_rules?: boolean;
  };
}

export function parsePolicyFile(path: string): PolicyFileConfig {
  if (!existsSync(path)) {
    throw new Error(`策略文件不存在: ${path}`);
  }
  const raw = Bun.TOML.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const secRaw =
    raw.security && typeof raw.security === "object" && !Array.isArray(raw.security)
      ? (raw.security as Record<string, unknown>)
      : undefined;
  const agentRaw =
    raw.agent && typeof raw.agent === "object" && !Array.isArray(raw.agent)
      ? (raw.agent as Record<string, unknown>)
      : undefined;

  const forbidExposedPorts = Array.isArray(secRaw?.forbid_exposed_ports)
    ? secRaw.forbid_exposed_ports.filter(
        (n): n is number => typeof n === "number" && Number.isInteger(n),
      )
    : undefined;

  return {
    security: forbidExposedPorts ? { forbid_exposed_ports: forbidExposedPorts } : undefined,
    agent: agentRaw
      ? {
          forbid_unpinned_mcp: Boolean(agentRaw.forbid_unpinned_mcp),
          forbid_hardcoded_mcp_secrets: Boolean(agentRaw.forbid_hardcoded_mcp_secrets),
          forbid_risky_rules: Boolean(agentRaw.forbid_risky_rules),
        }
      : undefined,
  };
}

export async function evaluatePolicy(
  policy: PolicyFileConfig,
  opts: {
    home?: string;
    ports?: Awaited<ReturnType<typeof listListeningPorts>>;
  } = {},
): Promise<Check[]> {
  const rows: Check[] = [];

  if (policy.security?.forbid_exposed_ports?.length) {
    const banned = new Set(policy.security.forbid_exposed_ports);
    const listening = opts.ports !== undefined ? opts.ports : await listListeningPorts();
    if (listening === null) {
      rows.push({
        name: "policy/ports",
        status: "WARN",
        detail: "无法读取监听端口（缺少 lsof/ss/netstat），无法验证 forbid_exposed_ports",
      });
    } else {
      const violations = listening.filter((p) => p.exposed && banned.has(p.port));
      rows.push(
        violations.length > 0
          ? {
              name: "policy/ports",
              status: "ERROR",
              detail: `违反 forbid_exposed_ports：${violations.map((v) => `:${v.port}(${v.command})`).join(", ")}`,
              hint: "请将受限端口改为仅监听 127.0.0.1 或停止相关服务",
            }
          : {
              name: "policy/ports",
              status: "OK",
              detail: `forbid_exposed_ports (${policy.security.forbid_exposed_ports.join(",")}) 合规`,
            },
      );
    }
  }

  if (policy.agent?.forbid_unpinned_mcp || policy.agent?.forbid_hardcoded_mcp_secrets) {
    const mcps = discoverMcpServers(opts.home);
    if (policy.agent.forbid_unpinned_mcp) {
      const bad = mcps.filter((m) => Boolean(m.unpinnedRunner));
      rows.push(
        bad.length > 0
          ? {
              name: "policy/mcp-pinned",
              status: "ERROR",
              detail: `违反 forbid_unpinned_mcp：${bad.map((m) => `${m.agent}/${m.name}`).join(", ")}`,
              hint: "请为 npx/uvx/bunx MCP Server 锁定明确版本号",
            }
          : { name: "policy/mcp-pinned", status: "OK", detail: "forbid_unpinned_mcp 合规" },
      );
    }
    if (policy.agent.forbid_hardcoded_mcp_secrets) {
      const bad = mcps.filter((m) => m.hardcodedSecretKeys.length > 0);
      rows.push(
        bad.length > 0
          ? {
              name: "policy/mcp-secrets",
              status: "ERROR",
              detail: `违反 forbid_hardcoded_mcp_secrets：${bad.map((m) => `${m.agent}/${m.name}`).join(", ")}`,
              hint: "请移除 MCP 配置中的明文凭据并改用环境变量引用",
            }
          : {
              name: "policy/mcp-secrets",
              status: "OK",
              detail: "forbid_hardcoded_mcp_secrets 合规",
            },
      );
    }
  }

  if (policy.agent?.forbid_risky_rules) {
    const rules = discoverAgentRules(opts.home);
    const bad = rules.filter((r) => r.risk === "WARN");
    rows.push(
      bad.length > 0
        ? {
            name: "policy/agent-rules",
            status: "ERROR",
            detail: `违反 forbid_risky_rules：${bad.map((r) => `${r.agent}/${r.kind}`).join(", ")}`,
            hint: "请收紧自动放行权限或复核高危 Hook 配置",
          }
        : { name: "policy/agent-rules", status: "OK", detail: "forbid_risky_rules 合规" },
    );
  }

  if (rows.length === 0) {
    rows.push({
      name: "policy",
      status: "SKIP",
      detail: "策略文件未启用任何检查项",
    });
  }
  return rows;
}
