/**
 * Offline, read-only local secret scanner built on `src/core/redact.ts`.
 *
 * Security invariants:
 *   - NEVER returns or prints raw secret values — every finding contains only
 *     relative file path, line number, rule label, and a redacted preview.
 *   - Skips `.git`, `node_modules`, `dist`, `target`, symlinks, binary files,
 *     and files larger than 512 KB.
 */
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

export interface SecretFinding {
  file: string;
  line: number;
  kind: string;
}

export interface SecretScanSkipped {
  symlinks: number;
  binary: number;
  tooLarge: number;
  depthLimit: number;
  empty: number;
  longLines: number;
  placeholders: number;
}

export interface SecretScanResult {
  findings: SecretFinding[];
  filesScanned: number;
  truncated: boolean;
  rootError?: string;
  readErrors: number;
  skipped: SecretScanSkipped;
}

interface SecretRule {
  kind: string;
  re: RegExp;
}

const RULES: readonly SecretRule[] = [
  { kind: "private-key", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { kind: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: "github-token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { kind: "api-key", re: /\b(?:sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,})\b/ },
  { kind: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/ },
  {
    kind: "url-credential",
    re: /\b(?:postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?|https?):\/\/[^:\s/@]+:[^@\s/]{4,}@[^\s/]+/i,
  },
];

const SKIP_DIRS = new Set([
  ".git",
  ".cache",
  ".local",
  ".m2",
  ".gradle",
  ".npm",
  ".bun",
  ".Trash",
  "Library",
  "Applications",
  "Movies",
  "Music",
  "Pictures",
  "node_modules",
  "dist",
  "build",
  "target",
  ".venv",
  "__pycache__",
  ".next",
  "coverage",
]);

const BINARY_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".zip",
  ".gz",
  ".tar",
  ".jar",
  ".class",
  ".woff",
  ".woff2",
  ".ttf",
  ".db",
  ".sqlite",
  ".exe",
  ".dylib",
  ".so",
]);

const MAX_FILE_BYTES = 512 * 1024;
const MAX_FINDINGS = 100;

const PLACEHOLDER_HOSTS = new Set(["example.com", "foo.com", "bar.com"]);

function hasPlaceholderHost(line: string): boolean {
  const urls = line.match(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>]+/gi);
  if (!urls) return false;
  for (const candidate of urls) {
    try {
      const host = new URL(candidate).hostname.toLowerCase();
      if (PLACEHOLDER_HOSTS.has(host)) return true;
      for (const placeholder of PLACEHOLDER_HOSTS) {
        if (host.endsWith(`.${placeholder}`)) return true;
      }
    } catch {
      // ignore malformed URL candidates
    }
  }
  return false;
}

function isPlaceholderLine(line: string): boolean {
  return (
    line.includes("REDACTED") ||
    hasPlaceholderHost(line) ||
    line.includes("host:port") ||
    /\/\/(?:user|username|foo):(?:pass|password|bar|secret)@/i.test(line) ||
    line.includes("your_") ||
    line.includes("YOUR_") ||
    line.includes("<token>") ||
    line.includes("<key>")
  );
}

export function scanTextForSecrets(
  relPath: string,
  content: string,
  stats?: Pick<SecretScanSkipped, "longLines" | "placeholders">,
): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line) continue;
    if (line.length > 4000) {
      if (stats) stats.longLines++;
      continue;
    }
    if (isPlaceholderLine(line)) {
      if (stats) stats.placeholders++;
      continue;
    }
    for (const rule of RULES) {
      if (rule.re.test(line)) {
        findings.push({
          file: relPath,
          line: i + 1,
          kind: rule.kind,
        });
        break;
      }
    }
  }
  return findings;
}

export function scanDirectoryForSecrets(
  baseDir: string,
  opts: { maxDepth?: number; maxFindings?: number } = {},
): SecretScanResult {
  const maxDepth = opts.maxDepth ?? 6;
  const cap = opts.maxFindings ?? MAX_FINDINGS;
  const findings: SecretFinding[] = [];
  let filesScanned = 0;
  let truncated = false;
  let readErrors = 0;
  const skipped: SecretScanSkipped = {
    symlinks: 0,
    binary: 0,
    tooLarge: 0,
    depthLimit: 0,
    empty: 0,
    longLines: 0,
    placeholders: 0,
  };

  let root: string;
  try {
    root = realpathSync(baseDir);
    if (!statSync(root).isDirectory()) {
      return {
        findings,
        filesScanned,
        truncated,
        rootError: "目标路径不是目录",
        readErrors,
        skipped,
      };
    }
    // Verify root is readable upfront so permission errors on root return rootError.
    readdirSync(root);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    const msg =
      code === "ENOENT"
        ? "根目录不存在"
        : code === "EACCES" || code === "EPERM"
          ? "根目录无读取权限"
          : "根目录无法访问";
    return { findings, filesScanned, truncated, rootError: msg, readErrors, skipped };
  }

  const visit = (dir: string, depth: number) => {
    if (findings.length >= cap) {
      truncated = true;
      return;
    }
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      readErrors++;
      return;
    }
    for (const name of names) {
      if (findings.length >= cap) {
        truncated = true;
        return;
      }
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(full);
      } catch {
        readErrors++;
        continue;
      }
      if (st.isSymbolicLink()) {
        skipped.symlinks++;
        continue;
      }
      if (st.isDirectory()) {
        if (depth < maxDepth) {
          visit(full, depth + 1);
        } else {
          skipped.depthLimit++;
        }
        continue;
      }
      if (!st.isFile()) continue;
      if (st.size === 0) {
        skipped.empty++;
        continue;
      }
      if (st.size > MAX_FILE_BYTES) {
        skipped.tooLarge++;
        continue;
      }
      if (BINARY_EXTS.has(extname(name).toLowerCase())) {
        skipped.binary++;
        continue;
      }

      let buf: Buffer;
      try {
        buf = readFileSync(full);
      } catch {
        readErrors++;
        continue;
      }
      // Skip binary files containing NUL bytes
      if (buf.includes(0)) {
        skipped.binary++;
        continue;
      }
      filesScanned++;
      const rel = relative(root, full);
      for (const f of scanTextForSecrets(rel, buf.toString("utf8"), skipped)) {
        if (findings.length >= cap) {
          truncated = true;
          break;
        }
        findings.push(f);
      }
    }
  };

  visit(root, 0);
  return { findings, filesScanned, truncated, readErrors, skipped };
}
