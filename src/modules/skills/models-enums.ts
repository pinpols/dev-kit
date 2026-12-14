/**
 * Task/risk/review enums and their serialized-value converters.
 *
 * Serialized names stay snake_case so reports, cache rows and isolation
 * manifests keep the Python V1.4 wire format.
 */
import { RISK_ORDER } from "./models-primitives.ts";

export const SCHEMA_VERSION = "1.0";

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
