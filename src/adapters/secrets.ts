/**
 * Offline, read-only local secret scanner built on `src/core/redact.ts`.
 *
 * Security invariants:
 *   - NEVER returns or prints raw secret values — every finding contains only
 *     relative file path, line number, rule label, and a redacted preview.
 *   - Skips `.git`, `node_modules`, `dist`, `target`, symlinks, binary files,
 *     and files larger than 512 KB.
 */
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { redactSecrets } from "../core/redact.ts";

export interface SecretFinding {
  file: string;
  line: number;
  kind: string;
  preview: string;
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

function isPlaceholderLine(line: string): boolean {
  return (
    line.includes("REDACTED") ||
    line.includes("example.com") ||
    line.includes("foo.com") ||
    line.includes("bar.com") ||
    line.includes("host:port") ||
    /\/\/(?:user|username|foo):(?:pass|password|bar|secret)@/i.test(line) ||
    line.includes("your_") ||
    line.includes("YOUR_") ||
    line.includes("<token>") ||
    line.includes("<key>")
  );
}

export function scanTextForSecrets(relPath: string, content: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line || line.length > 4000 || isPlaceholderLine(line)) continue;
    for (const rule of RULES) {
      if (rule.re.test(line)) {
        const safePreview = redactSecrets(line.trim()).slice(0, 80);
        findings.push({
          file: relPath,
          line: i + 1,
          kind: rule.kind,
          preview: safePreview,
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
): { findings: SecretFinding[]; filesScanned: number; truncated: boolean } {
  const maxDepth = opts.maxDepth ?? 6;
  const cap = opts.maxFindings ?? MAX_FINDINGS;
  const findings: SecretFinding[] = [];
  let filesScanned = 0;
  let truncated = false;

  let root: string;
  try {
    root = realpathSync(baseDir);
  } catch {
    return { findings, filesScanned, truncated };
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
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (depth < maxDepth) visit(full, depth + 1);
        continue;
      }
      if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) continue;
      if (BINARY_EXTS.has(extname(name).toLowerCase())) continue;

      let buf: Buffer;
      try {
        buf = readFileSync(full);
      } catch {
        continue;
      }
      // Skip binary files containing NUL bytes
      if (buf.includes(0)) continue;
      filesScanned++;
      const rel = relative(root, full);
      for (const f of scanTextForSecrets(rel, buf.toString("utf8"))) {
        if (findings.length >= cap) {
          truncated = true;
          break;
        }
        findings.push(f);
      }
    }
  };

  visit(root, 0);
  return { findings, filesScanned, truncated };
}
