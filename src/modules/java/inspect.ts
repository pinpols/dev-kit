import { readFileSync, statSync } from "node:fs";
import { expandUser } from "../../core/config.ts";
import type { Args } from "../../core/policy.ts";
import type { Check } from "../../core/status.ts";
import { inspectPath } from "../package/inspect.ts";

export function javaTools(): Check[] {
  return inspectPath(["java", "javac", "mvn", "gradle"]);
}

class BadZip extends Error {}

/** Names from the ZIP central directory (like Python's ZipFile.namelist). */
function zipNames(buf: Buffer): string[] {
  const minEocd = 22;
  let eocd = -1;
  for (let i = buf.length - minEocd; i >= Math.max(0, buf.length - minEocd - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new BadZip("no EOCD");
  const total = buf.readUInt16LE(eocd + 10);
  const size = buf.readUInt32LE(eocd + 12);
  const offset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw new BadZip("zip64 unsupported");
  }
  const concat = eocd - size - offset;
  if (concat < 0) throw new BadZip("bad offset");
  let pos = offset + concat;
  const end = pos + size;
  const names: string[] = [];
  while (pos < end) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new BadZip("bad central directory");
    }
    const flags = buf.readUInt16LE(pos + 8);
    const n = buf.readUInt16LE(pos + 28);
    const m = buf.readUInt16LE(pos + 30);
    const k = buf.readUInt16LE(pos + 32);
    const raw = buf.subarray(pos + 46, pos + 46 + n);
    names.push(raw.toString(flags & 0x800 ? "utf8" : "latin1"));
    pos += 46 + n + m + k;
  }
  return names;
}

/** 只读 JAR 目录，统计类和重复项，不解压、不执行。 */
export function jar(args: Args): Check[] {
  const path = expandUser(args.path);
  let isFile = false;
  try {
    isFile = statSync(path).isFile();
  } catch {}
  if (!isFile) return [{ name: "jar", status: "ERROR", detail: "not a file" }];
  let files: string[];
  try {
    files = zipNames(readFileSync(path));
  } catch (e) {
    if (e instanceof BadZip || e instanceof RangeError) {
      return [{ name: "jar", status: "ERROR", detail: "invalid ZIP directory" }];
    }
    throw e;
  }
  const classes = files.filter((n) => n.endsWith(".class"));
  const repeated = classes.length - new Set(classes).size;
  return [
    {
      name: "classes",
      status: repeated || !classes.length ? "WARN" : "OK",
      detail: `count=${classes.length} duplicate=${repeated}`,
    },
    {
      name: "manifest",
      status: files.includes("META-INF/MANIFEST.MF") ? "OK" : "WARN",
      detail: "META-INF/MANIFEST.MF",
    },
  ];
}
