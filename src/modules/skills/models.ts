/**
 * Normalized audit model shared by parsers, storage, reports and CLI.
 * Port of devkit/modules/skills/models.py. Serialized names stay snake_case.
 *
 * Design rules:
 * - task status, completeness, risk level and human review are independent axes;
 * - INFO is advisory, never a risk count;
 * - an engine summary never silently overrides per-finding evidence;
 * - "malicious" is never inferred automatically.
 */
import { createHash } from "node:crypto";

export const SCHEMA_VERSION = "1.0";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Dict = Record<string, any>;

export const SEVERITY_ORDER: Readonly<Record<string, number>> = {
  NONE: 0,
  INFO: 1,
  LOW: 2,
  MEDIUM: 3,
  HIGH: 4,
  CRITICAL: 5,
  UNKNOWN: 6,
};

export const RISK_ORDER: Readonly<Record<string, number>> = { ...SEVERITY_ORDER };

export const TaskStatus = {
  OK: "OK",
  PARTIAL: "PARTIAL",
  TIMEOUT: "TIMEOUT",
  EXIT_ERROR: "EXIT_ERROR",
  CONFIG_ERROR: "CONFIG_ERROR",
  PARSE_ERROR: "PARSE_ERROR",
  SCHEMA_MISMATCH: "SCHEMA_MISMATCH",
  MISSING_ENGINE: "MISSING_ENGINE",
  SKIPPED: "SKIPPED",
  INTERRUPTED: "INTERRUPTED",
} as const;
export type TaskStatus = (typeof TaskStatus)[keyof typeof TaskStatus];

const FAILED_STATUSES: ReadonlySet<string> = new Set([
  TaskStatus.TIMEOUT,
  TaskStatus.EXIT_ERROR,
  TaskStatus.CONFIG_ERROR,
  TaskStatus.PARSE_ERROR,
  TaskStatus.SCHEMA_MISMATCH,
  TaskStatus.MISSING_ENGINE,
  TaskStatus.SKIPPED,
  TaskStatus.INTERRUPTED,
]);

/** TaskStatus.failed */
export function statusFailed(status: TaskStatus): boolean {
  return FAILED_STATUSES.has(status);
}

export const Completeness = {
  COMPLETE: "COMPLETE",
  PARTIAL: "PARTIAL",
  FAILED: "FAILED",
  NOT_RUN: "NOT_RUN",
} as const;
export type Completeness = (typeof Completeness)[keyof typeof Completeness];

const COMPLETENESS_RANK: Readonly<Record<Completeness, number>> = {
  COMPLETE: 0,
  PARTIAL: 1,
  FAILED: 2,
  NOT_RUN: 3,
};

/** Completeness.rank */
export function completenessRank(value: Completeness): number {
  return COMPLETENESS_RANK[value];
}

export const RiskLevel = {
  NONE: "NONE",
  INFO: "INFO",
  LOW: "LOW",
  MEDIUM: "MEDIUM",
  HIGH: "HIGH",
  CRITICAL: "CRITICAL",
  UNKNOWN: "UNKNOWN",
} as const;
export type RiskLevel = (typeof RiskLevel)[keyof typeof RiskLevel];

/** RiskLevel.rank */
export function riskRank(level: RiskLevel): number {
  return RISK_ORDER[level] as number;
}

export const ReviewStatus = {
  UNREVIEWED: "UNREVIEWED",
  ACKNOWLEDGED: "ACKNOWLEDGED",
  CONFIRMED_RISK: "CONFIRMED_RISK",
  FALSE_POSITIVE: "FALSE_POSITIVE",
  ACCEPTED_RISK: "ACCEPTED_RISK",
  MITIGATED: "MITIGATED",
} as const;
export type ReviewStatus = (typeof ReviewStatus)[keyof typeof ReviewStatus];

/** ReviewStatus.human_set */
export function humanSet(status: ReviewStatus): boolean {
  return status !== ReviewStatus.UNREVIEWED;
}

export const Verdict = {
  NO_RISK_REPORTED: "NO_RISK_REPORTED",
  ADVISORY_ONLY: "ADVISORY_ONLY",
  RISK_REPORTED: "RISK_REPORTED",
  REVIEW_REQUIRED: "REVIEW_REQUIRED",
  AUDIT_INCOMPLETE: "AUDIT_INCOMPLETE",
} as const;
export type Verdict = (typeof Verdict)[keyof typeof Verdict];

export const SourceStatus = {
  VERIFIED_LOCAL: "VERIFIED_LOCAL",
  ADVISORY: "ADVISORY",
  SUSPICIOUS: "SUSPICIOUS",
  BROKEN: "BROKEN",
  UNKNOWN: "UNKNOWN",
} as const;
export type SourceStatus = (typeof SourceStatus)[keyof typeof SourceStatus];

export const Disposition = {
  RISK: "RISK",
  ADVISORY: "ADVISORY",
  UNKNOWN: "UNKNOWN",
} as const;
export type Disposition = (typeof Disposition)[keyof typeof Disposition];

function enumValue<T extends string>(
  name: string,
  table: Readonly<Record<string, T>>,
  value: unknown,
): T {
  if (typeof value === "string" && Object.hasOwn(table, value)) return value as T;
  throw new Error(`${JSON.stringify(value)} is not a valid ${name}`);
}

export const taskStatusOf = (v: unknown) => enumValue("TaskStatus", TaskStatus, v);
export const completenessOf = (v: unknown) => enumValue("Completeness", Completeness, v);
export const riskLevelOf = (v: unknown) => enumValue("RiskLevel", RiskLevel, v);
export const reviewStatusOf = (v: unknown) => enumValue("ReviewStatus", ReviewStatus, v);
export const sourceStatusOf = (v: unknown) => enumValue("SourceStatus", SourceStatus, v);

/** Python repr() of a str. */
function pyReprString(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of text) {
    const code = ch.codePointAt(0) as number;
    if (ch === "\\") out += "\\\\";
    else if (ch === quote) out += `\\${quote}`;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, "0")}`;
    else out += ch;
  }
  return out + quote;
}

/** Python repr() for the JSON-ish values that reach parsers and from_dict. */
export function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "string") return pyReprString(value);
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(", ")}]`;
  if (typeof value === "object") {
    const items = Object.entries(value as Dict).map(([k, v]) => `${pyReprString(k)}: ${pyRepr(v)}`);
    return `{${items.join(", ")}}`;
  }
  return String(value);
}

/** Python str(x) for the JSON-ish values that reach fromDict. */
export function pyStr(value: unknown): string {
  return typeof value === "string" ? value : pyRepr(value);
}

/** Python truthiness for JSON-ish values. */
export function pyTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0 || value === "") {
    return false;
  }
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

/** Python `str(data.get(key, default))`. */
function getStr(data: Dict, key: string, fallback: string): string {
  return pyStr(Object.hasOwn(data, key) ? data[key] : fallback);
}

/** Python `int(data.get(key) or 0)`. */
function getInt(data: Dict, key: string): number {
  const value = data[key];
  if (!value) return 0;
  return Math.trunc(Number(value));
}

/** Python `list(data.get(key) or [])`. */
function getList<T = unknown>(data: Dict, key: string): T[] {
  const value = data[key];
  return value ? ([...(value as Iterable<T>)] as T[]) : [];
}

/** Python `dict(data.get(key) or {})`. */
function getDict(data: Dict, key: string): Dict {
  const value = data[key];
  return value ? { ...(value as Dict) } : {};
}

/** data.get(key) with None for missing. */
function getOpt<T>(data: Dict, key: string): T | null {
  const value = data[key];
  return value === undefined ? null : (value as T);
}

export function severityFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = pyStrip(value).toUpperCase();
  if (["NONE", "SAFE", "CLEAN", "PASS", "OK"].includes(token)) return "NONE";
  if (["INFO", "INFORMATIONAL", "NOTE", "NOTICE"].includes(token)) return "INFO";
  if (token === "MODERATE") return "MEDIUM";
  if (token === "SEVERE") return "HIGH";
  if (token === "CRIT" || token === "BLOCKER") return "CRITICAL";
  if (Object.hasOwn(SEVERITY_ORDER, token)) return token;
  return "UNKNOWN";
}

// Python str.split()/strip() whitespace set.
export const PY_WS =
  "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const WS_RUN = new RegExp(`[${PY_WS}]+`, "u");
const WS_EDGE = new RegExp(`^[${PY_WS}]+|[${PY_WS}]+$`, "gu");

/** Python str.strip() with no arguments. */
export function pyStrip(text: string): string {
  return text.replace(WS_EDGE, "");
}

/** Python str.split() with no arguments. */
export function pySplit(text: string): string[] {
  return pyStrip(text) === "" ? [] : pyStrip(text).split(WS_RUN);
}

export function maxSeverity(values: Iterable<string>): string {
  let best = "NONE";
  for (const value of values) {
    const normalized = severityFrom(value) ?? "UNKNOWN";
    if ((SEVERITY_ORDER[normalized] as number) > (SEVERITY_ORDER[best] as number)) {
      best = normalized;
    }
  }
  return best;
}

/**
 * Stable per-finding identity.
 *
 * Deliberately excludes skill name, report order and severity. The content
 * hash ties the review to exact bytes.
 */
export function findingFingerprint(opts: {
  engine: string;
  rule_id: string;
  file: string;
  line: number | null;
  match: string;
  content_hash: string | null;
}): string {
  const normalizedMatch = Array.from(pySplit(opts.match || "").join(" "))
    .slice(0, 2000)
    .join("");
  // json.dumps(payload, ensure_ascii=False, sort_keys=True): keys sorted,
  // separators ", " and ": ".
  const payload =
    `{"content_hash": ${JSON.stringify(opts.content_hash || "")}, ` +
    `"engine": ${JSON.stringify(opts.engine)}, ` +
    `"file": ${JSON.stringify(opts.file.replaceAll("\\", "/"))}, ` +
    `"line": ${opts.line === null || opts.line === undefined ? "null" : JSON.stringify(opts.line)}, ` +
    `"match": ${JSON.stringify(normalizedMatch)}, ` +
    `"rule_id": ${JSON.stringify(opts.rule_id)}}`;
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export interface FindingInit {
  engine: string;
  rule_id: string;
  category: string;
  severity: string;
  title: string;
  description?: string;
  file?: string;
  line?: number | null;
  snippet?: string;
  remediation?: string;
  confidence?: number | null;
  analyzer?: string;
  fingerprint?: string;
  content_hash?: string | null;
  evidence_ref?: string;
  review_status?: ReviewStatus;
  metadata?: Dict;
}

export class Finding {
  engine: string;
  rule_id: string;
  category: string;
  severity: string;
  title: string;
  description: string;
  file: string;
  line: number | null;
  snippet: string;
  remediation: string;
  confidence: number | null;
  analyzer: string;
  fingerprint: string;
  content_hash: string | null;
  evidence_ref: string;
  review_status: ReviewStatus;
  metadata: Dict;

  constructor(init: FindingInit) {
    this.engine = init.engine;
    this.rule_id = init.rule_id;
    this.category = init.category;
    this.severity = init.severity;
    this.title = init.title;
    this.description = init.description ?? "";
    this.file = init.file ?? "";
    this.line = init.line ?? null;
    this.snippet = init.snippet ?? "";
    this.remediation = init.remediation ?? "";
    this.confidence = init.confidence ?? null;
    this.analyzer = init.analyzer ?? "";
    this.fingerprint = init.fingerprint ?? "";
    this.content_hash = init.content_hash ?? null;
    this.evidence_ref = init.evidence_ref ?? "";
    this.review_status = init.review_status ?? ReviewStatus.UNREVIEWED;
    this.metadata = init.metadata ?? {};
  }

  get normalizedSeverity(): string {
    return severityFrom(this.severity) ?? "UNKNOWN";
  }

  get isAdvisory(): boolean {
    return this.normalizedSeverity === "INFO";
  }

  get disposition(): Disposition {
    if (this.normalizedSeverity === "UNKNOWN") return Disposition.UNKNOWN;
    if (this.isAdvisory) return Disposition.ADVISORY;
    return Disposition.RISK;
  }

  /**
   * Whether this finding still counts toward the review queue. A human
   * FALSE_POSITIVE keeps the raw finding and evidence but leaves effective risk.
   */
  get effective(): boolean {
    return this.review_status !== ReviewStatus.FALSE_POSITIVE;
  }

  ensureFingerprint(contentHash: string | null): void {
    if (!this.fingerprint) {
      this.content_hash = contentHash;
      this.fingerprint = findingFingerprint({
        engine: this.engine,
        rule_id: this.rule_id,
        file: this.file,
        line: this.line,
        match: this.snippet || this.title,
        content_hash: contentHash,
      });
    }
  }

  toDict(): Dict {
    return {
      engine: this.engine,
      rule_id: this.rule_id,
      category: this.category,
      severity: this.normalizedSeverity,
      disposition: this.disposition,
      title: this.title,
      description: this.description,
      file: this.file,
      line: this.line,
      snippet: this.snippet,
      remediation: this.remediation,
      confidence: this.confidence,
      analyzer: this.analyzer,
      fingerprint: this.fingerprint,
      content_hash: this.content_hash,
      evidence_ref: this.evidence_ref,
      review_status: this.review_status,
      metadata: this.metadata,
    };
  }

  static fromDict(data: Dict): Finding {
    return new Finding({
      engine: getStr(data, "engine", ""),
      rule_id: getStr(data, "rule_id", ""),
      category: getStr(data, "category", ""),
      severity: getStr(data, "severity", "UNKNOWN"),
      title: getStr(data, "title", ""),
      description: getStr(data, "description", ""),
      file: getStr(data, "file", ""),
      line: getOpt<number>(data, "line"),
      snippet: getStr(data, "snippet", ""),
      remediation: getStr(data, "remediation", ""),
      confidence: getOpt<number>(data, "confidence"),
      analyzer: getStr(data, "analyzer", ""),
      fingerprint: getStr(data, "fingerprint", ""),
      content_hash: getOpt<string>(data, "content_hash"),
      evidence_ref: getStr(data, "evidence_ref", ""),
      review_status: reviewStatusOf(data.review_status ?? "UNREVIEWED"),
      metadata: getDict(data, "metadata"),
    });
  }
}

export interface EngineResultInit {
  engine: string;
  display_name: string;
  engine_version?: string;
  rules_fingerprint?: string;
  status?: TaskStatus;
  exit_code?: number | null;
  elapsed_ms?: number;
  cache_hit?: boolean;
  findings?: Finding[];
  suppressed?: Finding[];
  completeness?: Completeness;
  completeness_detail?: string;
  engine_safe_flag?: boolean | null;
  engine_summary_severity?: string;
  finding_max_severity?: string;
  risk_score?: number | null;
  recommendation?: string | null;
  issue_max_severity?: string;
  engine_warnings?: string[];
  error?: string;
  evidence_path?: string;
  evidence_sha256?: string;
  command?: string[];
  scan_depth?: Dict;
  raw_meta?: Dict;
}

export class EngineResult {
  engine: string;
  display_name: string;
  engine_version: string;
  rules_fingerprint: string;
  status: TaskStatus;
  exit_code: number | null;
  elapsed_ms: number;
  cache_hit: boolean;
  findings: Finding[];
  suppressed: Finding[];
  completeness: Completeness;
  completeness_detail: string;
  engine_safe_flag: boolean | null;
  engine_summary_severity: string;
  finding_max_severity: string;
  risk_score: number | null;
  recommendation: string | null;
  issue_max_severity: string;
  engine_warnings: string[];
  error: string;
  evidence_path: string;
  evidence_sha256: string;
  command: string[];
  scan_depth: Dict;
  raw_meta: Dict;

  constructor(init: EngineResultInit) {
    this.engine = init.engine;
    this.display_name = init.display_name;
    this.engine_version = init.engine_version ?? "UNKNOWN";
    this.rules_fingerprint = init.rules_fingerprint ?? "UNKNOWN";
    this.status = init.status ?? TaskStatus.SKIPPED;
    this.exit_code = init.exit_code ?? null;
    this.elapsed_ms = init.elapsed_ms ?? 0;
    this.cache_hit = init.cache_hit ?? false;
    this.findings = init.findings ?? [];
    this.suppressed = init.suppressed ?? [];
    this.completeness = init.completeness ?? Completeness.NOT_RUN;
    this.completeness_detail = init.completeness_detail ?? "";
    this.engine_safe_flag = init.engine_safe_flag ?? null;
    this.engine_summary_severity = init.engine_summary_severity ?? "NONE";
    this.finding_max_severity = init.finding_max_severity ?? "NONE";
    this.risk_score = init.risk_score ?? null;
    this.recommendation = init.recommendation ?? null;
    this.issue_max_severity = init.issue_max_severity ?? "NONE";
    this.engine_warnings = init.engine_warnings ?? [];
    this.error = init.error ?? "";
    this.evidence_path = init.evidence_path ?? "";
    this.evidence_sha256 = init.evidence_sha256 ?? "";
    this.command = init.command ?? [];
    this.scan_depth = init.scan_depth ?? {};
    this.raw_meta = init.raw_meta ?? {};
  }

  get riskFindings(): Finding[] {
    return this.findings.filter((f) => f.disposition === Disposition.RISK && f.effective);
  }

  get advisoryFindings(): Finding[] {
    return this.findings.filter((f) => f.disposition === Disposition.ADVISORY && f.effective);
  }

  get unknownFindings(): Finding[] {
    return this.findings.filter((f) => f.disposition === Disposition.UNKNOWN && f.effective);
  }

  /**
   * Engine-level risk. Cisco has no score; use its non-advisory finding
   * maximum. NVIDIA has a score band; never below the engine's own CRITICAL.
   */
  get riskLevel(): RiskLevel {
    const candidates: string[] = [];
    if (statusFailed(this.status) || this.completeness === Completeness.FAILED) {
      // A failed, timed-out or missing engine has no risk conclusion.
      return RiskLevel.UNKNOWN;
    }
    if (this.findings.some((f) => f.disposition === Disposition.UNKNOWN && f.effective)) {
      return RiskLevel.UNKNOWN;
    }
    if (!["", "NONE", "UNKNOWN"].includes(this.engine_summary_severity)) {
      candidates.push(this.engine_summary_severity);
    }
    const risk = this.riskFindings;
    if (this.engine === "cisco") {
      if (risk.length === 0) return RiskLevel.NONE;
      candidates.push(...risk.map((f) => f.normalizedSeverity));
    } else {
      if (risk.length === 0) {
        // NVIDIA emits a LOW band for a clean report; a zero score with no
        // issues is not a risk.
        const score = this.risk_score || 0;
        return score <= 0
          ? RiskLevel.NONE
          : riskLevelOf(severityFrom(this.engine_summary_severity) ?? "NONE");
      }
      // A CRITICAL finding cannot be downgraded below CRITICAL.
      if (risk.some((f) => f.normalizedSeverity === "CRITICAL")) candidates.push("CRITICAL");
    }
    const top = candidates.length ? maxSeverity(candidates) : "NONE";
    return Object.hasOwn(RiskLevel, top) ? (top as RiskLevel) : RiskLevel.UNKNOWN;
  }

  get hasUnreviewedRisk(): boolean {
    return this.riskFindings.some(
      (f) => f.effective && f.review_status === ReviewStatus.UNREVIEWED,
    );
  }

  toDict(): Dict {
    return {
      engine: this.engine,
      display_name: this.display_name,
      engine_version: this.engine_version,
      rules_fingerprint: this.rules_fingerprint,
      status: this.status,
      exit_code: this.exit_code,
      elapsed_ms: this.elapsed_ms,
      cache_hit: this.cache_hit,
      findings: this.findings.map((f) => f.toDict()),
      suppressed: this.suppressed.map((f) => f.toDict()),
      completeness: this.completeness,
      completeness_detail: this.completeness_detail,
      engine_safe_flag: this.engine_safe_flag,
      engine_summary_severity: this.engine_summary_severity,
      finding_max_severity: this.finding_max_severity,
      risk_score: this.risk_score,
      recommendation: this.recommendation,
      issue_max_severity: this.issue_max_severity,
      engine_warnings: this.engine_warnings,
      error: this.error,
      evidence_path: this.evidence_path,
      evidence_sha256: this.evidence_sha256,
      command: this.command,
      scan_depth: this.scan_depth,
      raw_meta: this.raw_meta,
    };
  }

  static fromDict(data: Dict): EngineResult {
    return new EngineResult({
      engine: getStr(data, "engine", ""),
      display_name: getStr(data, "display_name", ""),
      engine_version: getStr(data, "engine_version", "UNKNOWN"),
      rules_fingerprint: getStr(data, "rules_fingerprint", "UNKNOWN"),
      status: taskStatusOf(data.status ?? "SKIPPED"),
      exit_code: getOpt<number>(data, "exit_code"),
      elapsed_ms: getInt(data, "elapsed_ms"),
      cache_hit: Boolean(data.cache_hit),
      findings: getList<Dict>(data, "findings").map((i) => Finding.fromDict(i)),
      suppressed: getList<Dict>(data, "suppressed").map((i) => Finding.fromDict(i)),
      completeness: completenessOf(data.completeness ?? "NOT_RUN"),
      completeness_detail: getStr(data, "completeness_detail", ""),
      engine_safe_flag: getOpt<boolean>(data, "engine_safe_flag"),
      engine_summary_severity: getStr(data, "engine_summary_severity", "NONE"),
      finding_max_severity: getStr(data, "finding_max_severity", "NONE"),
      risk_score: getOpt<number>(data, "risk_score"),
      recommendation: getOpt<string>(data, "recommendation"),
      issue_max_severity: getStr(data, "issue_max_severity", "NONE"),
      engine_warnings: getList<string>(data, "engine_warnings"),
      error: getStr(data, "error", ""),
      evidence_path: getStr(data, "evidence_path", ""),
      evidence_sha256: getStr(data, "evidence_sha256", ""),
      command: getList<string>(data, "command"),
      scan_depth: getDict(data, "scan_depth"),
      raw_meta: getDict(data, "raw_meta"),
    });
  }
}

export interface SourceAssessmentInit {
  status?: SourceStatus;
  reasons?: string[];
  advisories?: string[];
  owner_ok?: boolean | null;
  writable_by_others?: boolean;
  special_files?: number;
  symlinks?: number;
  executable_files?: number;
  hidden_files?: number;
  file_count?: number;
  total_bytes?: number;
  declared_name?: string;
  declared_version?: string;
  declared_license?: string;
  external_urls?: number;
  allowed_tools?: string;
  large_asset?: boolean;
  git_head?: string;
  git_remote?: boolean;
  signature?: string;
}

export class SourceAssessment {
  status: SourceStatus;
  reasons: string[];
  advisories: string[];
  owner_ok: boolean | null;
  writable_by_others: boolean;
  special_files: number;
  symlinks: number;
  executable_files: number;
  hidden_files: number;
  file_count: number;
  total_bytes: number;
  declared_name: string;
  declared_version: string;
  declared_license: string;
  external_urls: number;
  allowed_tools: string;
  large_asset: boolean;
  git_head: string;
  git_remote: boolean;
  signature: string;

  constructor(init: SourceAssessmentInit = {}) {
    this.status = init.status ?? SourceStatus.UNKNOWN;
    this.reasons = init.reasons ?? [];
    this.advisories = init.advisories ?? [];
    this.owner_ok = init.owner_ok ?? null;
    this.writable_by_others = init.writable_by_others ?? false;
    this.special_files = init.special_files ?? 0;
    this.symlinks = init.symlinks ?? 0;
    this.executable_files = init.executable_files ?? 0;
    this.hidden_files = init.hidden_files ?? 0;
    this.file_count = init.file_count ?? 0;
    this.total_bytes = init.total_bytes ?? 0;
    this.declared_name = init.declared_name ?? "";
    this.declared_version = init.declared_version ?? "";
    this.declared_license = init.declared_license ?? "";
    this.external_urls = init.external_urls ?? 0;
    this.allowed_tools = init.allowed_tools ?? "";
    this.large_asset = init.large_asset ?? false;
    this.git_head = init.git_head ?? "";
    this.git_remote = init.git_remote ?? false;
    this.signature = init.signature ?? "UNSIGNED_UNVERIFIED";
  }

  toDict(): Dict {
    return {
      status: this.status,
      reasons: this.reasons,
      advisories: this.advisories,
      owner_ok: this.owner_ok,
      writable_by_others: this.writable_by_others,
      special_files: this.special_files,
      symlinks: this.symlinks,
      executable_files: this.executable_files,
      hidden_files: this.hidden_files,
      file_count: this.file_count,
      total_bytes: this.total_bytes,
      declared_name: this.declared_name,
      declared_version: this.declared_version,
      declared_license: this.declared_license,
      external_urls: this.external_urls,
      allowed_tools: this.allowed_tools,
      large_asset: this.large_asset,
      git_head: this.git_head,
      git_remote: this.git_remote,
      signature: this.signature,
    };
  }

  static fromDict(data: Dict): SourceAssessment {
    return new SourceAssessment({
      status: sourceStatusOf(data.status ?? "UNKNOWN"),
      reasons: getList<string>(data, "reasons"),
      advisories: getList<string>(data, "advisories"),
      owner_ok: getOpt<boolean>(data, "owner_ok"),
      writable_by_others: Boolean(data.writable_by_others),
      special_files: getInt(data, "special_files"),
      symlinks: getInt(data, "symlinks"),
      executable_files: getInt(data, "executable_files"),
      hidden_files: getInt(data, "hidden_files"),
      file_count: getInt(data, "file_count"),
      total_bytes: getInt(data, "total_bytes"),
      declared_name: getStr(data, "declared_name", ""),
      declared_version: getStr(data, "declared_version", ""),
      declared_license: getStr(data, "declared_license", ""),
      external_urls: getInt(data, "external_urls"),
      allowed_tools: getStr(data, "allowed_tools", ""),
      large_asset: Boolean(data.large_asset),
      git_head: getStr(data, "git_head", ""),
      git_remote: Boolean(data.git_remote),
      signature: getStr(data, "signature", "UNSIGNED_UNVERIFIED"),
    });
  }
}

export interface ImpactAssessmentInit {
  impacted_agents?: string[];
  aliases?: string[];
  categories?: string[];
  shared?: boolean;
  notes?: string[];
}

export class ImpactAssessment {
  impacted_agents: string[];
  aliases: string[];
  categories: string[];
  shared: boolean;
  notes: string[];

  constructor(init: ImpactAssessmentInit = {}) {
    this.impacted_agents = init.impacted_agents ?? [];
    this.aliases = init.aliases ?? [];
    this.categories = init.categories ?? [];
    this.shared = init.shared ?? false;
    this.notes = init.notes ?? [];
  }

  toDict(): Dict {
    return {
      impacted_agents: this.impacted_agents,
      aliases: this.aliases,
      categories: this.categories,
      shared: this.shared,
      notes: this.notes,
    };
  }

  static fromDict(data: Dict): ImpactAssessment {
    return new ImpactAssessment({
      impacted_agents: getList<string>(data, "impacted_agents"),
      aliases: getList<string>(data, "aliases"),
      categories: getList<string>(data, "categories"),
      shared: Boolean(data.shared),
      notes: getList<string>(data, "notes"),
    });
  }
}

export interface SkillAuditInit {
  asset_id: string;
  name: string;
  path: string;
  content_hash: string | null;
  agents: string[];
  aliases: string[];
  categories: string[];
  source: SourceAssessment;
  impact: ImpactAssessment;
  copies?: string[];
  engines?: Record<string, EngineResult>;
  incomplete_reasons?: string[];
}

export class SkillAudit {
  asset_id: string;
  name: string;
  path: string;
  content_hash: string | null;
  agents: string[];
  aliases: string[];
  categories: string[];
  source: SourceAssessment;
  impact: ImpactAssessment;
  copies: string[];
  engines: Record<string, EngineResult>;
  incomplete_reasons: string[];

  constructor(init: SkillAuditInit) {
    this.asset_id = init.asset_id;
    this.name = init.name;
    this.path = init.path;
    this.content_hash = init.content_hash;
    this.agents = init.agents;
    this.aliases = init.aliases;
    this.categories = init.categories;
    this.source = init.source;
    this.impact = init.impact;
    this.copies = init.copies ?? [];
    this.engines = init.engines ?? {};
    this.incomplete_reasons = init.incomplete_reasons ?? [];
  }

  private get engineList(): EngineResult[] {
    return Object.values(this.engines);
  }

  get findings(): Finding[] {
    return this.engineList.flatMap((e) => e.findings);
  }

  get riskFindings(): Finding[] {
    return this.engineList.flatMap((e) => e.riskFindings);
  }

  get advisories(): Finding[] {
    return this.engineList.flatMap((e) => e.advisoryFindings);
  }

  get advisoryCount(): number {
    return this.advisories.length;
  }

  get riskLevel(): RiskLevel {
    const levels = this.engineList.map((e) => e.riskLevel);
    if (levels.length === 0) return RiskLevel.UNKNOWN;
    let top = levels[0] as RiskLevel;
    for (const level of levels) if (riskRank(level) > riskRank(top)) top = level;
    // INFO in an engine summary is not a risk; it belongs to advisories.
    return top === RiskLevel.INFO ? RiskLevel.NONE : top;
  }

  get findingMaxSeverity(): string {
    return maxSeverity(
      this.riskFindings.map((f) => f.normalizedSeverity).filter((s) => s !== "UNKNOWN"),
    );
  }

  get completeness(): Completeness {
    if (this.engineList.length === 0) return Completeness.NOT_RUN;
    const ranks = this.engineList.map((e) => e.completeness);
    if (ranks.includes(Completeness.FAILED)) {
      return ranks.every((r) => r === Completeness.FAILED || r === Completeness.NOT_RUN)
        ? Completeness.FAILED
        : Completeness.PARTIAL;
    }
    if (ranks.includes(Completeness.PARTIAL)) return Completeness.PARTIAL;
    if (ranks.includes(Completeness.NOT_RUN)) return Completeness.PARTIAL;
    return Completeness.COMPLETE;
  }

  /** True when engines disagree materially about the same content. */
  get divergent(): boolean {
    const engines = this.engineList;
    if (engines.length < 2) return false;
    const complete = engines.filter((e) => !statusFailed(e.status));
    if (complete.length < 2) return false;
    const levels = new Map<string, RiskLevel>();
    for (const e of complete) levels.set(e.engine, e.riskLevel);
    const values = [...levels.values()];
    if (values.includes(RiskLevel.UNKNOWN)) return false;
    const high = values.filter((v) => riskRank(v) >= riskRank(RiskLevel.HIGH));
    const low = values.filter((v) => riskRank(v) <= riskRank(RiskLevel.LOW));
    return high.length > 0 && low.length > 0;
  }

  get reviewRequired(): boolean {
    // No engine ran: an inventory record, not an audit result.
    if (this.engineList.length === 0) return false;
    if (this.source.status === SourceStatus.SUSPICIOUS) return true;
    if (this.engineList.some((e) => statusFailed(e.status))) return true;
    const completeness = this.completeness;
    if (completeness === Completeness.PARTIAL || completeness === Completeness.FAILED) return true;
    if (this.findings.some((f) => f.disposition === Disposition.UNKNOWN && f.effective))
      return true;
    if (this.divergent) return true;
    const rank = riskRank(this.riskLevel);
    if (riskRank(RiskLevel.HIGH) <= rank && rank < riskRank(RiskLevel.UNKNOWN)) return true;
    if (
      this.riskFindings.some(
        (f) =>
          (f.normalizedSeverity === "HIGH" || f.normalizedSeverity === "CRITICAL") && f.effective,
      )
    ) {
      return true;
    }
    const level = this.riskLevel;
    return (
      this.impact.shared &&
      (level === RiskLevel.MEDIUM || level === RiskLevel.HIGH || level === RiskLevel.CRITICAL)
    );
  }

  get unreviewedCount(): number {
    return this.findings.filter(
      (f) =>
        f.effective &&
        f.review_status === ReviewStatus.UNREVIEWED &&
        f.disposition !== Disposition.ADVISORY,
    ).length;
  }

  get verdict(): Verdict {
    const completeness = this.completeness;
    if (completeness === Completeness.FAILED || completeness === Completeness.NOT_RUN) {
      return Verdict.AUDIT_INCOMPLETE;
    }
    if (this.reviewRequired) return Verdict.REVIEW_REQUIRED;
    if (riskRank(this.riskLevel) > riskRank(RiskLevel.NONE)) return Verdict.RISK_REPORTED;
    if (this.advisoryCount) return Verdict.ADVISORY_ONLY;
    return Verdict.NO_RISK_REPORTED;
  }

  toDict(): Dict {
    const engines: Dict = {};
    for (const [key, value] of Object.entries(this.engines)) engines[key] = value.toDict();
    return {
      asset_id: this.asset_id,
      name: this.name,
      path: this.path,
      content_hash: this.content_hash,
      agents: this.agents,
      aliases: this.aliases,
      categories: this.categories,
      copies: this.copies,
      source: this.source.toDict(),
      impact: this.impact.toDict(),
      engines,
      risk_level: this.riskLevel,
      finding_max_severity: this.findingMaxSeverity,
      advisory_count: this.advisoryCount,
      completeness: this.completeness,
      divergent: this.divergent,
      review_required: this.reviewRequired,
      unreviewed_count: this.unreviewedCount,
      verdict: this.verdict,
      incomplete_reasons: this.incomplete_reasons,
    };
  }

  static fromDict(data: Dict): SkillAudit {
    const engines: Record<string, EngineResult> = {};
    for (const [key, value] of Object.entries((data.engines || {}) as Dict)) {
      engines[key] = EngineResult.fromDict(value);
    }
    return new SkillAudit({
      asset_id: getStr(data, "asset_id", ""),
      name: getStr(data, "name", ""),
      path: getStr(data, "path", ""),
      content_hash: getOpt<string>(data, "content_hash"),
      agents: getList<string>(data, "agents"),
      aliases: getList<string>(data, "aliases"),
      categories: getList<string>(data, "categories"),
      source: SourceAssessment.fromDict(data.source || {}),
      impact: ImpactAssessment.fromDict(data.impact || {}),
      copies: getList<string>(data, "copies"),
      engines,
      incomplete_reasons: getList<string>(data, "incomplete_reasons"),
    });
  }
}

export interface AuditRunInit {
  run_id: string;
  started_at: string;
  finished_at: string | null;
  scope: string;
  skills: SkillAudit[];
  engine_versions: Record<string, string>;
  rules_fingerprints: Record<string, string>;
  cache_enabled: boolean;
  cache_hits?: number;
  interrupted?: boolean;
  inventory_only?: boolean;
  report_path?: string;
  evidence_paths?: string[];
  options?: Dict;
  coverage?: Dict[];
  engine_probes?: Dict;
  isolation_records?: Dict[];
}

export class AuditRun {
  run_id: string;
  started_at: string;
  finished_at: string | null;
  scope: string;
  skills: SkillAudit[];
  engine_versions: Record<string, string>;
  rules_fingerprints: Record<string, string>;
  cache_enabled: boolean;
  cache_hits: number;
  interrupted: boolean;
  inventory_only: boolean;
  report_path: string;
  evidence_paths: string[];
  options: Dict;
  coverage: Dict[];
  engine_probes: Dict;
  isolation_records: Dict[];

  constructor(init: AuditRunInit) {
    this.run_id = init.run_id;
    this.started_at = init.started_at;
    this.finished_at = init.finished_at;
    this.scope = init.scope;
    this.skills = init.skills;
    this.engine_versions = init.engine_versions;
    this.rules_fingerprints = init.rules_fingerprints;
    this.cache_enabled = init.cache_enabled;
    this.cache_hits = init.cache_hits ?? 0;
    this.interrupted = init.interrupted ?? false;
    this.inventory_only = init.inventory_only ?? false;
    this.report_path = init.report_path ?? "";
    this.evidence_paths = init.evidence_paths ?? [];
    this.options = init.options ?? {};
    this.coverage = init.coverage ?? [];
    this.engine_probes = init.engine_probes ?? {};
    this.isolation_records = init.isolation_records ?? [];
  }

  get riskCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const level of Object.values(RiskLevel)) counts[level] = 0;
    for (const skill of this.skills) {
      const key = skill.riskLevel;
      counts[key] = (counts[key] as number) + 1;
    }
    return counts;
  }

  get advisoryCount(): number {
    return this.skills.reduce((n, s) => n + s.advisoryCount, 0);
  }

  get reviewCount(): number {
    return this.skills.filter((s) => s.reviewRequired).length;
  }

  get unreviewedFindings(): number {
    return this.skills.reduce((n, s) => n + s.unreviewedCount, 0);
  }

  get completeCount(): number {
    return this.skills.filter((s) => s.completeness === Completeness.COMPLETE).length;
  }

  get partialCount(): number {
    return this.skills.filter((s) => s.completeness === Completeness.PARTIAL).length;
  }

  get failedCount(): number {
    if (this.inventory_only) return 0;
    return this.skills.filter(
      (s) => s.completeness === Completeness.FAILED || s.completeness === Completeness.NOT_RUN,
    ).length;
  }

  get divergentCount(): number {
    return this.skills.filter((s) => s.divergent).length;
  }

  get exitCode(): number {
    if (this.interrupted) return 130;
    if (this.inventory_only) return 0;
    if (this.failedCount || this.partialCount) return 3;
    if (this.skills.some((s) => riskRank(s.riskLevel) > riskRank(RiskLevel.NONE))) return 1;
    return 0;
  }

  toDict(): Dict {
    return {
      schema_version: SCHEMA_VERSION,
      run_id: this.run_id,
      started_at: this.started_at,
      finished_at: this.finished_at,
      scope: this.scope,
      engine_versions: this.engine_versions,
      rules_fingerprints: this.rules_fingerprints,
      cache_enabled: this.cache_enabled,
      cache_hits: this.cache_hits,
      interrupted: this.interrupted,
      inventory_only: this.inventory_only,
      report_path: this.report_path,
      options: this.options,
      coverage: this.coverage,
      engine_probes: this.engine_probes,
      isolation_records: this.isolation_records,
      summary: {
        skills: this.skills.length,
        risk_counts: this.riskCounts,
        advisory_count: this.advisoryCount,
        review_count: this.reviewCount,
        unreviewed_findings: this.unreviewedFindings,
        complete_count: this.completeCount,
        partial_count: this.partialCount,
        failed_count: this.failedCount,
        divergent_count: this.divergentCount,
      },
      skills: this.skills.map((s) => s.toDict()),
    };
  }
}
