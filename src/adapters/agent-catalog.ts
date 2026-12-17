/**
 * Single source of truth for mainstream AI Coding Agents audited by DevKit.
 *
 * Shared by MCP discovery (`adapters/mcp.ts`), global rule auditing
 * (`adapters/agent-rules.ts`), CLI health checks (`modules/agent/inspect.ts`),
 * and startup context footprint (`modules/agent/context.ts`).
 *
 * Keep aligned with `config/agents.toml` (enforced by `test/boundary.test.ts`).
 */
export interface AgentCatalogEntry {
  /** Key matching `config/agents.toml` [skills] section. */
  tomlKey: string;
  /** Human-readable name shown in reports and diagnostics. */
  displayName: string;
  /** CLI binary names to check on PATH + their primary config directory under `$HOME`. */
  clis: ReadonlyArray<{ bin: string; configDir: string }>;
  /** MCP config file locations relative to `$HOME`. */
  mcpConfigs: ReadonlyArray<{ relPath: string; format: "json" | "toml" }>;
  /** Global instruction files audited by `agent rules`. */
  ruleInstructions: readonly string[];
  /** Instruction files measured by `agent context`. */
  contextInstructions: readonly string[];
  /** Skill root directories relative to `$HOME`. */
  skillsDirs: readonly string[];
}

export const AGENT_CATALOG: readonly AgentCatalogEntry[] = [
  {
    tomlKey: "Claude",
    displayName: "Claude Code",
    clis: [{ bin: "claude", configDir: ".claude" }],
    mcpConfigs: [
      { relPath: ".claude.json", format: "json" },
      { relPath: ".claude/settings.json", format: "json" },
    ],
    ruleInstructions: [".claude/CLAUDE.md"],
    contextInstructions: [".claude/CLAUDE.md"],
    skillsDirs: [".claude/skills"],
  },
  {
    tomlKey: "Codex",
    displayName: "Codex",
    clis: [{ bin: "codex", configDir: ".codex" }],
    mcpConfigs: [{ relPath: ".codex/config.toml", format: "toml" }],
    ruleInstructions: [".codex/AGENTS.md"],
    contextInstructions: [".codex/AGENTS.md", ".codex/instructions.md"],
    skillsDirs: [".codex/skills"],
  },
  {
    tomlKey: "Antigravity",
    displayName: "Antigravity",
    clis: [
      { bin: "gemini", configDir: ".gemini" },
      { bin: "agy", configDir: ".gemini/antigravity" },
    ],
    mcpConfigs: [
      { relPath: ".gemini/settings.json", format: "json" },
      { relPath: ".gemini/config/mcp_config.json", format: "json" },
      { relPath: ".gemini/antigravity/mcp_config.json", format: "json" },
    ],
    ruleInstructions: [".gemini/GEMINI.md"],
    contextInstructions: [".gemini/GEMINI.md"],
    skillsDirs: [".gemini/skills", ".gemini/config/skills", ".gemini/antigravity/skills"],
  },
  {
    tomlKey: "Cursor",
    displayName: "Cursor",
    clis: [{ bin: "cursor", configDir: ".cursor" }],
    mcpConfigs: [{ relPath: ".cursor/mcp.json", format: "json" }],
    ruleInstructions: [".cursorrules"],
    contextInstructions: [".cursorrules"],
    skillsDirs: [".cursor/skills"],
  },
  {
    tomlKey: "OpenCode",
    displayName: "OpenCode",
    clis: [{ bin: "opencode", configDir: ".config/opencode" }],
    mcpConfigs: [
      { relPath: ".config/opencode/opencode.json", format: "json" },
      { relPath: ".config/opencode/config.json", format: "json" },
    ],
    ruleInstructions: [".config/opencode/AGENTS.md"],
    contextInstructions: [".config/opencode/AGENTS.md", ".config/opencode/CLAUDE.md"],
    skillsDirs: [".config/opencode/skills"],
  },
  {
    tomlKey: "Pi",
    displayName: "Pi",
    clis: [{ bin: "pi", configDir: ".pi/agent" }],
    mcpConfigs: [{ relPath: ".pi/agent/mcp.json", format: "json" }],
    ruleInstructions: [".pi/agent/AGENTS.md"],
    contextInstructions: [".pi/agent/AGENTS.md"],
    skillsDirs: [".pi/agent/skills"],
  },
  {
    tomlKey: "OMP",
    displayName: "OMP",
    clis: [{ bin: "omp", configDir: ".omp/agent" }],
    mcpConfigs: [
      { relPath: ".omp/agent/mcp.json", format: "json" },
      { relPath: ".omp/mcp.json", format: "json" },
    ],
    ruleInstructions: [".omp/agent/AGENTS.md"],
    contextInstructions: [".omp/agent/AGENTS.md"],
    skillsDirs: [".omp/agent/skills", ".omp/skills"],
  },
  {
    tomlKey: "Muse",
    displayName: "Muse",
    clis: [{ bin: "muse", configDir: ".config/muse" }],
    mcpConfigs: [{ relPath: ".config/muse/mcp.json", format: "json" }],
    ruleInstructions: [".config/muse/AGENTS.md"],
    contextInstructions: [".config/muse/AGENTS.md"],
    skillsDirs: [".config/muse/skills", ".muse/skills"],
  },
  {
    tomlKey: "Paseo",
    displayName: "Paseo",
    clis: [{ bin: "paseo", configDir: ".paseo" }],
    mcpConfigs: [{ relPath: ".paseo/mcp.json", format: "json" }],
    ruleInstructions: [".paseo/AGENTS.md"],
    contextInstructions: [".paseo/AGENTS.md"],
    skillsDirs: [".paseo/skills"],
  },
  {
    tomlKey: "T3",
    displayName: "T3",
    clis: [{ bin: "t3", configDir: ".t3" }],
    mcpConfigs: [{ relPath: ".t3/userdata/mcp.json", format: "json" }],
    ruleInstructions: [".t3/AGENTS.md"],
    contextInstructions: [".t3/AGENTS.md"],
    skillsDirs: [".t3/skills"],
  },
  {
    tomlKey: "Orca",
    displayName: "Orca",
    clis: [{ bin: "orca", configDir: ".orca" }],
    mcpConfigs: [{ relPath: ".orca/mcp.json", format: "json" }],
    ruleInstructions: [".orca/AGENTS.md"],
    contextInstructions: [".orca/AGENTS.md"],
    skillsDirs: [".orca/skills"],
  },
  {
    tomlKey: "DeepSeek",
    displayName: "DeepSeek Harness",
    clis: [{ bin: "dsh", configDir: ".dsh" }],
    mcpConfigs: [{ relPath: ".dsh/mcp.json", format: "json" }],
    ruleInstructions: [".dsh/AGENTS.md"],
    contextInstructions: [".dsh/AGENTS.md"],
    skillsDirs: [".dsh/skills"],
  },
  {
    tomlKey: "WorkBuddy",
    displayName: "WorkBuddy",
    clis: [{ bin: "workbuddy", configDir: ".workbuddy-ai" }],
    mcpConfigs: [
      { relPath: ".workbuddy-ai/mcp.json", format: "json" },
      { relPath: ".workbuddy/mcp.json", format: "json" },
    ],
    ruleInstructions: [".workbuddy-ai/USER.md", ".workbuddy-ai/SOUL.md"],
    contextInstructions: [
      ".workbuddy-ai/BOOTSTRAP.md",
      ".workbuddy-ai/IDENTITY.md",
      ".workbuddy-ai/SOUL.md",
      ".workbuddy-ai/USER.md",
    ],
    skillsDirs: [".workbuddy/skills", ".workbuddy-ai/skills"],
  },
];
