import { lstatSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Check } from "../../core/status.ts";

/** 仅检查 DevKit 配置和状态目录的权限位，不读取文件内容。 */
export function permissions(): Check[] {
  const rows: Check[] = [];
  for (const name of [".config/devkit", ".local/share/devkit", ".cache/devkit"]) {
    const path = join(homedir(), name);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        rows.push({ name, status: "SKIP", detail: "missing" });
      } else {
        rows.push({ name, status: "ERROR", detail: "unreadable" });
      }
      continue;
    }
    const mode = st.mode & 0o777;
    let isDir = false;
    try {
      isDir = statSync(path).isDirectory();
    } catch {}
    rows.push({
      name,
      status: mode & 0o077 || st.isSymbolicLink() || !isDir ? "WARN" : "OK",
      detail: `0o${mode.toString(8)}`,
    });
  }
  return rows;
}
