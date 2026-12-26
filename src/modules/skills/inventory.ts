/** Skills inventory: explicit roots, content fingerprints and categories (port of inventory.py). */
import { readdirSync, realpathSync } from "node:fs";
import { assetId, deduplicateAssets, fingerprintTree } from "./inventory-fingerprint.ts";
import {
  type AgentRoot,
  category,
  MANIFEST_NAMES,
  PRUNE_NAMES,
  RUNTIME_NAMES,
} from "./inventory-roots.ts";
import {
  cmpCodePoints,
  exists,
  isDir,
  isOsError,
  isSymlink,
  pyBasename,
  pyIsUnder,
  pyOsError,
  pyResolve,
  sortedUnique,
} from "./pyutil.ts";

export { fingerprintTree } from "./inventory-fingerprint.ts";
export {
  AgentRoot,
  BUILTIN_PARTS,
  CACHE_PARTS,
  type LoadRootsOptions,
  loadRoots,
  MANIFEST_NAMES,
  PLUGIN_PARTS,
  PRUNE_NAMES,
  RUNTIME_NAMES,
} from "./inventory-roots.ts";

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

function addSource(asset: Asset, agent: string, alias: string, cat: string): void {
  if (!asset.agents.includes(agent)) asset.agents.push(agent);
  if (!asset.aliases.includes(alias)) asset.aliases.push(alias);
  if (!asset.categories.includes(cat)) asset.categories.push(cat);
  const existsEntry = asset.sources.some(
    (s) =>
      Object.keys(s).length === 3 && s.agent === agent && s.alias === alias && s.category === cat,
  );
  if (!existsEntry) asset.sources.push({ agent, alias, category: cat });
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

  return [deduplicateAssets(assets), coverage];
}
