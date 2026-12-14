/**
 * Audit entrypoint and shared options. Execution lives in audit-execute.ts,
 * engine collection in audit-engines.ts and inventory assembly in
 * audit-inventory.ts. Public imports stay on this module.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expandUser } from "../../core/config.ts";
import { type Database, openDatabase } from "../../core/db.ts";
import { ALL_REPORT_FORMATS, type ReportFormat } from "../../core/report.ts";
import { isoUtc, stampLocal } from "../../core/time.ts";
import { executeAuditBody } from "./audit-execute.ts";
import type { EngineAdapterLike } from "./engines.ts";
import type { AgentRoot } from "./inventory.ts";
import type { AuditRun } from "./models.ts";
import { createRunDir } from "./report.ts";
import { type RunFn, runProcess } from "./runner.ts";

export { recordFindings } from "./audit-record.ts";

export type ProgressFn = (event: string, data: Record<string, unknown>) => void;

export interface RunAuditExtras {
  progress?: ProgressFn | null;
  runFn?: RunFn | null;
  adapters?: Record<string, EngineAdapterLike> | null;
  signal?: AbortSignal;
}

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
