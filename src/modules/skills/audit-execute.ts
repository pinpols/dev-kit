/**
 * Scan execution body: discovery, cache, engine collection, DB records and
 * final report. Extracted from audit.ts; `audit.ts` keeps options and the
 * public `runAudit` entrypoint so callers and tests keep one import path.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "../../core/db.ts";
import type { ReportFormat } from "../../core/report.ts";
import { isoUtc } from "../../core/time.ts";
import type { RunAuditExtras, ScanOptions } from "./audit.ts";
import { collectEngineResults, taskKey } from "./audit-engines.ts";
import { buildInventoryRun } from "./audit-inventory.ts";
import {
  recordAssets,
  recordFindings,
  recordRunEnd,
  recordRunStart,
  recordTask,
} from "./audit-record.ts";
import { isFile } from "./audit-worker.ts";
import { DEVKIT_VERSION, NullCache, ScanCache } from "./cache.ts";
import { defaultAdapters, type EngineAdapterLike, type EngineProbe } from "./engines.ts";
import { assessImpact } from "./impact.ts";
import { discoverAssets, loadRoots } from "./inventory.ts";
import {
  AuditRun,
  Completeness,
  type EngineResult,
  SkillAudit,
  type SkillAudit as SkillAuditT,
  statusFailed,
  TaskStatus,
} from "./models.ts";
import { isOsError } from "./pyutil.ts";
import { writeReports } from "./report.ts";
import { ReviewStore } from "./review.ts";
import type { RunFn } from "./runner.ts";
import { assessSource } from "./source.ts";

const utcnow = (): string => isoUtc();

export interface AuditBodyContext {
  runFn: RunFn;
  adapters: Record<string, EngineAdapterLike> | null;
  signal: AbortSignal | undefined;
  started: string;
  id: string;
  formats: readonly ReportFormat[];
  emitReports: boolean;
  runDir: string;
}

export async function executeAuditBody(
  options: ScanOptions,
  db: Database | null,
  extras: RunAuditExtras,
  ctx: {
    runFn: RunFn;
    adapters: Record<string, EngineAdapterLike> | null;
    signal: AbortSignal | undefined;
    started: string;
    id: string;
    formats: readonly ReportFormat[];
    emitReports: boolean;
    runDir: string;
  },
): Promise<AuditRun> {
  const { runFn, adapters, signal, started, id, formats, emitReports, runDir } = ctx;
  const progress = extras.progress ?? null;
  const cache =
    options.no_cache || db === null
      ? new NullCache()
      : new ScanCache(db, {
          ttlDays: options.cache_ttl_days,
          evidenceDir: options.cache_evidence_dir,
        });
  if (options.cache_evidence_dir && !options.inventory_only && cache.enabled) {
    try {
      const existed = existsSync(options.cache_evidence_dir);
      mkdirSync(options.cache_evidence_dir, { recursive: true });
      if (!existed) chmodSync(options.cache_evidence_dir, 0o700);
    } catch {
      /* OSError ignored */
    }
  }

  const roots = options.roots?.length ? options.roots : loadRoots({ extra: options.extra });
  let [assets, coverage] = discoverAssets(roots, {
    full: options.full,
    excludePaths: [runDir],
  });
  if (options.limit !== null && options.limit !== undefined) {
    assets = assets.slice(0, Math.max(0, Math.trunc(Number(options.limit))));
  }
  const sourceAssessments = new Map(assets.map((a) => [a.asset_id, assessSource(a, roots)]));
  const scope = `${roots.length} roots / ${assets.length} content-unique skills`;
  if (db !== null) {
    recordAssets(
      db,
      assets,
      started,
      Object.fromEntries(
        [...sourceAssessments].map(([assetId, assessment]) => [assetId, assessment.status]),
      ),
    );
    recordRunStart(db, id, scope, started);
  }

  const known = adapters && Object.keys(adapters).length ? adapters : null;
  const available = known ?? defaultAdapters(options.engines);
  const selected = options.engines.filter((name) => name in available);
  let adapterMap: Record<string, EngineAdapterLike> =
    known ?? (defaultAdapters(selected) as Record<string, EngineAdapterLike>);
  const filtered: Record<string, EngineAdapterLike> = {};
  for (const name of selected) if (name in adapterMap) filtered[name] = adapterMap[name]!;
  adapterMap = filtered;

  const probes: Record<string, EngineProbe> = {};
  if (!options.inventory_only) {
    for (const [name, adapter] of Object.entries(adapterMap)) probes[name] = await adapter.probe();
  }
  const engineVersions = Object.fromEntries(Object.entries(probes).map(([n, p]) => [n, p.version]));
  const rulesFingerprints = Object.fromEntries(
    Object.entries(probes).map(([n, p]) => [n, p.rules_fingerprint]),
  );
  const coverageDicts = coverage.map((entry) => ({ ...entry }));
  const totalCopies = assets.reduce((sum, a) => sum + Math.max(1, a.copies.length), 0);
  progress?.("stage", {
    stage: "discover",
    status: "done",
    detail: `${totalCopies} 个目录`,
  });
  progress?.("stage", {
    stage: "dedup",
    status: "done",
    detail: `${assets.length} 个独立资产`,
  });

  if (options.inventory_only) {
    progress?.("stage", { stage: "cache", status: "skipped", detail: "仅盘点跳过" });
    progress?.("stage", {
      stage: "scan",
      status: "skipped",
      detail: "仅盘点跳过",
      engines: selected,
    });
    const run = buildInventoryRun({
      options,
      id,
      started,
      finishedAt: utcnow(),
      scope,
      assets,
      sourceAssessments,
      coverageDicts,
      engineVersions,
      rulesFingerprints,
      probes,
    });
    progress?.("stage", { stage: "summarize", status: "done" });
    if (emitReports) {
      progress?.("stage", { stage: "report", status: "active", detail: formats.join("/") });
      writeReports(run, runDir, formats);
      progress?.("stage", { stage: "report", status: "done", detail: formats.join("/") });
    } else {
      progress?.("stage", { stage: "report", status: "done", detail: "跳过" });
    }
    if (db !== null) {
      recordRunEnd(
        db,
        id,
        "ok",
        run.finished_at || utcnow(),
        run.report_path,
        run.toDict().summary,
      );
    }
    progress?.("finish", { run });
    return run;
  }

  const totalTasks = assets.length * Object.keys(adapterMap).length;
  progress?.("start", {
    total_tasks: totalTasks,
    skills: assets.length,
    engines: engineVersions,
    cache_enabled: cache.enabled,
  });

  const { results, cacheInputs, interrupted, assetMap } = await collectEngineResults({
    assets,
    adapterMap,
    probes,
    cache,
    options,
    runFn,
    signal,
    progress,
    runDir,
  });

  // Cache writes and DB task rows happen after collection.
  for (const [k, result] of results) {
    const assetId = k.split("\u0000")[0] as string;
    const engine = k.slice(assetId.length + 1);
    const asset = assetMap.get(assetId);
    if (asset === undefined) continue;
    if (
      !result.cache_hit &&
      result.status === TaskStatus.OK &&
      result.completeness === Completeness.COMPLETE
    ) {
      const keyCtx = cacheInputs.get(taskKey(assetId, engine));
      if (keyCtx && cache.enabled && !options.no_cache) {
        const [key, contextHash] = keyCtx;
        if (isFile(result.evidence_path)) {
          const cachedEvidence = join(options.cache_evidence_dir, `${key}.json`);
          try {
            // A refresh may change timestamps and evidence even for the same key.
            const temporary = join(
              options.cache_evidence_dir,
              `${key}.${randomBytes(8).toString("hex")}.tmp`,
            );
            writeFileSync(temporary, readFileSync(result.evidence_path), {
              flag: "wx",
              mode: 0o600,
            });
            chmodSync(temporary, 0o600);
            renameSync(temporary, cachedEvidence);
            cache.put(key, result, {
              evidencePath: cachedEvidence,
              evidenceSha256: result.evidence_sha256,
              engineVersion: result.engine_version,
              rulesFingerprint: result.rules_fingerprint,
              contentHash: asset.content_hash || "",
              contextHash,
            });
          } catch (exc) {
            if (!isOsError(exc)) throw exc;
          }
        }
      }
    }
    if (db !== null) {
      const recordedAt = utcnow();
      recordTask(db, id, asset, result, result.evidence_path, recordedAt);
      recordFindings(db, id, asset, result, recordedAt);
    }
  }

  progress?.("stage", { stage: "summarize", status: "active" });
  const reviewStore = new ReviewStore(db);
  const reviews = reviewStore.load();
  const skills: SkillAuditT[] = [];
  for (const asset of assets) {
    const skillEngines: Record<string, EngineResult> = {};
    for (const engine of Object.keys(adapterMap)) {
      const r = results.get(taskKey(asset.asset_id, engine));
      if (r !== undefined) skillEngines[engine] = r;
    }
    const skill = new SkillAudit({
      asset_id: asset.asset_id,
      name: asset.name,
      path: asset.canonical_path,
      content_hash: asset.content_hash,
      agents: asset.agents,
      aliases: asset.aliases,
      categories: asset.categories,
      copies: asset.copies,
      source: sourceAssessments.get(asset.asset_id)!,
      impact: assessImpact(asset),
      engines: skillEngines,
    });
    for (const engine of Object.values(skillEngines)) {
      if (statusFailed(engine.status)) {
        skill.incomplete_reasons.push(`${engine.engine}: ${engine.status} ${engine.error}`.trim());
      } else if (engine.completeness !== Completeness.COMPLETE) {
        skill.incomplete_reasons.push(
          `${engine.engine}: ${engine.completeness} ${engine.completeness_detail}`.trim(),
        );
      }
    }
    reviewStore.apply(skill, reviews);
    skills.push(skill);
  }

  const run = new AuditRun({
    run_id: id,
    started_at: started,
    finished_at: utcnow(),
    scope,
    skills,
    engine_versions: engineVersions,
    rules_fingerprints: rulesFingerprints,
    cache_enabled: cache.enabled,
    cache_hits: cache.hits,
    interrupted,
    coverage: coverageDicts,
    engine_probes: Object.fromEntries(
      Object.entries(probes).map(([name, probe]) => [
        name,
        {
          installed: probe.installed,
          version: probe.version,
          executable: probe.executable,
          rules_fingerprint: probe.rules_fingerprint,
          error: probe.error,
          depth: probe.depth,
        },
      ]),
    ),
    options: {
      jobs: options.jobs,
      timeout: options.timeout,
      full: options.full,
      inventory_only: false,
      devkit_version: DEVKIT_VERSION,
    },
  });
  progress?.("stage", { stage: "summarize", status: "done" });
  if (emitReports) {
    progress?.("stage", { stage: "report", status: "active", detail: formats.join("/") });
    writeReports(run, runDir, formats);
    progress?.("stage", { stage: "report", status: "done", detail: formats.join("/") });
  } else {
    progress?.("stage", { stage: "report", status: "done", detail: "跳过" });
  }
  if (db !== null) {
    const status = interrupted ? "interrupted" : run.exitCode === 3 ? "incomplete" : "ok";
    recordRunEnd(
      db,
      id,
      status,
      run.finished_at || utcnow(),
      run.report_path,
      run.toDict().summary,
    );
  }
  progress?.("finish", { run });
  return run;
}
