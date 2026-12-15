/** Observe PATH entries without running third-party tools. */
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, normalize, sep } from "node:path";
import { defaultSafePath, isWindows } from "../../core/platform.ts";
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

/** Windows resolves executables through PATHEXT (codex -> codex.exe/.cmd/...). */
function pathExtensions(): string[] {
  return (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext.startsWith("."));
}

/** Concrete file names to look for in one PATH directory. */
function candidateNames(name: string): string[] {
  if (!isWindows()) return [name];
  const extensions = pathExtensions();
  const lower = name.toLowerCase();
  if (extensions.some((ext) => lower.endsWith(ext))) return [name];
  return extensions.map((ext) => `${name}${ext}`);
}

/** PATH entries may be quoted on Windows (`"C:\Program Files\tools"`). */
function pathEntries(raw: string): string[] {
  return raw
    .split(delimiter)
    .map((entry) => entry.replace(/^"(.*)"$/u, "$1"))
    .filter((entry) => entry !== "");
}

export function inspectPath(names: readonly string[], duplicates = false): Check[] {
  const checks: Check[] = [];
  const folders = pathEntries(process.env.PATH ?? defaultSafePath());
  for (const name of names) {
    const paths = new Map<string, string>();
    let shims = 0;
    let skipped = 0;
    for (const folder of folders) {
      if (!isAbsolute(folder)) {
        skipped += 1;
        continue;
      }
      const file = candidateNames(name)
        .map((candidate) => join(folder, candidate))
        .find((candidate) => isFile(candidate) && executable(candidate));
      if (!file) continue;
      if (normalize(file).split(sep).includes("shims")) {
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
      const parts = resolved.split(sep);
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
