/** Observe PATH entries without running third-party tools. */
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import type { Check } from "../../core/status.ts";

export const TOOLS = [
  "brew",
  "mise",
  "npm",
  "uv",
  "pipx",
  "python3",
  "node",
  "java",
  "git",
  "psql",
] as const;

const DEFPATH = ":/bin:/usr/bin";
const ORIGINS = ["Cellar", "Homebrew", "mise", "node_modules", "uv", "pipx"];

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function executable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function inspectPath(names: readonly string[], duplicates = false): Check[] {
  const checks: Check[] = [];
  const folders = (process.env.PATH ?? DEFPATH).split(":");
  for (const name of names) {
    const paths = new Map<string, string>();
    let shims = 0;
    let skipped = 0;
    for (const folder of folders) {
      if (!isAbsolute(folder)) {
        skipped += 1;
        continue;
      }
      const file = join(folder, name);
      if (!isFile(file) || !executable(file)) continue;
      if (normalize(file).split("/").includes("shims")) {
        shims += 1;
        continue;
      }
      let resolved: string;
      let key: string;
      try {
        resolved = realpathSync(file);
        const st = statSync(resolved, { bigint: true });
        key = `${st.dev}:${st.ino}`;
      } catch {
        skipped += 1;
        continue;
      }
      const parts = resolved.split("/");
      paths.set(key, ORIGINS.find((x) => parts.includes(x)) ?? "unknown");
    }
    const state = paths.size > 1 || skipped ? "WARN" : paths.size && !shims ? "OK" : "SKIP";
    if (duplicates && state === "OK") continue;
    checks.push({
      name,
      status: state,
      detail: `PATH targets=${paths.size}, shims=${shims}, skipped=${skipped}, origin hints=${[...paths.values()].join(",") || "-"}`,
    });
  }
  return checks.length
    ? checks
    : [{ name: "PATH", status: "OK", detail: "no duplicate targets among selected tools" }];
}
