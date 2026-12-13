/**
 * Secret redaction & ReDoS-safe regex validation (borrowed from Gemini CLI's
 * `safe-regex.ts` / `agent-sanitization-utils.ts` @ 1ae374f and OpenCode's
 * `env-secret/redact.ts` @ e63e5a4).
 */

const SECRET_PATTERNS: readonly RegExp[] = [
  // Bearer / Basic auth headers
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  // Common provider tokens (OpenAI, Anthropic, GitHub, AWS, Slack, Stripe)
  /\b(?:sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
  // Credentials embedded in URLs: scheme://user:pass@host
  /([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi,
  // PEM private key blocks
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
];

/** Scrub common credentials and tokens from text before logging or display. */
export function redactSecrets(text: string): string {
  let out = text;
  out = out.replace(SECRET_PATTERNS[0]!, "$1 [REDACTED]");
  out = out.replace(SECRET_PATTERNS[1]!, "[REDACTED]");
  out = out.replace(SECRET_PATTERNS[2]!, "$1[REDACTED]$3");
  out = out.replace(SECRET_PATTERNS[3]!, "[REDACTED PRIVATE KEY]");
  return out;
}

const MAX_REGEX_LENGTH = 512;

/**
 * Conservative static check rejecting patterns known to risk catastrophic
 * backtracking (ReDoS): overlong patterns, backreferences, or nested quantifiers
 * like `(a+)+`, `(.*)*`, `(\w+){2,}`.
 */
export function isSafeRegex(pattern: string): boolean {
  if (!pattern || pattern.length > MAX_REGEX_LENGTH) return false;
  // Reject backreferences (\1 .. \9)
  if (/\\[1-9]/.test(pattern)) return false;
  // Reject nested quantifiers on parenthesized groups: (...[+*?}]...)[+*?{]
  if (/\([^)]*[+*?][^)]*\)\s*[+*?{]/.test(pattern)) return false;
  // Reject adjacent quantifiers like `++`, `*+`, `{2,}+` (excluding lazy `+?`, `*?`, `??`)
  if (/[+*]\s*[+*]|\}\s*[+*]/.test(pattern)) return false;
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}
