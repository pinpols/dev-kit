/**
 * Shared check/status contract and exit-code aggregation for read-only and
 * diagnostic modules.
 */
export type CheckStatus = "OK" | "WARN" | "ERROR" | "SKIP" | "INFO";

export interface Check {
  name: string;
  status: CheckStatus | string;
  detail: string;
}

export function check(name: string, status: CheckStatus, detail: string): Check {
  return { name, status, detail };
}

/**
 * Unified DevKit exit-code mapping for diagnostic checks:
 *   ERROR -> 3, WARN -> 1, otherwise 0 (OK / INFO / SKIP).
 */
export function checksExitCode(checks: readonly Check[]): number {
  if (checks.some((c) => c.status === "ERROR")) return 3;
  if (checks.some((c) => c.status === "WARN")) return 1;
  return 0;
}
