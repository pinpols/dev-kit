/**
 * Audit orchestration: inventory, cache lookup, engine execution, reports.
 * Port of devkit/modules/skills/audit.py.
 *
 * SQLite access stays on the orchestrating flow. Workers only run one external
 * scanner and write their own evidence/meta files; cache writes happen after
 * collection. Python's ThreadPoolExecutor becomes a small async semaphore and
 * KeyboardInterrupt becomes an AbortSignal. No terminal I/O lives here: progress
 * goes through a callback.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expandUser } from "../../core/config.ts";
import { type Database, openDatabase } from "../../core/db.ts";
import { ALL_REPORT_FORMATS, type ReportFormat } from "../../core/report.ts";
import { isoUtc, stampLocal } from "../../core/time.ts";
import {
  CacheKeyInputs,
  DEVKIT_VERSION,
  executableSha256,
  NullCache,
  pyDumps,
  ScanCache,
  sourceContextHash,
} from "./cache.ts";
import { defaultAdapters, type EngineAdapterLike, type EngineProbe } from "./engines.ts";
import { assessImpact } from "./impact.ts";
import { type AgentRoot, type Asset, discoverAssets, loadRoots } from "./inventory.ts";
import {
  AuditRun,
  Completeness,
  EngineResult,
  SkillAudit,
  type SkillAudit as SkillAuditT,
  statusFailed,
  TaskStatus,
} from "./models.ts";
import { isOsError, sortedUnique } from "./pyutil.ts";
import { createRunDir, writeReports } from "./report.ts";
import { ReviewStore } from "./review.ts";
import { type RunFn, runProcess } from "./runner.ts";
import { assessSource } from "./source.ts";

export type ProgressFn = (event: string, data: Record<string, unknown>) => void;

export interface ScanOptions {
  output_dir: string;
  /** Report formats to emit (`[]` skips writing report files to disk). */
  report_formats?: readonly ReportFormat[];
  db_path: string | null;
  cache_evidence_dir: string;
  extra: string[];
  jobs: number;
  timeout: number;
  no_cache: boolean;
  refresh: boolean;
  cache_ttl_days: number;
  engines: string[];
  inventory_only: boolean;
  open_report: boolean;
  limit: number | null;
  roots: AgentRoot[] | null;
  no_open: boolean;
  busy_timeout_ms: number;
  full: boolean;
}

/** ScanOptions(...) with __post_init__ normalisation. */
export function scanOptions(init: Partial<ScanOptions> = {}): ScanOptions {
  const o: ScanOptions = {
    output_dir: "~/Downloads",
    db_path: "~/.local/share/devkit/devkit.db",
    cache_evidence_dir: "~/.cache/devkit/skills-evidence",
    extra: [],
    jobs: 4,
    timeout: 180,
    no_cache: false,
    refresh: false,
    cache_ttl_days: 7,
    engines: ["cisco", "nvidia"],
    inventory_only: false,
    open_report: true,
    limit: null,
    roots: null,
    no_open: false,
    busy_timeout_ms: 5000,
    full: false,
    ...init,
  };
  o.output_dir = expandUser(o.output_dir);
  if (o.db_path !== null && o.db_path !== undefined) o.db_path = expandUser(o.db_path);
  o.cache_evidence_dir = expandUser(o.cache_evidence_dir);
  o.jobs = Math.max(1, Math.min(32, Math.trunc(Number(o.jobs))));
  o.timeout = Math.max(1, Math.trunc(Number(o.timeout)));
  o.cache_ttl_days = Math.max(1, Math.trunc(Number(o.cache_ttl_days)));
  return o;
}

const utcnow = (): string => isoUtc();

function runId(): string {
  return `run-${stampLocal(new Date())}-${randomBytes(3).toString("hex")}`;
}

const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

function writeMeta(path: string, data: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, pyDumps(data, { indent: 2 }), "utf8");
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

function recordAssets(
  db: Database,
  assets: Asset[],
  seenAt: string,
  sourceStatuses: Record<string, string> = {},
): void {
  db.transaction(() => {
    for (const asset of assets) {
      db.run(
        "INSERT OR REPLACE INTO skill_assets(" +
          "asset_id, canonical_path, display_name, content_hash, fingerprint_status," +
          "source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
        [
          asset.asset_id,
          asset.canonical_path,
          asset.name,
          asset.content_hash,
          asset.fingerprint_status,
          sourceStatuses[asset.asset_id] ?? "UNKNOWN",
          seenAt,
        ],
      );
      db.run("DELETE FROM skill_sources WHERE asset_id = ?", [asset.asset_id]);
      let sources: Record<string, string>[] = asset.sources;
      if (!sources.length) {
        const agents = asset.agents.length ? asset.agents : ["Unknown"];
        sources = [];
        for (const alias of sortedUnique([...asset.aliases, ...asset.copies])) {
          for (const agent of agents) {
            sources.push({
              agent,
              alias,
              category: asset.categories.join(",") || "未分类",
            });
          }
        }
      }
      for (const source of sources) {
        db.run(
          "INSERT OR REPLACE INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at)" +
            " VALUES(?,?,?,?,?)",
          [
            asset.asset_id,
            source.agent || "Unknown",
            source.alias || asset.canonical_path,
            source.category || "未分类",
            seenAt,
          ],
        );
      }
    }
  });
}

function recordRunStart(db: Database, id: string, scope: string, startedAt: string): void {
  db.transaction(() => {
    db.run(
      "INSERT OR REPLACE INTO runs(run_id, module, scope, status, started_at) VALUES(?,?,?,?,?)",
      [id, "skills", scope, "running", startedAt],
    );
  });
}

function recordRunEnd(
  db: Database,
  id: string,
  status: string,
  finishedAt: string,
  reportPath: string,
  summary: Record<string, unknown>,
): void {
  db.transaction(() => {
    db.run(
      "UPDATE runs SET status=?, finished_at=?, report_path=?, summary_json=? WHERE run_id=?",
      [status, finishedAt, reportPath, pyDumps(summary), id],
    );
  });
}

function recordTask(
  db: Database,
  id: string,
  asset: Asset,
  result: EngineResult,
  resultPath: string,
  createdAt: string,
): void {
  try {
    db.transaction(() => {
      db.run(
        "INSERT OR REPLACE INTO scan_tasks(" +
          "run_id, task_id, asset_id, engine, status, risk_level, completeness," +
          "elapsed_ms, cache_hit, exit_code, result_path, error, created_at)" +
          " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [
          id,
          `${asset.asset_id}:${result.engine}`,
          asset.asset_id,
          result.engine,
          result.status,
          result.riskLevel,
          result.completeness,
          result.elapsed_ms,
          result.cache_hit ? 1 : 0,
          result.exit_code,
          resultPath,
          result.error,
          createdAt,
        ],
      );
    });
  } catch {
    /* best effort, like Python */
  }
}

export function recordFindings(
  db: Database,
  id: string,
  asset: Asset,
  result: EngineResult,
  createdAt: string,
): void {
  const rows: unknown[][] = [];
  for (const finding of [...result.findings, ...result.suppressed]) {
    if (!finding.fingerprint) continue;
    rows.push([
      id,
      asset.asset_id,
      result.engine,
      finding.rule_id,
      finding.fingerprint,
      finding.normalizedSeverity,
      finding.disposition,
      finding.review_status,
      finding.title,
      finding.file,
      finding.line,
      finding.content_hash,
      result.engine_version,
      result.rules_fingerprint,
      result.evidence_path,
      pyDumps(finding.toDict()),
      createdAt,
    ]);
  }
  if (!rows.length) return;
  try {
    db.transaction(() => {
      for (const row of rows) {
        db.run(
          "INSERT OR REPLACE INTO skill_findings(" +
            "run_id, asset_id, engine, rule_id, finding_fingerprint, severity," +
            "disposition, review_status, title, file, line, content_hash," +
            "engine_version, rules_fingerprint, evidence_path, raw_json, created_at)" +
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          row,
        );
      }
    });
  } catch {
    /* best effort, like Python */
  }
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

class CacheCopyError extends Error {}

function copyEvidence(source: string, target: string): string {
  mkdirSync(dirname(target), { recursive: true });
  const data = readFileSync(source);
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, data);
  chmodSync(tmp, 0o600);
  renameSync(tmp, target);
  return sha256(data);
}

function findingsFingerprint(result: EngineResult, contentHash: string | null): void {
  for (const finding of [...result.findings, ...result.suppressed]) {
    finding.ensureFingerprint(contentHash);
  }
}

interface WorkerArgs {
  adapter: EngineAdapterLike;
  asset: Asset;
  engine: string;
  artifact: string;
  metaPath: string;
  probe: EngineProbe;
  timeout: number;
  runDir: string;
  runFn: RunFn;
  signal?: AbortSignal;
}

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

async function worker(w: WorkerArgs): Promise<EngineResult> {
  const { adapter, asset, engine, artifact, metaPath, probe, timeout } = w;
  let argv: string[] = [];
  try {
    argv = adapter.buildArgv(asset.canonical_path, artifact);
  } catch (exc) {
    const message = String((exc as Error)?.message ?? exc);
    return new EngineResult({
      engine: adapter.engine,
      display_name: adapter.display_name,
      status: TaskStatus.MISSING_ENGINE,
      completeness: Completeness.FAILED,
      completeness_detail: message,
      error: message,
    });
  }
  mkdirSync(dirname(artifact), { recursive: true });
  const proc = await w.runFn(argv, { timeout, cwd: w.runDir, signal: w.signal });
  if (proc.timed_out) {
    const result = new EngineResult({
      engine: adapter.engine,
      display_name: adapter.display_name,
      engine_version: probe.version,
      rules_fingerprint: probe.rules_fingerprint,
      status: TaskStatus.TIMEOUT,
      exit_code: null,
      elapsed_ms: proc.elapsed_ms,
      completeness: Completeness.FAILED,
      completeness_detail: `扫描超时（>${timeout}s）`,
      error: `timeout after ${timeout}s`,
      command: argv,
      scan_depth: adapter.describeDepth(),
    });
    writeMeta(metaPath, {
      engine,
      argv,
      exit_code: null,
      timed_out: true,
      elapsed_ms: proc.elapsed_ms,
      stderr_bytes: proc.stderr.length,
    });
    return result;
  }
  if (proc.error && proc.exit_code === null) {
    const result = new EngineResult({
      engine: adapter.engine,
      display_name: adapter.display_name,
      engine_version: probe.version,
      rules_fingerprint: probe.rules_fingerprint,
      status: TaskStatus.EXIT_ERROR,
      exit_code: null,
      elapsed_ms: proc.elapsed_ms,
      completeness: Completeness.FAILED,
      completeness_detail: proc.error,
      error: proc.error,
      command: argv,
      scan_depth: adapter.describeDepth(),
    });
    writeMeta(metaPath, {
      engine,
      argv,
      exit_code: null,
      error: proc.error,
      elapsed_ms: proc.elapsed_ms,
      stderr_bytes: proc.stderr.length,
    });
    return result;
  }
  if (!isFile(artifact)) {
    const message = `scanner did not produce a JSON artifact (exit=${proc.exit_code === null ? "None" : proc.exit_code})`;
    const result = new EngineResult({
      engine: adapter.engine,
      display_name: adapter.display_name,
      engine_version: probe.version,
      rules_fingerprint: probe.rules_fingerprint,
      status: TaskStatus.EXIT_ERROR,
      exit_code: proc.exit_code,
      elapsed_ms: proc.elapsed_ms,
      completeness: Completeness.FAILED,
      completeness_detail: message,
      error: message,
      command: argv,
      scan_depth: adapter.describeDepth(),
    });
    writeMeta(metaPath, {
      engine,
      argv,
      exit_code: proc.exit_code,
      elapsed_ms: proc.elapsed_ms,
      stderr_bytes: proc.stderr.length,
    });
    return result;
  }
  let raw: Uint8Array;
  let readError = "";
  try {
    raw = readFileSync(artifact);
  } catch (exc) {
    raw = new Uint8Array();
    readError = String((exc as Error)?.message ?? exc);
  }
  const evidenceSha = sha256(raw);
  const result = adapter.parse(raw, proc.exit_code, {
    engine_version: probe.version,
    rules_fingerprint: probe.rules_fingerprint,
    evidence_path: artifact,
    evidence_sha256: evidenceSha,
    command: argv,
    scan_depth: adapter.describeDepth(),
    content_hash: asset.content_hash,
    stderr: proc.stderr.length ? "[omitted]" : "",
  });
  result.elapsed_ms = proc.elapsed_ms;
  result.exit_code = proc.exit_code;
  if (readError) {
    result.status = TaskStatus.EXIT_ERROR;
    result.completeness = Completeness.FAILED;
    result.error = `cannot read artifact: ${readError}`;
  }
  findingsFingerprint(result, asset.content_hash);
  writeMeta(metaPath, {
    engine,
    argv,
    exit_code: proc.exit_code,
    elapsed_ms: proc.elapsed_ms,
    evidence_sha256: evidenceSha,
    engine_version: probe.version,
    rules_fingerprint: probe.rules_fingerprint,
    stderr_bytes: proc.stderr.length,
    stdout_bytes: proc.stdout.length,
    status: result.status,
    completeness: result.completeness,
  });
  return result;
}

export interface RunAuditExtras {
  progress?: ProgressFn | null;
  runFn?: RunFn | null;
  adapters?: Record<string, EngineAdapterLike> | null;
  signal?: AbortSignal;
}

export async function runAudit(
  options: ScanOptions,
  extras: RunAuditExtras = {},
): Promise<AuditRun> {
  const db = options.db_path
    ? openDatabase(options.db_path, { busyTimeoutMs: options.busy_timeout_ms })
    : null;
  try {
    return await execute(options, db, extras);
  } finally {
    db?.close();
  }
}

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

type Key = string;
const taskKey = (assetId: string, engine: string): Key => `${assetId}\u0000${engine}`;

async function execute(
  options: ScanOptions,
  db: Database | null,
  extras: RunAuditExtras,
): Promise<AuditRun> {
  const runFn: RunFn = extras.runFn ?? runProcess;
  const adapters = extras.adapters ?? null;
  const signal = extras.signal;
  const started = utcnow();
  const id = runId();
  const formats = options.report_formats ?? ALL_REPORT_FORMATS;
  const emitReports = formats.length > 0;
  const scratchDir = emitReports ? null : mkdtempSync(join(tmpdir(), "devkit-scan-"));
  const runDir = emitReports ? createRunDir(options.output_dir) : (scratchDir as string);
  if (scratchDir) {
    mkdirSync(join(scratchDir, "artifacts", "raw"), { recursive: true });
    mkdirSync(join(scratchDir, "artifacts", "meta"), { recursive: true });
  }
  try {
    return await executeAuditBody(options, db, extras, {
      runFn,
      adapters,
      signal,
      started,
      id,
      formats,
      emitReports,
      runDir,
    });
  } finally {
    if (scratchDir) {
      try {
        rmSync(scratchDir, { recursive: true, force: true });
      } catch {}
    }
  }
}

async function executeAuditBody(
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

  if (options.inventory_only) {
    const skills = assets.map(
      (asset) =>
        new SkillAudit({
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
          engines: {},
        }),
    );
    const run = new AuditRun({
      run_id: id,
      started_at: started,
      finished_at: utcnow(),
      scope,
      skills,
      engine_versions: engineVersions,
      rules_fingerprints: rulesFingerprints,
      cache_enabled: false,
      inventory_only: true,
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
          },
        ]),
      ),
      options: {
        jobs: options.jobs,
        timeout: options.timeout,
        full: options.full,
        inventory_only: true,
        devkit_version: DEVKIT_VERSION,
      },
    });
    if (emitReports) writeReports(run, runDir, formats);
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
  if (emitReports) writeReports(run, runDir, formats);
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
