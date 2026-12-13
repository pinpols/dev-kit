import { statSync } from "node:fs";
import { join } from "node:path";
import { expandUser } from "../../core/config.ts";
import type { Args } from "../../core/policy.ts";
import type { Check } from "../../core/status.ts";

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** 检查项目根目录的构建清单和锁文件，不执行仓库脚本。 */
export function project(args: Args): Check[] {
  const root = expandUser(args.root);
  let isDir = false;
  try {
    isDir = statSync(root).isDirectory();
  } catch {}
  if (!isDir) return [{ name: "root", status: "ERROR", detail: "not a directory" }];
  const markers: [string, string[]][] = [
    ["pom.xml", ["mvnw"]],
    ["build.gradle", ["gradlew"]],
    ["build.gradle.kts", ["gradlew"]],
    ["pyproject.toml", ["uv.lock", "poetry.lock", "pdm.lock"]],
    ["package.json", ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"]],
  ];
  const rows: Check[] = [];
  for (const [name, locks] of markers) {
    if (isFile(join(root, name))) {
      const found = locks.filter((x) => isFile(join(root, x)));
      rows.push({
        name,
        status: found.length === 1 ? "OK" : "WARN",
        detail: found.join(", ") || "wrapper/lock not found",
      });
    }
  }
  return rows.length
    ? rows
    : [{ name: "project", status: "SKIP", detail: "no supported build manifest detected" }];
}
