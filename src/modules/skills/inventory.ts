/** Skills inventory: explicit roots, content fingerprints and categories (port of inventory.py). */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { agents as embeddedAgents } from "../../core/config.ts";
import { pyStrip } from "./models.ts";
import {
  cmpCodePoints,
  exists,
  isDir,
  isFile,
  isOsError,
  isSymlink,
  jsonAsciiString,
  pyBasename,
  pyIsUnder,
  pyJoin,
  pyNormPath,
  pyOsError,
  pyParts,
  pyRelative,
  pyResolve,
  readChunks,
  scanDir,
  sortedUnique,
} from "./pyutil.ts";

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

export interface AssetInit {
  asset_id: string;
  path: string;
  canonical_path: string;
  name: string;
  agents?: string[];
  aliases?: string[];
  categories?: string[];
  content_hash?: string | null;
  fingerprint_status?: string;
  fingerprint_error?: string;
  manifests?: string[];
  copies?: string[];
  sources?: Record<string, string>[];
}

export class Asset {
  asset_id: string;
  path: string;
  canonical_path: string;
  name: string;
  agents: string[];
  aliases: string[];
  categories: string[];
  content_hash: string | null;
  fingerprint_status: string;
  fingerprint_error: string;
  manifests: string[];
  copies: string[];
  sources: Record<string, string>[];

  constructor(init: AssetInit) {
    this.asset_id = init.asset_id;
    this.path = init.path;
    this.canonical_path = init.canonical_path;
    this.name = init.name;
    this.agents = init.agents ?? [];
    this.aliases = init.aliases ?? [];
    this.categories = init.categories ?? [];
    this.content_hash = init.content_hash ?? null;
    this.fingerprint_status = init.fingerprint_status ?? "OK";
    this.fingerprint_error = init.fingerprint_error ?? "";
    this.manifests = init.manifests ?? [];
    this.copies = init.copies ?? [];
    this.sources = init.sources ?? [];
  }
}

export class CoverageEntry {
  agent: string;
  path: string;
  status: string;
  skills: number;
  warnings: string[];

  constructor(init: {
    agent: string;
    path: string;
    status: string;
    skills?: number;
    warnings?: string[];
  }) {
    this.agent = init.agent;
    this.path = init.path;
    this.status = init.status;
    this.skills = init.skills ?? 0;
    this.warnings = init.warnings ?? [];
  }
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
  // repo config
  if (opts.configPath) sources.push(isFile(opts.configPath) ? loadToml(opts.configPath) : null);
  else sources.push(embeddedAgents as unknown as Record<string, unknown>);
  // user config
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

function category(path: string, agent: string, root: string): string {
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

/**
 * Hash relative paths, modes, sizes and full bytes.
 *
 * Returns [hash, status, error]. Any symlink or special file disables
 * deduplication and long-lived caching for this asset.
 */
export function fingerprintTree(path: string): [string | null, string, string] {
  const digest = createHash("sha256");
  const walk = (dir: string): [string | null, string, string] | null => {
    const { dirs, files } = scanDir(dir);
    dirs.sort(cmpCodePoints);
    files.sort(cmpCodePoints);
    for (const name of [...dirs, ...files]) {
      const item = `${dir === "/" ? "" : dir}/${name}`;
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(item);
      } catch (exc) {
        return [null, "ERROR", `${item}: ${pyOsError(exc, item)}`];
      }
      const rel = pyRelative(item, path);
      if (st.isSymbolicLink()) {
        return [null, "SYMLINK", `内部符号链接不参与去重/缓存: ${rel}`];
      }
      if (!(st.isDirectory() || st.isFile())) {
        return [null, "SPECIAL", `特殊文件不参与去重/缓存: ${rel}`];
      }
      digest.update(
        Buffer.concat([
          Buffer.from(
            `[${jsonAsciiString(rel)}, ${st.mode}, ${st.isFile() ? st.size : 0}]`,
            "utf8",
          ),
          Buffer.from([0]),
        ]),
      );
      if (st.isFile()) readChunks(item, (chunk) => digest.update(chunk));
    }
    for (const name of dirs) {
      const sub = `${dir === "/" ? "" : dir}/${name}`;
      // os.walk(followlinks=False) never descends into symlinked directories
      if (isSymlink(sub)) continue;
      const found = walk(sub);
      if (found) return found;
    }
    return null;
  };
  try {
    const early = walk(path);
    if (early) return early;
    return [digest.digest("hex"), "OK", ""];
  } catch (exc) {
    if (isOsError(exc)) return [null, "ERROR", pyOsError(exc, path)];
    throw exc;
  }
}

function assetId(contentHash: string | null, canonical: string): string {
  const seed = contentHash || `path:${canonical}`;
  return createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 24);
}

function addSource(asset: Asset, agent: string, alias: string, cat: string): void {
  if (!asset.agents.includes(agent)) asset.agents.push(agent);
  if (!asset.aliases.includes(alias)) asset.aliases.push(alias);
  if (!asset.categories.includes(cat)) asset.categories.push(cat);
  const exists = asset.sources.some(
    (s) =>
      Object.keys(s).length === 3 && s.agent === agent && s.alias === alias && s.category === cat,
  );
  if (!exists) asset.sources.push({ agent, alias, category: cat });
}

function mergeSources(left: Record<string, string>[], right: Record<string, string>[]) {
  const merged: Record<string, string>[] = [];
  const seen = new Set<string>();
  for (const item of [...left, ...right]) {
    const key = JSON.stringify([item.agent ?? "", item.alias ?? "", item.category ?? ""]);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ ...item });
  }
  return merged;
}

const errText = (exc: unknown, path: string): string =>
  isOsError(exc) ? pyOsError(exc, path) : String((exc as Error)?.message ?? exc);

export interface DiscoverOptions {
  full?: boolean;
  excludePaths?: string[];
}

export function discoverAssets(
  roots: AgentRoot[],
  opts: DiscoverOptions = {},
): [Asset[], CoverageEntry[]] {
  const prune: ReadonlySet<string> = opts.full
    ? new Set([...PRUNE_NAMES].filter((n) => !["cache", "caches", "history"].includes(n)))
    : PRUNE_NAMES;
  const exclude = (opts.excludePaths ?? []).map((p) => pyResolve(p));
  const coverage: CoverageEntry[] = [];
  const byCanonical = new Map<string, Asset>();
  const manifests = new Map<string, Set<string>>();

  for (const root of roots) {
    const entry = new CoverageEntry({ agent: root.agent, path: root.path, status: "OK" });
    coverage.push(entry);
    let realRoot: string;
    try {
      if (!exists(root.path)) {
        entry.status = "MISSING";
        continue;
      }
      realRoot = realpathSync(root.path);
    } catch (exc) {
      entry.status = "ERROR";
      entry.warnings.push(errText(exc, root.path));
      continue;
    }
    if (!isDir(realRoot)) {
      entry.status = "ERROR";
      entry.warnings.push("不是目录");
      continue;
    }

    const seenDirs = new Set<string>();
    const stack: string[] = [realRoot];
    const found = new Set<string>();
    while (stack.length) {
      const current = stack.pop() as string;
      let realCurrent: string;
      try {
        realCurrent = realpathSync(current);
      } catch (exc) {
        entry.warnings.push(`${current}: ${errText(exc, current)}`);
        continue;
      }
      if (seenDirs.has(realCurrent)) continue;
      seenDirs.add(realCurrent);
      if (exclude.some((p) => pyIsUnder(realCurrent, p))) continue;
      let children: string[];
      try {
        children = readdirSync(realCurrent);
      } catch (exc) {
        entry.warnings.push(`${current}: ${errText(exc, realCurrent)}`);
        continue;
      }
      for (const name of children) {
        const child = `${realCurrent === "/" ? "" : realCurrent}/${name}`;
        try {
          if (RUNTIME_NAMES.has(name)) continue;
          const link = isSymlink(child);
          if (link && !exists(child)) {
            entry.warnings.push(`失效链接 ${child}`);
            continue;
          }
          if (link && isDir(child)) {
            // Do not traverse symlinked directories. A symlinked skill root
            // is resolved above; nested links are risky.
            entry.warnings.push(`未跟随符号链接目录 ${child}`);
            continue;
          }
          if (isDir(child)) {
            if (!prune.has(name.toLowerCase())) stack.push(child);
            continue;
          }
          if (name.toLowerCase() === "skill.md") {
            const parent = realCurrent;
            const canonical = realpathSync(parent);
            found.add(canonical);
            let item = byCanonical.get(canonical);
            if (item === undefined) {
              item = new Asset({
                asset_id: "",
                path: parent,
                canonical_path: canonical,
                name: pyBasename(parent),
              });
              byCanonical.set(canonical, item);
            }
            addSource(item, root.agent, parent, category(parent, root.agent, root.path));
          } else if (MANIFEST_NAMES.has(name.toLowerCase())) {
            const key = realpathSync(child);
            const set = manifests.get(key) ?? new Set<string>();
            manifests.set(key, set);
            set.add(root.agent);
          }
        } catch (exc) {
          if (!isOsError(exc)) throw exc;
          entry.warnings.push(`${child}: ${errText(exc, child)}`);
        }
      }
    }
    entry.skills = found.size;
    if (entry.warnings.length) entry.status = "PARTIAL";
    else if (found.size === 0) entry.status = "EMPTY";
  }

  const assets = [...byCanonical.values()];
  for (const asset of assets) {
    const [digest, status, error] = fingerprintTree(asset.canonical_path);
    asset.content_hash = digest;
    asset.fingerprint_status = status;
    asset.fingerprint_error = error;
    asset.asset_id = assetId(digest, asset.canonical_path);
    asset.agents = sortedUnique(asset.agents);
    asset.aliases = sortedUnique(asset.aliases);
    asset.categories = sortedUnique(asset.categories);
    asset.manifests = [...manifests.keys()]
      .filter((p) => pyIsUnder(p, asset.canonical_path))
      .sort(cmpCodePoints);
    asset.copies = [asset.canonical_path];
  }

  // Content-identical copies at different paths are one audit unit. All paths
  // stay in aliases/copies and all agents stay in the impact set.
  const merged = new Map<string, Asset>();
  for (const asset of assets) {
    const key = asset.content_hash
      ? `content:${asset.content_hash}`
      : `path:${asset.canonical_path}`;
    const existing = merged.get(key);
    if (existing === undefined) {
      merged.set(key, asset);
      continue;
    }
    existing.agents = sortedUnique([...existing.agents, ...asset.agents]);
    existing.aliases = sortedUnique([...existing.aliases, ...asset.aliases]);
    existing.categories = sortedUnique([...existing.categories, ...asset.categories]);
    existing.copies = sortedUnique([...existing.copies, ...asset.copies]);
    existing.manifests = sortedUnique([...existing.manifests, ...asset.manifests]);
    existing.sources = mergeSources(existing.sources, asset.sources);
    if (cmpCodePoints(asset.canonical_path, existing.canonical_path) < 0) {
      const previous = existing.canonical_path;
      existing.canonical_path = asset.canonical_path;
      existing.path = asset.path;
      existing.name = asset.name;
      // keep the representative path discoverable in the copies list
      existing.copies = sortedUnique([...existing.copies, previous]);
    }
  }
  const out = [...merged.values()].sort((a, b) =>
    cmpCodePoints(a.canonical_path, b.canonical_path),
  );
  return [out, coverage];
}
