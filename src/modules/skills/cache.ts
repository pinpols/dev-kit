/**
 * SQLite-backed scan cache with explicit invalidation.
 * Port of devkit/modules/skills/cache.py. The cache key hashes exactly the same
 * material as Python (json.dumps(payload, ensure_ascii=False, sort_keys=True)).
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Database } from "../../core/db.ts";
import { isoUtc } from "../../core/time.ts";
import { Completeness, EngineResult, statusFailed, TaskStatus } from "./models.ts";
import { pyJsonLoads } from "./pyjson.ts";

export const CACHE_SCHEMA_VERSION = 2;
/** devkit.__version__ (kept in step with package.json / cli VERSION). */
export const DEVKIT_VERSION = "0.1.0";

// ---------------------------------------------------------------------------
// Shared helpers (also used by review.ts and isolation.ts)
// ---------------------------------------------------------------------------

/** Python code-point string ordering (== UTF-8 byte order). */
export function pyCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

export const pySorted = (items: Iterable<string>): string[] => [...items].sort(pyCompare);

export interface DumpOptions {
  sortKeys?: boolean;
  indent?: number;
}

/**
 * json.dumps(value, ensure_ascii=False, [sort_keys], [indent]) with Python's
 * default separators (", " and ": ", or "," + newline when indented).
 */
export function pyDumps(value: unknown, options: DumpOptions = {}, level = 0): string {
  if (value === null || value === undefined) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "NaN";
    if (value === Number.POSITIVE_INFINITY) return "Infinity";
    if (value === Number.NEGATIVE_INFINITY) return "-Infinity";
    return String(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  const indent = options.indent;
  const pad = (n: number) => `\n${" ".repeat((indent ?? 0) * n)}`;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((item) => pyDumps(item, options, level + 1));
    if (indent === undefined) return `[${items.join(", ")}]`;
    return `[${pad(level + 1)}${items.join(`,${pad(level + 1)}`)}${pad(level)}]`;
  }
  let keys = Object.keys(value as object);
  if (keys.length === 0) return "{}";
  if (options.sortKeys) keys = keys.sort(pyCompare);
  const items = keys.map(
    (key) =>
      `${JSON.stringify(key)}: ${pyDumps((value as Record<string, unknown>)[key], options, level + 1)}`,
  );
  if (indent === undefined) return `{${items.join(", ")}}`;
  return `{${pad(level + 1)}${items.join(`,${pad(level + 1)}`)}${pad(level)}}`;
}

const ISO = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)?$/;

/**
 * datetime.fromisoformat(): returns epoch ms and whether an offset was present,
 * or null when Python would raise ValueError.
 */
export function parseIso(text: string): { ms: number; aware: boolean } | null {
  const m = ISO.exec(text);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, frac, tz] = m;
  const millis = frac ? Number(`0.${frac}`) * 1000 : 0;
  const base = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (Number.isNaN(base)) return null;
  const check = new Date(base);
  if (check.getUTCMonth() !== Number(mo) - 1 || check.getUTCDate() !== Number(d)) return null;
  if (!tz) return { ms: base + Math.floor(millis), aware: false };
  let offset = 0;
  if (tz !== "Z") {
    const sign = tz.startsWith("-") ? -1 : 1;
    offset = sign * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(4, 6))) * 60_000;
  }
  return { ms: base + Math.floor(millis) - offset, aware: true };
}

const sha256Hex = (data: string | Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

// ---------------------------------------------------------------------------

export interface CacheKeyInit {
  engine: string;
  engine_version: string;
  executable_sha256: string;
  rules_fingerprint: string;
  argv: string[];
  scan_depth: Record<string, unknown>;
  content_hash: string;
  canonical_path: string;
  source_context_hash: string;
  timeout_seconds: number;
  devkit_version?: string;
  schema_version?: number;
}

export class CacheKeyInputs {
  engine: string;
  engine_version: string;
  executable_sha256: string;
  rules_fingerprint: string;
  argv: string[];
  scan_depth: Record<string, unknown>;
  content_hash: string;
  canonical_path: string;
  source_context_hash: string;
  timeout_seconds: number;
  devkit_version: string;
  schema_version: number;

  constructor(init: CacheKeyInit) {
    this.engine = init.engine;
    this.engine_version = init.engine_version;
    this.executable_sha256 = init.executable_sha256;
    this.rules_fingerprint = init.rules_fingerprint;
    this.argv = init.argv;
    this.scan_depth = init.scan_depth;
    this.content_hash = init.content_hash;
    this.canonical_path = init.canonical_path;
    this.source_context_hash = init.source_context_hash;
    this.timeout_seconds = init.timeout_seconds;
    this.devkit_version = init.devkit_version ?? DEVKIT_VERSION;
    this.schema_version = init.schema_version ?? CACHE_SCHEMA_VERSION;
  }

  key(): string {
    const payload = {
      cache_schema_version: this.schema_version,
      devkit_version: this.devkit_version,
      engine: this.engine,
      engine_version: this.engine_version,
      executable_sha256: this.executable_sha256,
      rules_fingerprint: this.rules_fingerprint,
      argv: this.argv,
      scan_depth: this.scan_depth,
      content_hash: this.content_hash,
      canonical_path: this.canonical_path,
      source_context_hash: this.source_context_hash,
      timeout_seconds: this.timeout_seconds,
    };
    return sha256Hex(pyDumps(payload, { sortKeys: true }));
  }
}

export function executableSha256(path: string | null | undefined): string {
  if (!path) return "UNKNOWN";
  try {
    return sha256Hex(readFileSync(path));
  } catch {
    return "UNKNOWN";
  }
}

export function sourceContextHash(asset: {
  agents?: Iterable<string> | null;
  aliases?: Iterable<string> | null;
  categories?: Iterable<string> | null;
}): string {
  const payload = {
    agents: pySorted(asset.agents ?? []),
    aliases: pySorted(asset.aliases ?? []),
    categories: pySorted(asset.categories ?? []),
  };
  return sha256Hex(pyDumps(payload, { sortKeys: true }));
}

interface CacheRow {
  expires_at: string;
  evidence_path: string | null;
  evidence_sha256: string | null;
  result_json: string;
}

export interface PutOptions {
  evidencePath: string;
  evidenceSha256: string;
  engineVersion: string;
  rulesFingerprint: string;
  contentHash: string;
  contextHash: string;
}

export class ScanCache {
  readonly db: Database | null;
  readonly ttl_days: number;
  readonly evidence_dir: string | null;
  readonly usable: boolean;
  hits = 0;
  misses = 0;

  constructor(
    db: Database | null,
    options: { ttlDays?: number; evidenceDir?: string | null; usable?: boolean } = {},
  ) {
    this.db = db;
    this.ttl_days = Math.max(1, Math.trunc(options.ttlDays ?? 7));
    this.evidence_dir = options.evidenceDir ?? null;
    this.usable = (options.usable ?? true) && db !== null;
  }

  get enabled(): boolean {
    return this.usable;
  }

  private miss(key: string): null {
    this.delete(key);
    this.misses += 1;
    return null;
  }

  get(key: string): EngineResult | null {
    if (!this.usable || !this.db) return null;
    const row = this.db.get<CacheRow>("SELECT * FROM scan_cache WHERE cache_key = ?", [key]);
    if (row === undefined) {
      this.misses += 1;
      return null;
    }
    const expires = parseIso(row.expires_at);
    if (expires === null || !expires.aware || expires.ms <= Date.now()) return this.miss(key);
    const evidence = row.evidence_path ? row.evidence_path : null;
    if (evidence === null) return this.miss(key);
    let linkOrMissing = false;
    try {
      linkOrMissing = lstatSync(evidence).isSymbolicLink() || !statSync(evidence).isFile();
    } catch {
      linkOrMissing = true;
    }
    if (linkOrMissing) return this.miss(key);
    if (this.evidence_dir !== null) {
      try {
        if (dirname(realpathSync(evidence)) !== safeResolve(this.evidence_dir)) {
          return this.miss(key);
        }
      } catch {
        return this.miss(key);
      }
    }
    let digest: string;
    try {
      digest = sha256Hex(readFileSync(evidence));
    } catch {
      return this.miss(key);
    }
    if (digest !== row.evidence_sha256) return this.miss(key);
    let result: EngineResult;
    try {
      result = EngineResult.fromDict(pyJsonLoads(row.result_json) as Record<string, unknown>);
    } catch {
      return this.miss(key);
    }
    // The original report directory may have been moved after the scan.
    result.evidence_path = evidence;
    result.evidence_sha256 = digest;
    result.cache_hit = true;
    this.hits += 1;
    return result;
  }

  /**
   * Store only complete, explainable results. Timeouts, parse failures, config
   * errors and unknown rule fingerprints never become a cache hit.
   */
  put(key: string, result: EngineResult, options: PutOptions): boolean {
    if (!this.usable || !this.db) return false;
    if (statusFailed(result.status) || result.status === TaskStatus.PARTIAL) return false;
    if (result.completeness !== Completeness.COMPLETE) return false;
    if (options.rulesFingerprint === "UNKNOWN" || options.engineVersion === "UNKNOWN") {
      return false;
    }
    if (!options.contentHash || !isFile(options.evidencePath)) return false;
    const now = new Date();
    const expires = new Date(now.getTime() + this.ttl_days * 86_400_000);
    const payload = result.toDict();
    payload.cache_hit = false;
    try {
      this.db.run(
        "INSERT OR REPLACE INTO scan_cache(" +
          "cache_key, engine, engine_version, rules_fingerprint, content_hash," +
          "context_hash, status, completeness, evidence_path, evidence_sha256," +
          "result_json, created_at, expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [
          key,
          result.engine,
          options.engineVersion,
          options.rulesFingerprint,
          options.contentHash,
          options.contextHash,
          result.status,
          result.completeness,
          String(options.evidencePath),
          options.evidenceSha256,
          pyDumps(payload),
          isoUtc(now),
          isoUtc(expires),
        ],
      );
      return true;
    } catch {
      return false;
    }
  }

  delete(key: string): void {
    if (!this.usable || !this.db) return;
    try {
      this.db.run("DELETE FROM scan_cache WHERE cache_key = ?", [key]);
    } catch {}
  }

  purgeExpired(): number {
    if (!this.usable || !this.db) return 0;
    try {
      return this.db.run("DELETE FROM scan_cache WHERE expires_at <= ?", [isoUtc()]).changes;
    } catch {
      return 0;
    }
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function safeResolve(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export class NullCache extends ScanCache {
  constructor() {
    super(null, { usable: false });
  }
}
