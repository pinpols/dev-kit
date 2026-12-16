/**
 * Read-only Windows ACL privacy checker via built-in `icacls`.
 *
 * Never spawns directly (all process execution goes through `core/runner.ts`).
 * Never marks an unreadable or unparsed ACL as OK.
 */
import { userInfo } from "node:os";
import { isWindows } from "./platform.ts";
import { run } from "./runner.ts";

export interface WindowsAclAssessment {
  status: "private" | "broad" | "unknown";
  broadPrincipals: string[];
  detail: string;
}

const BROAD_PRINCIPALS: ReadonlyArray<RegExp> = [
  /^everyone$/i,
  /^builtin\\users$/i,
  /^nt authority\\authenticated users$/i,
  /^users$/i,
  /^authenticated users$/i,
  /^\*s-1-1-0$/i,
  /^\*s-1-5-32-545$/i,
  /^\*s-1-5-11$/i,
];

const TRUSTED_SYSTEM_PRINCIPALS: ReadonlyArray<RegExp> = [
  /^nt authority\\system$/i,
  /^builtin\\administrators$/i,
  /^creator owner$/i,
  /^system$/i,
  /^administrators$/i,
  /^\*s-1-5-18$/i,
  /^\*s-1-5-32-544$/i,
];

/**
 * Parse `icacls <path>` output into a privacy verdict.
 *
 * Typical line format:
 *   C:\Users\me\.config\devkit NT AUTHORITY\SYSTEM:(OI)(CI)(F)
 *                              BUILTIN\Administrators:(OI)(CI)(F)
 *                              DESKTOP\me:(OI)(CI)(F)
 *                              BUILTIN\Users:(OI)(CI)(RX)
 */
export function parseIcaclsOutput(
  raw: string,
  targetPath: string,
  currentUser?: string,
): WindowsAclAssessment {
  const aces: Array<{ principal: string; perms: string }> = [];
  const normalizedTarget = targetPath.toLowerCase();
  const lines = raw.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i] ?? "";
    if (!line.trim()) continue;
    if (/successfully processed|failed processing/i.test(line)) continue;
    // The first line starts with the queried path followed by whitespace.
    if (i === 0 && line.toLowerCase().startsWith(normalizedTarget)) {
      line = line.slice(targetPath.length);
    }
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Split on the last `:` before permission flags like `(OI)(CI)(F)`.
    const match = /^(.+?):(\([^)]+\).*)$/.exec(trimmed);
    if (!match) continue;
    const principal = match[1]!.trim();
    const perms = match[2]!.trim();
    if (!principal) continue;
    aces.push({ principal, perms });
  }

  if (aces.length === 0) {
    return {
      status: "unknown",
      broadPrincipals: [],
      detail: "Windows ACL 无法解析（未校验私有性）",
    };
  }

  const me = (currentUser ?? "").toLowerCase();
  const broad = new Set<string>();
  for (const ace of aces) {
    // Explicit Deny ACE does not grant access.
    if (/\(DENY\)|\(N\)/i.test(ace.perms)) continue;
    if (BROAD_PRINCIPALS.some((re) => re.test(ace.principal))) {
      broad.add(ace.principal);
      continue;
    }
    if (TRUSTED_SYSTEM_PRINCIPALS.some((re) => re.test(ace.principal))) continue;
    if (me) {
      const lower = ace.principal.toLowerCase();
      const short = lower.includes("\\") ? lower.slice(lower.lastIndexOf("\\") + 1) : lower;
      if (lower === me || short === me) continue;
    }
    // Any other unexpected non-system user granting access is treated as broad.
    if (me) broad.add(ace.principal);
  }

  if (broad.size > 0) {
    const list = [...broad];
    return {
      status: "broad",
      broadPrincipals: list,
      detail: `Windows ACL 权限过宽: ${list.join(", ")}`,
    };
  }
  return {
    status: "private",
    broadPrincipals: [],
    detail: `Windows ACL private (${aces.length} ACEs)`,
  };
}

/** Inspect a path's Windows ACL via `icacls` (read-only). */
export async function inspectWindowsAcl(path: string): Promise<WindowsAclAssessment> {
  if (!isWindows()) {
    return { status: "unknown", broadPrincipals: [], detail: "not Windows" };
  }
  const res = await run(["icacls", path], { timeoutMs: 5000 });
  if (res.missing || res.timedOut || res.aborted || res.code !== 0) {
    return {
      status: "unknown",
      broadPrincipals: [],
      detail: "icacls 不可用或执行失败（Windows ACL 未校验）",
    };
  }
  let user = "";
  try {
    user = userInfo().username;
  } catch {}
  return parseIcaclsOutput(res.stdout, path, user);
}
