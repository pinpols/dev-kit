/**
 * Subprocess environment sanitization & injection defense.
 *
 * Combines:
 *   - Gemini CLI `environmentSanitization.ts` (`1ae374f`): strips API keys,
 *     tokens, passwords, cookies, and DB credentials before spawning external tools.
 *   - OpenCode `env-secret.ts` (`e63e5a4`): strips runtime/linker injection vars
 *     (`LD_PRELOAD`, `DYLD_INSERT_LIBRARIES`, `NODE_OPTIONS`, `BUN_OPTIONS`, `IFS`).
 */

/** Variables that can hijack dynamic linkers or language runtimes in child processes. */
export const BLOCKED_INJECTION_VARS: ReadonlySet<string> = new Set([
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "NODE_OPTIONS",
  "BUN_OPTIONS",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "RUBYOPT",
  "PERL5OPT",
  "BASH_ENV",
  "ENV",
  "IFS",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
]);

/** Git indexed config env vars must be stripped as a group with GIT_CONFIG_COUNT. */
const GIT_CONFIG_GROUP_RE = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/i;

const SENSITIVE_KEY_RE =
  /(?:^|_)(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH|AUTHORIZATION|COOKIE|PRIVATE|CERT|APIKEY)(?:$|_)/i;

const SENSITIVE_EXACT: ReadonlySet<string> = new Set([
  "DATABASE_URL",
  "PGPASSWORD",
  "PGPASSFILE",
  "NETRC",
  "NPM_TOKEN",
  "GH_TOKEN",
  "GITHUB_TOKEN",
]);

export function isBlockedInjectionVar(key: string): boolean {
  const upper = key.toUpperCase();
  return BLOCKED_INJECTION_VARS.has(upper) || GIT_CONFIG_GROUP_RE.test(upper);
}

export function isSensitiveEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  return SENSITIVE_EXACT.has(upper) || SENSITIVE_KEY_RE.test(upper);
}

export interface SanitizeEnvOptions {
  /** Additional variable names explicitly allowed through redaction (never overrides injection blocks). */
  allow?: readonly string[];
}

/**
 * Return a clean copy of `source` with linker/runtime injection variables and
 * credential/secret variables removed.
 */
export function sanitizeEnv(
  source: Record<string, string | undefined>,
  opts: SanitizeEnvOptions = {},
): Record<string, string> {
  const allowed = new Set((opts.allow ?? []).map((k) => k.toUpperCase()));
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (isBlockedInjectionVar(key)) continue;
    if (!allowed.has(key.toUpperCase()) && isSensitiveEnvKey(key)) continue;
    out[key] = value;
  }
  return out;
}
