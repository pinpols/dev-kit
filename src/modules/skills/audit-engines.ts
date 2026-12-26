/**
 * Engine-result collection: cache lookup, external worker fan-out and explicit
 * incomplete placeholders. Extracted from audit.ts so the orchestration file
 * stays readable and the collection rules can be reviewed on their own.
 *
 * No terminal I/O and no report writing: callers pass a progress callback.
 */
import { join } from "node:path";
import type { ProgressFn, ScanOptions } from "./audit.ts";
import { CacheCopyError, copyEvidence, worker, writeMeta } from "./audit-worker.ts";
import {
  CacheKeyInputs,
  executableSha256,
  type NullCache,
  type ScanCache,
  sourceContextHash,
} from "./cache.ts";
import type { EngineAdapterLike, EngineProbe } from "./engines.ts";
import { type Asset, fingerprintTree } from "./inventory.ts";
import { Completeness, EngineResult, TaskStatus } from "./models.ts";
import { isOsError } from "./pyutil.ts";
import type { RunFn } from "./runner.ts";

type Key = string;
const taskKey = (assetId: string, engine: string): Key => `${assetId}\u0000${engine}`;

/** Run `fn` over `items` with at most `limit` in flight. */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await fn(item);
    }
  });
  await Promise.all(lanes);
}

function missingEngineResult(adapter: EngineAdapterLike, probeError: string): EngineResult {
  return new EngineResult({
    engine: adapter.engine,
    display_name: adapter.display_name,
    status: TaskStatus.MISSING_ENGINE,
    completeness: Completeness.FAILED,
    completeness_detail: probeError || "scanner is not installed",
    error: probeError || "scanner is not installed",
    scan_depth: adapter.describeDepth(),
  });
}

export interface EngineCollection {
  /** All results keyed by `assetId\0engine`. */
  results: Map<Key, EngineResult>;
  /** Cache key + source context for results that may be cached after collection. */
  cacheInputs: Map<Key, [string, string]>;
  interrupted: boolean;
  assetMap: Map<string, Asset>;
}

export interface EngineCollectionContext {
  assets: Asset[];
  adapterMap: Record<string, EngineAdapterLike>;
  probes: Record<string, EngineProbe>;
  cache: ScanCache | NullCache;
  options: ScanOptions;
  runFn: RunFn;
  signal: AbortSignal | undefined;
  progress: ProgressFn | null;
  runDir: string;
}

export async function collectEngineResults(
  ctx: EngineCollectionContext,
): Promise<EngineCollection> {
  const { assets, adapterMap, probes, cache, options, runFn, signal, progress, runDir } = ctx;
  const assetMap = new Map(assets.map((a) => [a.asset_id, a]));
  const results = new Map<Key, EngineResult>();
  const pending: [Asset, string, string, string, string][] = []; // asset, engine, key, artifact, meta
  const cacheInputs = new Map<Key, [string, string]>();

  for (const asset of assets) {
    const contextHash = sourceContextHash(asset);
    for (const [engine, adapter] of Object.entries(adapterMap)) {
      const probe = probes[engine]!;
      const artifact = join(runDir, "artifacts", "raw", asset.asset_id, `${engine}.json`);
      const metaPath = join(runDir, "artifacts", "meta", asset.asset_id, `${engine}.meta.json`);
      if (!probe.installed) {
        results.set(taskKey(asset.asset_id, engine), missingEngineResult(adapter, probe.error));
        continue;
      }
      let key = "";
      if (
        asset.content_hash &&
        cache.enabled &&
        probe.version !== "UNKNOWN" &&
        probe.rules_fingerprint !== "UNKNOWN"
      ) {
        const inputs = new CacheKeyInputs({
          engine,
          engine_version: probe.version,
          executable_sha256: executableSha256(probe.executable),
          rules_fingerprint: probe.rules_fingerprint,
          argv: adapter.cacheArgv(),
          scan_depth: adapter.describeDepth(),
          content_hash: asset.content_hash,
          canonical_path: asset.canonical_path,
          source_context_hash: contextHash,
          timeout_seconds: options.timeout,
        });
        key = inputs.key();
        cacheInputs.set(taskKey(asset.asset_id, engine), [key, contextHash]);
      }
      const cached = options.refresh || options.no_cache || !key ? null : cache.get(key);
      if (cached !== null) {
        try {
          const digest = copyEvidence(cached.evidence_path, artifact);
          if (digest !== cached.evidence_sha256) {
            throw new CacheCopyError("cache evidence changed during copy");
          }
          cached.evidence_path = artifact;
          cached.evidence_sha256 = digest;
          cached.cache_hit = true;
          cached.elapsed_ms = 0;
          cached.command = adapter.buildArgv(asset.canonical_path, artifact);
          results.set(taskKey(asset.asset_id, engine), cached);
          writeMeta(metaPath, {
            engine,
            cache_hit: true,
            cache_key: key,
            evidence_sha256: digest,
            argv: adapter.buildArgv(asset.canonical_path, artifact),
          });
          progress?.("engine_done", { skill: asset.name, engine, result: cached });
          continue;
        } catch (exc) {
          if (!(exc instanceof CacheCopyError) && !isOsError(exc)) throw exc;
          cache.hits -= 1;
          results.delete(taskKey(asset.asset_id, engine));
          cache.delete(key);
        }
      }
      pending.push([asset, engine, key, artifact, metaPath]);
    }
  }

  let interrupted = false;
  if (pending.length) {
    await pool(pending, options.jobs, async ([asset, engine, , artifact, metaPath]) => {
      if (signal?.aborted) {
        interrupted = true;
        return;
      }
      const adapter = adapterMap[engine]!;
      let result: EngineResult;
      try {
        result = await worker({
          adapter,
          asset,
          engine,
          artifact,
          metaPath,
          probe: probes[engine]!,
          timeout: options.timeout,
          runDir,
          runFn,
          signal,
        });
      } catch (exc) {
        // worker bug must not kill the report
        const message = `worker error: ${(exc as Error)?.message ?? exc}`;
        result = new EngineResult({
          engine,
          display_name: adapter.display_name,
          status: TaskStatus.EXIT_ERROR,
          completeness: Completeness.FAILED,
          completeness_detail: message,
          error: message,
        });
      }
      if (signal?.aborted) {
        // The interrupted result is never trusted, cached or recorded.
        interrupted = true;
        return;
      }
      results.set(taskKey(asset.asset_id, engine), result);
      progress?.("engine_done", { skill: asset.name, engine, result });
    });
  }

  // Re-verify each asset's fingerprint across all engines after collection.
  // If an asset mutated during scanning (even if reverted before another engine
  // finished), downgrade every engine result for that asset and forbid caching.
  if (!interrupted) {
    for (const asset of assets) {
      if (asset.content_hash === null || asset.fingerprint_status !== "OK") continue;
      let driftReason = "";
      for (const engine of Object.keys(adapterMap)) {
        const res = results.get(taskKey(asset.asset_id, engine));
        if (res?.completeness_detail.startsWith("asset ")) {
          driftReason = res.completeness_detail;
          break;
        }
      }
      if (!driftReason) {
        const [afterHash, afterStatus, afterErr] = fingerprintTree(asset.canonical_path);
        if (afterStatus !== "OK" || afterHash !== asset.content_hash) {
          driftReason =
            afterStatus !== "OK"
              ? `asset changed during scan (${afterStatus}${afterErr ? `: ${afterErr}` : ""})`
              : "asset content changed during scan (fingerprint mismatch)";
        }
      }
      if (!driftReason) continue;
      for (const engine of Object.keys(adapterMap)) {
        const k = taskKey(asset.asset_id, engine);
        cacheInputs.delete(k);
        const res = results.get(k);
        if (!res) continue;
        if (res.cache_hit) {
          res.cache_hit = false;
          cache.hits = Math.max(0, cache.hits - 1);
        }
        if (res.status !== TaskStatus.MISSING_ENGINE) {
          res.completeness = Completeness.FAILED;
          res.completeness_detail = driftReason;
          if (!res.error) res.error = driftReason;
        }
      }
    }
  }

  // Any task that never produced a result (interrupt/cancel) is explicitly
  // incomplete, never silently treated as clean.
  for (const asset of assets) {
    for (const [engine, adapter] of Object.entries(adapterMap)) {
      const k = taskKey(asset.asset_id, engine);
      if (!results.has(k)) {
        results.set(
          k,
          new EngineResult({
            engine,
            display_name: adapter.display_name,
            status: interrupted ? TaskStatus.INTERRUPTED : TaskStatus.EXIT_ERROR,
            completeness: Completeness.FAILED,
            completeness_detail: interrupted ? "interrupted before completion" : "no result",
            error: interrupted ? "interrupted" : "no result",
          }),
        );
      }
    }
  }

  return { results, cacheInputs, interrupted, assetMap };
}

export { taskKey };
