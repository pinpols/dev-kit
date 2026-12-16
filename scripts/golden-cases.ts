/**
 * Shared golden-corpus runner.
 *
 * `test/golden.test.ts` replays these cases as a frozen behavioural baseline;
 * `scripts/golden-accept.ts` can regenerate them through an explicit,
 * reviewable `--accept` step. Keep setup deterministic and free of user assets.
 */
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSafePath, isWindows } from "../src/core/platform.ts";

// help text/usage formatting is intentionally not byte-compatible with argparse (design §17.12)
export const LOOSE = new Set(["help_root", "help_skills_scan", "no_args_noninteractive"]);
// These shape-mode exit classes depend on the runner's installed tools, file
// permissions and disk state (design §17.12). The normalised JSON shape already
// catches crashes and usage errors; a WARN/OK flip on another machine is not a
// TS regression.
export const ENV_EXIT = new Set([
  "network_proxy",
  "security_permissions",
  "mac_doctor",
  "postgres_doctor",
  "agent_list",
  "package_list",
]);
// corpus.json is key-sorted; cases are order-dependent (legacy-py tests/golden/generate.py CASES order).
export const ORDER = [
  "version",
  "modules",
  "help_root",
  "help_skills_scan",
  "bad_arg",
  "no_args_noninteractive",
  "scan_inventory_json",
  "scan_inventory_plain",
  "scan_inventory_db",
  "reports_json",
  "reports_empty",
  "review_list",
  "isolate_list",
  "storage_status",
  "storage_check",
  "storage_prune_dry",
  "storage_restore_noyes",
  "status_json",
  "jar_check",
  "project_doctor",
  "git_status",
  "network_proxy",
  "security_permissions",
  "mac_doctor",
  "postgres_doctor",
  "agent_list",
  "package_list",
  "doctor_json",
  "storage_backup",
];
// the generator records a shortened argv for storage_backup; it really ran with these
export const ARGV_OVERRIDE: Record<string, string[]> = {
  storage_backup: ["storage", "backup", "--db-path", "{H}/d.db", "--json"],
};

const TS = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g;
const STAMP = /\d{8}-\d{6}(?:-[0-9a-f]{4,8})?/g;

export function normalizeGolden(text: string, home: string): string {
  let out = text.replaceAll("\r\n", "\n");
  // Handle native path, JSON-escaped backslashes, and forward-slash forms.
  if (home.includes("\\")) {
    out = out
      .replaceAll(home.replaceAll("\\", "\\\\"), "<HOME>")
      .replaceAll(home, "<HOME>")
      .replaceAll(home.replaceAll("\\", "/"), "<HOME>")
      .replace(/<HOME>(?:\\\\|\\|\/)([^\s"']+)/g, (_m, rest: string) => {
        return `<HOME>/${rest.replaceAll("\\\\", "/").replaceAll("\\", "/")}`;
      });
  } else {
    out = out.replaceAll(home, "<HOME>");
  }
  return out.replace(TS, "<TS>").replace(STAMP, "<STAMP>");
}

export function setupGoldenHome(): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "devkit-golden-")));
  const skill = (n: string) => `---\nname: ${n}\nlicense: MIT\n---\n\n# ${n}\n`;
  for (const [dir, name] of [
    ["alpha", "alpha"],
    ["beta", "beta"],
    ["beta-copy", "beta"],
  ] as const) {
    mkdirSync(join(home, "sk", dir), { recursive: true });
    writeFileSync(join(home, "sk", dir, "SKILL.md"), skill(name));
  }
  mkdirSync(join(home, "proj"));
  writeFileSync(join(home, "proj", "pom.xml"), "<project/>");
  writeFileSync(join(home, "x.jar"), "not a jar");
  mkdirSync(join(home, ".config/devkit"), { recursive: true });
  return home;
}

export interface GoldenResult {
  exit: number;
  stdout: string;
  stderr: string;
}

export async function runGoldenCase(argv: string[], home: string): Promise<GoldenResult> {
  const winSysEnv: Record<string, string> = {};
  if (isWindows()) {
    for (const k of ["SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP"]) {
      const v = process.env[k];
      if (v) winSysEnv[k] = v;
    }
  }
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), ...argv], {
    env: {
      ...winSysEnv,
      HOME: home,
      // os.homedir() reads USERPROFILE on Windows, so isolation needs both.
      USERPROFILE: home,
      DEVKIT_HOME: home,
      PATH: isWindows() ? defaultSafePath("win32") : "/usr/bin:/bin",
      CI: "",
      NO_COLOR: "1",
      LC_ALL: "C.UTF-8",
      TERM: "dumb",
    },
    cwd: home,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
  ]);
  return { exit: await p.exited, stdout, stderr };
}

/** Python-json-like shape signature used by `mode: "shape"` cases. */
export function shape(v: unknown): unknown {
  if (Array.isArray(v)) return v.length ? [shape(v[0])] : [];
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, x]) => [k, shape(x)]),
    );
  }
  if (v === null) return "NoneType";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "float";
  return "str";
}
