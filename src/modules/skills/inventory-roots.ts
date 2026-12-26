/**
 * Explicit skill roots configuration, traversal constants, and path categorization.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { agents as embeddedAgents } from "../../core/config.ts";
import { pyStrip } from "./models.ts";
import { isFile, pyBasename, pyJoin, pyNormPath, pyParts } from "./pyutil.ts";

export const PRUNE_NAMES: ReadonlySet<string> = new Set([
  ".git",
  "cache",
  "caches",
  "code cache",
  "gpucache",
  "logs",
  "log",
  "sessions",
  "session",
  "history",
  "indexeddb",
  "local storage",
  "service worker",
  "crashpad",
  "telemetry",
  "cookies",
  "blob_storage",
  "dist",
  "build",
  "__pycache__",
  "workspacestorage",
  "node_modules",
]);
export const RUNTIME_NAMES: ReadonlySet<string> = new Set([
  "SingletonLock",
  "SingletonCookie",
  "SingletonSocket",
  "RunningChromeVersion",
]);
export const PLUGIN_PARTS: ReadonlySet<string> = new Set(["plugins", "extensions", "marketplace"]);
export const CACHE_PARTS: ReadonlySet<string> = new Set([
  "cache",
  "caches",
  "backup",
  "backups",
  "history",
  "versions",
  "archive",
  "archives",
  "node_modules",
]);
export const BUILTIN_PARTS: ReadonlySet<string> = new Set([
  "builtin",
  "builtins",
  "bundled",
  "system",
  ".system",
  "default-skills",
]);
export const MANIFEST_NAMES: ReadonlySet<string> = new Set([
  "plugin.json",
  "marketplace.json",
  "mcp.json",
  ".mcp.json",
  "hooks.json",
  "extension.json",
  "package.json",
  "opencode.json",
  "opencode.jsonc",
  "settings.json",
  "config.toml",
]);

export class AgentRoot {
  constructor(
    public agent: string,
    public path: string,
    public declared: string,
  ) {}
}

function homeDir(home?: string): string {
  return home ?? process.env.HOME ?? homedir();
}

function expandUser(raw: string, home: string): string {
  if (raw === "~") return home;
  if (raw.startsWith("~/")) return pyNormPath(`${home}/${raw.slice(2)}`);
  return raw;
}

function badEntry(x: unknown): boolean {
  return !(typeof x === "string" && !["", ".", "~", "/"].includes(pyStrip(x)));
}

export interface LoadRootsOptions {
  full?: boolean;
  /** Replaces the embedded repository defaults (config/agents.toml). */
  configPath?: string | null;
  userConfig?: string | null;
  extra?: string[];
  home?: string;
}

function loadToml(path: string): Record<string, unknown> {
  try {
    return Bun.TOML.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    throw new Error("invalid agents.toml");
  }
}

/**
 * Load explicit skill roots.
 *
 * Repository defaults live in config/agents.toml (embedded). A user file can
 * add or replace entries. Relative paths are resolved against HOME; missing
 * roots stay in coverage as MISSING, they are never created.
 */
export function loadRoots(opts: LoadRootsOptions = {}): AgentRoot[] {
  const home = homeDir(opts.home);
  const full = opts.full ?? false;
  const merged = new Map<string, string[]>();
  const additional = new Map<string, string[]>();
  const sources: (Record<string, unknown> | null)[] = [];
  if (opts.configPath) sources.push(isFile(opts.configPath) ? loadToml(opts.configPath) : null);
  else sources.push(embeddedAgents as unknown as Record<string, unknown>);
  const userPath = opts.userConfig ?? `${home}/.config/devkit/agents.toml`;
  sources.push(isFile(userPath) ? loadToml(userPath) : null);

  const isDictLike = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);

  for (const data of sources) {
    if (data === null) continue;
    if (full) {
      const fullRoots = Object.hasOwn(data, "full") ? data.full : {};
      if (!isDictLike(fullRoots)) throw new Error("invalid full roots");
      for (const [name, values] of Object.entries(fullRoots)) {
        if (!Array.isArray(values) || values.some(badEntry)) throw new Error("invalid full roots");
        additional.set(name, [...(values as string[])]);
      }
    }
    const skills = Object.hasOwn(data, "skills") ? data.skills : {};
    if (!isDictLike(skills)) throw new Error("invalid skill roots");
    if (Object.keys(skills).length) {
      for (const [agent, rawPaths] of Object.entries(skills)) {
        const paths = typeof rawPaths === "string" ? [rawPaths] : rawPaths;
        if (!Array.isArray(paths) || paths.some(badEntry)) throw new Error("invalid skill path");
        merged.set(String(agent), [...(paths as string[])]);
      }
    }
  }
  if (merged.size === 0) {
    const defaults: [string, string[]][] = [
      ["CC Switch", [".cc-switch/skills"]],
      ["Global", [".agents/skills"]],
      ["Claude", [".claude/skills"]],
      ["Codex", [".codex/skills"]],
      ["DeepSeek", [".dsh/skills"]],
      ["Kimi", [".kimi-code/skills"]],
      ["ZCode", [".zcode/skills"]],
      ["WorkBuddy", [".workbuddy/skills", ".workbuddy-ai/skills"]],
      ["CodeBuddy", [".codebuddy/skills"]],
      ["Cursor", [".cursor/skills"]],
      ["Grok", [".grok/skills"]],
      ["OpenCode", [".config/opencode/skills"]],
      ["Pi", [".pi/agent/skills"]],
      ["Antigravity", [".gemini/skills", ".gemini/config/skills", ".gemini/antigravity/skills"]],
      ["Qoder", [".qoder/skills"]],
      ["Trae", [".trae/skills"]],
    ];
    for (const [k, v] of defaults) merged.set(k, v);
  }
  for (const [name, values] of additional) {
    const existing = merged.get(name);
    if (existing) existing.push(...values);
    else merged.set(name, [...values]);
  }
  const resolveRaw = (raw: string): string => {
    const candidate = expandUser(raw, home);
    return candidate.startsWith("/") ? pyNormPath(candidate) : pyJoin(home, candidate);
  };
  const roots: AgentRoot[] = [];
  for (const [agent, paths] of merged) {
    for (const raw of paths) roots.push(new AgentRoot(agent, resolveRaw(raw), raw));
  }
  for (const raw of opts.extra ?? []) roots.push(new AgentRoot("Custom", resolveRaw(raw), raw));
  return roots;
}

export function category(path: string, agent: string, root: string): string {
  const parts = new Set(pyParts(path).map((p) => p.toLowerCase()));
  const hit = (set: ReadonlySet<string>) => [...parts].some((p) => set.has(p));
  if (hit(CACHE_PARTS)) return "缓存/历史候选";
  if (hit(PLUGIN_PARTS)) return "插件附带候选";
  if (hit(BUILTIN_PARTS)) return "内置候选";
  const rootName = pyBasename(root).toLowerCase();
  if (
    agent === "CC Switch" ||
    agent === "Custom" ||
    rootName === "skills" ||
    rootName === "skill"
  ) {
    return "用户目录候选";
  }
  return "未分类";
}
