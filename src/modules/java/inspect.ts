import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expandUser } from "../../core/config.ts";
import type { Args } from "../../core/policy.ts";
import { run, which } from "../../core/runner.ts";
import type { Check } from "../../core/status.ts";
import { inspectPath } from "../package/inspect.ts";

export function parseJavaMajor(text: string): number | null {
  const m = text.match(/version "(?:1\.)?(\d+)/);
  return m ? Number(m[1]) : null;
}

export function parsePomJavaVersion(xml: string): number | null {
  for (const tag of ["java.version", "maven.compiler.release", "maven.compiler.source"]) {
    const m = xml.match(new RegExp(`<${tag}>\\s*(?:1\\.)?(\\d+)\\s*</${tag}>`));
    if (m) return Number(m[1]);
  }
  return null;
}

export async function javaTools(): Promise<Check[]> {
  const rows = inspectPath(["java", "javac", "mvn", "gradle"]);

  let javaMajor: number | null = null;
  if (which("java")) {
    const r = await run(["java", "-version"], { timeoutMs: 5000 });
    const text = `${r.stderr}\n${r.stdout}`;
    javaMajor = parseJavaMajor(text);
    const first = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (first) {
      rows.push({ name: "java-version", status: "OK", detail: first });
    }
  }

  const javaHome = process.env.JAVA_HOME;
  if (javaHome) {
    const valid = existsSync(join(javaHome, "bin", "java"));
    rows.push(
      valid
        ? { name: "JAVA_HOME", status: "OK", detail: javaHome }
        : {
            name: "JAVA_HOME",
            status: "WARN",
            detail: `${javaHome} (缺少 bin/java)`,
            hint: "请检查 ~/.zshrc 中的 JAVA_HOME 或用 mise 管理 JDK",
          },
    );
  }

  if (which("mvn")) {
    const r = await run(["mvn", "-v"], { timeoutMs: 5000 });
    const mvnJava = r.stdout.match(/Java version:\s*(?:1\.)?(\d+)/i);
    if (mvnJava) {
      const mvnMajor = Number(mvnJava[1]);
      if (javaMajor !== null && mvnMajor !== javaMajor) {
        rows.push({
          name: "mvn-jdk",
          status: "WARN",
          detail: `Maven 使用 JDK ${mvnMajor}，但 PATH java 为 JDK ${javaMajor}`,
          hint: "检查 JAVA_HOME 与 PATH 顺序，确保 Maven 与 java 版本一致",
        });
      }
    }
  }

  const pomPath = join(process.cwd(), "pom.xml");
  if (existsSync(pomPath)) {
    try {
      const pomMajor = parsePomJavaVersion(readFileSync(pomPath, "utf8"));
      if (pomMajor !== null && javaMajor !== null && pomMajor !== javaMajor) {
        rows.push({
          name: "pom-jdk",
          status: "WARN",
          detail: `pom.xml 要求 JDK ${pomMajor}，当前终端为 JDK ${javaMajor}`,
          hint: `建议切换至 JDK ${pomMajor}（例如 mise use java@${pomMajor}）`,
        });
      }
    } catch {}
  }

  return rows;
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
