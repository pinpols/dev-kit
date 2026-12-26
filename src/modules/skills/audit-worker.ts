/**
 * Single-scanner worker and evidence helpers.
 *
 * Extracted from audit.ts: orchestration (DB, cache, reports) and scan
 * scheduling stay separate so each can change without touching the other.
 * Workers only run one external scanner and write their own evidence/meta
 * files. No terminal I/O lives here.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pyDumps } from "./cache.ts";
import type { EngineAdapterLike, EngineProbe } from "./engines.ts";
import { type Asset, fingerprintTree } from "./inventory.ts";
import { Completeness, EngineResult, TaskStatus } from "./models.ts";
import type { RunFn } from "./runner.ts";

const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

export function writeMeta(path: string, data: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, pyDumps(data, { indent: 2 }), "utf8");
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export class CacheCopyError extends Error {}

export function copyEvidence(source: string, target: string): string {
  mkdirSync(dirname(target), { recursive: true });
  const data = readFileSync(source);
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, data);
  chmodSync(tmp, 0o600);
  renameSync(tmp, target);
  return sha256(data);
}

function normalizeSnapshotFindingPaths(result: EngineResult, scanPath: string): void {
  const roots = new Set<string>([resolve(scanPath)]);
  try {
    roots.add(realpathSync(scanPath));
  } catch {}
  const prefixes = [...roots].map((r) => ({
    root: r,
    prefix: r.endsWith(sep) ? r : `${r}${sep}`,
  }));
  for (const finding of [...result.findings, ...result.suppressed]) {
    if (!finding.file || !isAbsolute(finding.file)) continue;
    const candidates = [resolve(finding.file)];
    try {
      candidates.push(realpathSync(finding.file));
    } catch {}
    for (const candidate of candidates) {
      let matched = false;
      for (const { root, prefix } of prefixes) {
        if (candidate === root) {
          finding.file = ".";
          matched = true;
          break;
        }
        if (candidate.startsWith(prefix)) {
          finding.file = relative(root, candidate).split("\\").join("/");
          matched = true;
          break;
        }
      }
      if (matched) break;
    }
  }
}

function findingsFingerprint(result: EngineResult, contentHash: string | null): void {
  for (const finding of [...result.findings, ...result.suppressed]) {
    finding.ensureFingerprint(contentHash);
  }
}

export interface WorkerArgs {
  adapter: EngineAdapterLike;
  asset: Asset;
  /** Optional verified immutable snapshot directory for the external scanner to read. */
  scanPath?: string;
  engine: string;
  artifact: string;
  metaPath: string;
  probe: EngineProbe;
  timeout: number;
  runDir: string;
  runFn: RunFn;
  signal?: AbortSignal;
}

export const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

export async function worker(w: WorkerArgs): Promise<EngineResult> {
  const { adapter, asset, engine, artifact, metaPath, probe, timeout } = w;
  const targetPath = w.scanPath ?? asset.canonical_path;
  let argv: string[] = [];
  let displayArgv: string[] = [];
  try {
    argv = adapter.buildArgv(targetPath, artifact);
    displayArgv = w.scanPath ? adapter.buildArgv(asset.canonical_path, artifact) : argv;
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
    command: displayArgv,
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
  let contentChanged = false;
  let postScanHash: string | null = null;
  if (asset.content_hash !== null && asset.fingerprint_status === "OK") {
    const [afterHash, afterStatus, afterErr] = fingerprintTree(asset.canonical_path);
    postScanHash = afterHash;
    if (afterStatus !== "OK" || afterHash !== asset.content_hash) {
      contentChanged = true;
      const reason =
        afterStatus !== "OK"
          ? `asset changed during scan (${afterStatus}${afterErr ? `: ${afterErr}` : ""})`
          : "asset content changed during scan (fingerprint mismatch)";
      result.completeness = Completeness.FAILED;
      result.completeness_detail = reason;
      if (!result.error) result.error = reason;
    } else if (w.scanPath) {
      const [snapHash, snapStatus] = fingerprintTree(w.scanPath);
      if (snapStatus !== "OK" || snapHash !== asset.content_hash) {
        contentChanged = true;
        const reason = "scan snapshot integrity check failed";
        result.completeness = Completeness.FAILED;
        result.completeness_detail = reason;
        if (!result.error) result.error = reason;
      }
    }
  }
  if (w.scanPath) {
    normalizeSnapshotFindingPaths(result, w.scanPath);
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
    ...(contentChanged ? { content_changed: true, post_scan_hash: postScanHash } : {}),
  });
  return result;
}
