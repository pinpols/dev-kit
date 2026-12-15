/**
 * Offline source verification for a discovered skill.
 *
 * No network calls, no signature magic: only local filesystem facts and the
 * minimal SKILL.md frontmatter needed to explain provenance.
 */
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isWindows } from "../../core/platform.ts";
import type { AgentRoot } from "./inventory.ts";
import { PY_WS, pyRepr, pyStrip, SourceAssessment, SourceStatus } from "./models.ts";
import {
  cmpCodePoints,
  exists,
  isDir,
  isOsError,
  isSymlink,
  pyBasename,
  pyFixed1,
  pyIsUnder,
  pyJoin,
  pyOsError,
  pyRelative,
  pyResolve,
  pySplitlines,
  scanDir,
} from "./pyutil.ts";

const URL_RE = new RegExp(`https?://[^${PY_WS})\\]>"']+`, "giu");
const FRONTMATTER_LIMIT = 32 * 1024;

export function parseFrontmatter(text: string): Record<string, string> {
  const lines = pySplitlines(text);
  if (lines.length === 0 || pyStrip(lines[0] as string) !== "---") return {};
  const result: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    if (pyStrip(line) === "---") break;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = pyStrip(line.slice(0, idx)).toLowerCase();
    const value = pyStrip(line.slice(idx + 1)).replace(/^["']+|["']+$/g, "");
    if (key && value) result[key] = value;
  }
  return result;
}

const readLossy = (path: string): string => readFileSync(path).toString("utf8");

/** Record remote presence only; never surface URLs that may hold tokens. */
function gitRemote(path: string): boolean {
  let text: string;
  try {
    text = readLossy(`${path}/.git/config`);
  } catch (exc) {
    if (isOsError(exc)) return false;
    throw exc;
  }
  return text.includes("[remote ") || text.includes("\nremote ");
}

function gitHead(path: string): string {
  let text: string;
  try {
    text = pyStrip(readLossy(`${path}/.git/HEAD`));
  } catch (exc) {
    if (isOsError(exc)) return "";
    throw exc;
  }
  if (text.startsWith("ref:")) {
    const ref = pyStrip(text.slice(text.indexOf(":") + 1));
    try {
      const buf = readFileSync(pyJoin(`${path}/.git`, ref));
      return pyStrip(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf));
    } catch (exc) {
      if (isOsError(exc)) return "";
      throw exc;
    }
  }
  return text;
}

function inside(path: string, roots: string[]): boolean {
  return roots.some((root) => pyIsUnder(path, root));
}

export interface SourceAsset {
  canonical_path: string;
}

export function assessSource(asset: SourceAsset, roots: (AgentRoot | string)[]): SourceAssessment {
  const assessment = new SourceAssessment();
  const path = asset.canonical_path;
  const resolvedRoots: string[] = [];
  for (const root of roots) {
    const raw = typeof root === "string" ? root : root.path;
    resolvedRoots.push(pyResolve(raw));
  }

  if (!exists(path)) {
    assessment.status = SourceStatus.BROKEN;
    assessment.reasons.push("canonical path does not exist");
    return assessment;
  }
  if (!isDir(path)) {
    assessment.status = SourceStatus.BROKEN;
    assessment.reasons.push("canonical path is not a directory");
    return assessment;
  }

  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(path);
  } catch (exc) {
    if (!isOsError(exc)) throw exc;
    assessment.status = SourceStatus.UNKNOWN;
    assessment.reasons.push(`cannot stat canonical path: ${pyOsError(exc, path)}`);
    return assessment;
  }

  // POSIX uid/mode bits are fabricated by libuv on Windows (everything reads
  // back as 0o666/0o777 owned by 0), so deriving "world-writable" or "not owned
  // by you" there would be a false SUSPICIOUS. Record the gap as an advisory
  // instead of silently claiming the check passed.
  const posixModes = !isWindows();
  if (posixModes) {
    assessment.owner_ok = st.uid === process.getuid?.();
    if (!assessment.owner_ok) assessment.reasons.push(`所有者 uid=${st.uid} 不是当前用户`);
  } else {
    assessment.owner_ok = true;
    assessment.advisories.push("POSIX 属主/权限位检查在 Windows 上不适用（由 ACL 决定，未校验）");
  }
  if (!inside(pyResolve(path), resolvedRoots)) {
    assessment.reasons.push("canonical path is outside configured skill roots");
  }
  if (posixModes && st.mode & 0o002) {
    assessment.writable_by_others = true;
    assessment.reasons.push("skill directory is world-writable");
  } else if (posixModes && st.mode & 0o020) {
    assessment.reasons.push("skill directory is group-writable");
  }
  if (posixModes && st.mode & 0o6000) {
    assessment.reasons.push("skill directory has setuid/setgid bits");
  }

  // os.walk(path, followlinks=False) without onerror: unreadable directories
  // are skipped silently.
  const walk = (dir: string): void => {
    let listing: { dirs: string[]; files: string[] };
    try {
      listing = scanDir(dir);
    } catch {
      return;
    }
    const { dirs, files } = listing;
    dirs.sort(cmpCodePoints);
    files.sort(cmpCodePoints);
    for (const name of [...dirs, ...files]) {
      const item = `${dir === "/" ? "" : dir}/${name}`;
      const rel = (): string => pyRelative(item, path);
      let itemSt: ReturnType<typeof lstatSync>;
      try {
        itemSt = lstatSync(item);
      } catch (exc) {
        assessment.reasons.push(`无法读取 ${rel()}: ${pyOsError(exc, item)}`);
        continue;
      }
      assessment.file_count += 1;
      if (name.startsWith(".")) assessment.hidden_files += 1;
      if (itemSt.isSymbolicLink()) {
        assessment.symlinks += 1;
        try {
          const target = realpathSync(item);
          if (!inside(target, [path])) {
            assessment.reasons.push(`符号链接越界: ${rel()} -> ${target}`);
          }
        } catch {
          assessment.reasons.push(`失效符号链接: ${rel()}`);
        }
        continue;
      }
      if (!(itemSt.isDirectory() || itemSt.isFile())) {
        assessment.special_files += 1;
        assessment.reasons.push(`特殊文件: ${rel()}`);
        continue;
      }
      if (itemSt.isFile()) {
        assessment.total_bytes += itemSt.size;
        if (posixModes) {
          if (itemSt.mode & 0o111) assessment.executable_files += 1;
          if (itemSt.mode & 0o022) assessment.reasons.push(`可被组/其他用户写入: ${rel()}`);
          if (itemSt.mode & 0o6000) assessment.reasons.push(`setuid/setgid 文件: ${rel()}`);
        }
      }
    }
    for (const name of dirs) {
      const sub = `${dir === "/" ? "" : dir}/${name}`;
      if (!isSymlink(sub)) walk(sub);
    }
  };
  walk(path);

  let front: Record<string, string> = {};
  try {
    const text = readLossy(`${path}/SKILL.md`);
    const head =
      text.length > FRONTMATTER_LIMIT
        ? Array.from(text).slice(0, FRONTMATTER_LIMIT).join("")
        : text;
    front = parseFrontmatter(head);
    assessment.external_urls = new Set(text.match(URL_RE) ?? []).size;
  } catch (exc) {
    if (!isOsError(exc)) throw exc;
    assessment.reasons.push(`cannot read SKILL.md: ${pyOsError(exc, `${path}/SKILL.md`)}`);
  }

  assessment.declared_name = front.name ?? "";
  assessment.declared_version = front.version ?? "";
  assessment.declared_license = front.license ?? "";
  assessment.allowed_tools = front["allowed-tools"] ?? "";
  const dirName = pyBasename(path);
  if (assessment.declared_name && assessment.declared_name !== dirName) {
    assessment.advisories.push(
      `frontmatter name=${pyRepr(assessment.declared_name)} 与目录名 ${pyRepr(dirName)} 不一致`,
    );
  }
  if (!assessment.declared_license) assessment.advisories.push("SKILL.md 未声明 license");
  const broadTools = new Set(["*", "bash", "shell", "write", "edit", "execute"]);
  const declaredTools = new Set(
    assessment.allowed_tools
      .split(new RegExp(`[,;\\[\\]${PY_WS}]+`, "u"))
      .map((t) => pyStrip(t).toLowerCase())
      .filter((t) => t),
  );
  if ([...declaredTools].some((t) => broadTools.has(t))) {
    assessment.advisories.push(`allowed-tools 声明较宽：${assessment.allowed_tools}`);
  }
  if (assessment.external_urls) {
    assessment.advisories.push(`包含 ${assessment.external_urls} 个外部 URL（未联网验证）`);
  }
  if (assessment.executable_files) {
    assessment.advisories.push(`包含 ${assessment.executable_files} 个可执行文件`);
  }
  if (assessment.hidden_files) {
    assessment.advisories.push(`包含 ${assessment.hidden_files} 个隐藏文件`);
  }
  if (assessment.symlinks) {
    assessment.advisories.push(`包含 ${assessment.symlinks} 个符号链接（不参与去重/缓存）`);
  }
  if (assessment.total_bytes > 10 * 1024 * 1024 || assessment.file_count > 2000) {
    assessment.large_asset = true;
    assessment.advisories.push(
      `LARGE_ASSET: ${assessment.file_count} 个文件 / ` +
        `${pyFixed1(assessment.total_bytes / (1024 * 1024))} MiB；仍会扫描，不跳过`,
    );
  }
  assessment.git_head = gitHead(path);
  assessment.git_remote = gitRemote(path);

  if (assessment.reasons.length === 0) {
    assessment.status = assessment.advisories.length
      ? SourceStatus.ADVISORY
      : SourceStatus.VERIFIED_LOCAL;
  } else {
    assessment.status = SourceStatus.SUSPICIOUS;
  }
  return assessment;
}
