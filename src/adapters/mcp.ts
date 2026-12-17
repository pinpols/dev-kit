/**
 * Cross-Agent read-only MCP configuration auditor.
 *
 * Scans known local MCP config files across Claude Code, Codex, Gemini/Antigravity,
 * Cursor, OpenCode, Pi, OMP, Muse, Paseo, T3, Orca, DeepSeek Harness, and WorkBuddy.
 *
 * Security invariant: NEVER reads out or returns secret values — only checks
 * whether a sensitive env/header key holds a hardcoded non-reference literal
 * and reports the key NAME only.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isSensitiveEnvKey } from "../core/env.ts";
import { isFile } from "../core/fs.ts";
import { which } from "../core/runner.ts";

export interface McpServerEntry {
  agent: string;
  configPath: string;
  name: string;
  transport: "stdio" | "http";
  target: string;
  commandAvailable: boolean | null;
  hardcodedSecretKeys: string[];
  /** Non-null when stdio invokes a dynamic package runner (npx/uvx/bunx) without a pinned semver. */
  unpinnedRunner?: string;
}

interface AgentConfigSource {
  agent: string;
  relPath: string;
  format: "json" | "toml";
}

const DEFAULT_SOURCES: readonly AgentConfigSource[] = [
  { agent: "Claude Code", relPath: ".claude.json", format: "json" },
  { agent: "Claude Code", relPath: ".claude/settings.json", format: "json" },
  { agent: "Codex", relPath: ".codex/config.toml", format: "toml" },
  { agent: "Antigravity", relPath: ".gemini/settings.json", format: "json" },
  { agent: "Antigravity", relPath: ".gemini/config/mcp_config.json", format: "json" },
  { agent: "Antigravity", relPath: ".gemini/antigravity/mcp_config.json", format: "json" },
  { agent: "Cursor", relPath: ".cursor/mcp.json", format: "json" },
  { agent: "OpenCode", relPath: ".config/opencode/opencode.json", format: "json" },
  { agent: "OpenCode", relPath: ".config/opencode/config.json", format: "json" },
  { agent: "Pi", relPath: ".pi/agent/mcp.json", format: "json" },
  { agent: "OMP", relPath: ".omp/agent/mcp.json", format: "json" },
  { agent: "OMP", relPath: ".omp/mcp.json", format: "json" },
  { agent: "Muse", relPath: ".config/muse/mcp.json", format: "json" },
  { agent: "Paseo", relPath: ".paseo/mcp.json", format: "json" },
  { agent: "T3", relPath: ".t3/userdata/mcp.json", format: "json" },
  { agent: "Orca", relPath: ".orca/mcp.json", format: "json" },
  { agent: "DeepSeek", relPath: ".dsh/mcp.json", format: "json" },
  { agent: "WorkBuddy", relPath: ".workbuddy-ai/mcp.json", format: "json" },
  { agent: "WorkBuddy", relPath: ".workbuddy/mcp.json", format: "json" },
];

function looksLikeEnvRef(val: string): boolean {
  const s = val.trim();
  return (
    s.length < 8 ||
    /^\$\{?[A-Za-z0-9_.-]+\}?$/.test(s) ||
    /^\{env:[A-Za-z0-9_.-]+\}$/.test(s) ||
    s.startsWith("$") ||
    s === "REDACTED" ||
    s === "<REDACTED>" ||
    /^your[_-]/i.test(s)
  );
}

function findHardcodedSecretKeys(obj: unknown): string[] {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [];
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof v === "string" && isSensitiveEnvKey(k) && !looksLikeEnvRef(v)) {
      keys.push(k);
    }
  }
  return keys.sort();
}

const DYNAMIC_RUNNERS = new Set(["npx", "bunx", "uvx", "pnpx", "pipx"]);

function detectUnpinnedRunner(cmd: string, rawArgs: unknown): string | undefined {
  const base = (cmd.split(/[\\/]/).pop() ?? cmd).toLowerCase().replace(/\.(cmd|exe|bat)$/i, "");
  if (!DYNAMIC_RUNNERS.has(base)) return undefined;
  const args = Array.isArray(rawArgs)
    ? rawArgs.filter((x): x is string => typeof x === "string")
    : [];
  // Find first positional package argument (skip flags like -y, --yes, --from, -p)
  let pkg = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--from" || a === "-p" || a === "--package") {
      pkg = args[i + 1] ?? "";
      break;
    }
    if (a.startsWith("-")) continue;
    pkg = a;
    break;
  }
  if (!pkg) return base;
  // Pinned npm (@scope/pkg@1.2.3 or pkg@1.2.3) or Python (pkg==1.2.3)
  const pinnedNpm = /@\d+\.\d+/.test(pkg.replace(/^@[^/]+\//, ""));
  const pinnedPy = /==\d+/.test(pkg);
  if (pinnedNpm || pinnedPy) return undefined;
  return `${base} ${pkg}`.slice(0, 64);
}
function checkCommandExists(cmd: string): boolean {
  if (!cmd) return false;
  if (cmd.includes("/") || cmd.includes("\\")) return isFile(cmd);
  return which(cmd) !== null;
}

/** Parse MCP server definitions from a decoded JSON or TOML object. */
export function extractMcpServers(
  agent: string,
  configPath: string,
  parsed: unknown,
  opts: { checkCommand?: (cmd: string) => boolean } = {},
): McpServerEntry[] {
  if (!parsed || typeof parsed !== "object") return [];
  const root = parsed as Record<string, unknown>;
  const containers = [root.mcpServers, root.mcp_servers, root.mcp].filter(
    (c): c is Record<string, unknown> => Boolean(c) && typeof c === "object" && !Array.isArray(c),
  );
  const checkCmd = opts.checkCommand ?? checkCommandExists;
  const out: McpServerEntry[] = [];
  const seen = new Set<string>();

  for (const container of containers) {
    for (const [name, rawDef] of Object.entries(container)) {
      if (!rawDef || typeof rawDef !== "object" || Array.isArray(rawDef)) continue;
      if (seen.has(name)) continue;
      const def = rawDef as Record<string, unknown>;

      let transport: "stdio" | "http" | null = null;
      let target = "";
      let commandAvailable: boolean | null = null;

      let unpinnedRunner: string | undefined;
      if (typeof def.url === "string" && def.url) {
        transport = "http";
        // Strip query string / credentials from displayed URL
        try {
          const u = new URL(def.url);
          target = `${u.protocol}//${u.host}${u.pathname}`;
        } catch {
          target = def.url.split("?")[0] ?? def.url;
        }
      } else if (typeof def.command === "string" && def.command) {
        transport = "stdio";
        target = def.command;
        commandAvailable = checkCmd(def.command);
        unpinnedRunner = detectUnpinnedRunner(def.command, def.args);
      } else if (Array.isArray(def.command) && typeof def.command[0] === "string") {
        transport = "stdio";
        target = def.command[0];
        commandAvailable = checkCmd(def.command[0]);
        unpinnedRunner = detectUnpinnedRunner(def.command[0], def.command.slice(1));
      } else {
        continue;
      }

      const secretKeys = [
        ...findHardcodedSecretKeys(def.env),
        ...findHardcodedSecretKeys(def.headers),
      ];
      seen.add(name);
      out.push({
        agent,
        configPath,
        name,
        transport,
        target,
        commandAvailable,
        hardcodedSecretKeys: [...new Set(secretKeys)].sort(),
        ...(unpinnedRunner ? { unpinnedRunner } : {}),
      });
    }
  }
  return out;
}

export function discoverMcpServers(
  home = process.env.HOME || homedir(),
  opts: { checkCommand?: (cmd: string) => boolean } = {},
): McpServerEntry[] {
  const results: McpServerEntry[] = [];
  for (const src of DEFAULT_SOURCES) {
    const full = join(home, src.relPath);
    if (!isFile(full)) continue;
    try {
      const text = readFileSync(full, "utf8");
      const parsed = src.format === "toml" ? Bun.TOML.parse(text) : JSON.parse(text);
      results.push(...extractMcpServers(src.agent, full, parsed, opts));
    } catch {
      // Unparseable config file is skipped rather than crashing the audit
    }
  }
  return results;
}
