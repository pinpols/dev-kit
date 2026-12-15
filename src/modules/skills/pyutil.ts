/**
 * Small Python-compatible helpers (pathlib / os.walk / sorted semantics) used by
 * the skills inventory and source checks. Paths are kept as forward-slash
 * strings on every platform: Windows accepts `/` in fs calls, and a single
 * canonical separator keeps stored paths, DB keys and prefix checks consistent
 * (the Python port emitted POSIX strings; that stays the wire format).
 */

import type { Stats } from "node:fs";
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { cwd } from "node:process";
import { pyRepr } from "./models.ts";

const WINDOWS = process.platform === "win32";
const DRIVE_PREFIX = /^[A-Za-z]:[\\/]/;
const UNC_PREFIX = /^[\\/]{2}[^\\/]/;

/**
 * Treat `\` as a separator when the OS says so, or when the string is
 * unmistakably a Windows path (`C:\...`, `\\server\share`). On POSIX a lone
 * backslash stays part of the file name.
 */
function isWindowsStyle(p: string): boolean {
  return WINDOWS || DRIVE_PREFIX.test(p) || UNC_PREFIX.test(p);
}

/** Canonical separator for path strings: always `/`. */
function toSlashes(p: string): string {
  return isWindowsStyle(p) ? p.replaceAll("\\", "/") : p;
}

/** `PurePath.is_absolute()` for POSIX roots and Windows drives/UNC. */
export function pyIsAbsolute(p: string): boolean {
  const s = toSlashes(p);
  return s.startsWith("/") || /^[A-Za-z]:\//.test(s);
}

/** Compare strings by code point, like Python str ordering. */
export function cmpCodePoints(a: string, b: string): number {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done || y.done) return x.done === y.done ? 0 : x.done ? -1 : 1;
    const cx = x.value.codePointAt(0) as number;
    const cy = y.value.codePointAt(0) as number;
    if (cx !== cy) return cx < cy ? -1 : 1;
  }
}

/** sorted(set(items)) */
export function sortedUnique(items: Iterable<string>): string[] {
  return [...new Set(items)].sort(cmpCodePoints);
}

/** Lexical normalization like pathlib.PurePath(str(p)), emitted with `/`. */
export function pyNormPath(p: string): string {
  const slashed = toSlashes(p);
  const drive = DRIVE_PREFIX.exec(slashed)?.[0].slice(0, 2) ?? "";
  const rest = drive ? slashed.slice(drive.length) : slashed;
  const absolute = rest.startsWith("/");
  const parts = rest.split("/").filter((s) => s !== "" && s !== ".");
  const joined = parts.join("/");
  if (drive) return joined ? `${drive}/${joined}` : `${drive}/`;
  if (absolute) return joined ? `/${joined}` : "/";
  return joined || ".";
}

/** pathlib `base / child` (child absolute replaces base). */
export function pyJoin(base: string, child: string): string {
  if (pyIsAbsolute(child)) return pyNormPath(child);
  return pyNormPath(`${pyNormPath(base)}/${child}`);
}

export function pyBasename(p: string): string {
  const parts = toSlashes(p)
    .split("/")
    .filter((s) => s !== "" && s !== ".");
  return parts.length ? (parts[parts.length - 1] as string) : "";
}

export function pyParts(p: string): string[] {
  const slashed = toSlashes(p);
  const drive = /^[A-Za-z]:/.exec(slashed)?.[0] ?? "";
  const rest = drive ? slashed.slice(drive.length) : slashed;
  const parts = rest.split("/").filter((s) => s !== "" && s !== ".");
  if (drive) return [drive, ...parts];
  return rest.startsWith("/") ? ["/", ...parts] : parts;
}

/** `path == root or root in path.parents` (lexical). */
export function pyIsUnder(path: string, root: string): boolean {
  const a = pyNormPath(path);
  const b = pyNormPath(root);
  if (a === b) return true;
  const prefix = b.endsWith("/") ? b : `${b}/`;
  return a.startsWith(prefix);
}

/** Path.relative_to(base) as a posix string (path must be under base). */
export function pyRelative(path: string, base: string): string {
  const a = pyNormPath(path);
  const b = pyNormPath(base);
  if (a === b) return ".";
  const prefix = b.endsWith("/") ? b : `${b}/`;
  return a.slice(prefix.length);
}

/** Path.resolve(strict=False). */
export function pyResolve(p: string): string {
  const abs = pyNormPath(pyIsAbsolute(p) ? p : `${cwd()}/${p}`);
  const tail: string[] = [];
  let current = abs;
  for (;;) {
    try {
      const real = realpathSync(current);
      return pyNormPath([real, ...tail.reverse()].join("/"));
    } catch {
      const idx = current.lastIndexOf("/");
      if (idx <= 0) return abs;
      tail.push(current.slice(idx + 1));
      current = current.slice(0, idx);
    }
  }
}

const STRERROR: Record<string, string> = {
  EPERM: "Operation not permitted",
  ENOENT: "No such file or directory",
  EIO: "Input/output error",
  EACCES: "Permission denied",
  ENOTDIR: "Not a directory",
  EISDIR: "Is a directory",
  ELOOP: "Too many levels of symbolic links",
  ENAMETOOLONG: "File name too long",
  ENOTEMPTY: "Directory not empty",
  EBUSY: "Resource busy",
  EEXIST: "File exists",
  EMFILE: "Too many open files",
  ENXIO: "Device not configured",
};

/** str(OSError) as Python would print it: "[Errno 2] No such file or directory: '/x'". */
export function pyOsError(error: unknown, filename: string): string {
  const e = error as NodeJS.ErrnoException;
  const code = e?.code;
  if (typeof code === "string" && STRERROR[code] !== undefined) {
    const errno = Math.abs(e.errno ?? 0);
    return `[Errno ${errno}] ${STRERROR[code]}: ${pyRepr(filename)}`;
  }
  return `${e?.message ?? String(error)}`;
}

export function isOsError(error: unknown): boolean {
  return typeof (error as NodeJS.ErrnoException)?.code === "string";
}

/** Path.exists(): follows symlinks, any OSError means False. */
export function exists(p: string): boolean {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}

function tryStat(p: string): Stats | null {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

export const isDir = (p: string) => tryStat(p)?.isDirectory() ?? false;
export const isFile = (p: string) => tryStat(p)?.isFile() ?? false;

export function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * os.scandir() split like os.walk: `dirs` are entries whose is_dir() (following
 * symlinks) is true, `files` everything else. Order is the OS directory order.
 * Throws the underlying OSError when the directory cannot be listed.
 */
export function scanDir(dir: string): { dirs: string[]; files: string[] } {
  const names = readdirSync(dir);
  const dirs: string[] = [];
  const files: string[] = [];
  for (const name of names) {
    if (isDir(`${dir === "/" ? "" : dir}/${name}`)) dirs.push(name);
    else files.push(name);
  }
  return { dirs, files };
}

/** Stream a file in 1 MiB chunks. */
export function readChunks(file: string, onChunk: (chunk: Uint8Array) => void): void {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      onChunk(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
}

/** json.dumps(str, ensure_ascii=True) */
export function jsonAsciiString(text: string): string {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const ch = text[i] as string;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (c >= 0x20 && c <= 0x7e) out += ch;
    else out += `\\u${c.toString(16).padStart(4, "0")}`;
  }
  return `${out}"`;
}

/** str.splitlines() */
export function pySplitlines(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  let i = 0;
  const breaks = new Set([
    "\n",
    "\r",
    "\v",
    "\f",
    "\x1c",
    "\x1d",
    "\x1e",
    "\x85",
    "\u2028",
    "\u2029",
  ]);
  while (i < text.length) {
    const ch = text[i] as string;
    if (breaks.has(ch)) {
      out.push(text.slice(start, i));
      if (ch === "\r" && text[i + 1] === "\n") i++;
      start = i + 1;
    }
    i++;
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

/** f"{x:.1f}" with round-half-even on exact ties. */
export function pyFixed1(x: number): string {
  const quad = x * 4;
  if (Number.isInteger(quad) && Math.abs(quad) % 2 === 1) {
    const n = Math.floor(x * 10);
    const even = n % 2 === 0 ? n : n + 1;
    return (even / 10).toFixed(1);
  }
  return x.toFixed(1);
}
