/**
 * Content fingerprinting and content-hash deduplication for discovered skill assets.
 */
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import type { Asset } from "./inventory.ts";
import {
  cmpCodePoints,
  isOsError,
  isSymlink,
  jsonAsciiString,
  pyOsError,
  pyRelative,
  readChunks,
  scanDir,
  sortedUnique,
} from "./pyutil.ts";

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

export function assetId(contentHash: string | null, canonical: string): string {
  const seed = contentHash || `path:${canonical}`;
  return createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 24);
}

export function mergeSources(
  left: Record<string, string>[],
  right: Record<string, string>[],
): Record<string, string>[] {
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

/** Merge content-identical copies at different paths into a single audit unit. */
export function deduplicateAssets(assets: Asset[]): Asset[] {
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
  return [...merged.values()].sort((a, b) => cmpCodePoints(a.canonical_path, b.canonical_path));
}
