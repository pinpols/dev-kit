/**
 * Replays the frozen behavioural-contract corpus (test/fixtures/golden/corpus.json)
 * against the TypeScript CLI. The corpus was frozen from Python V1.4 and now guards
 * CLI output drift; update it only when intentionally accepting a behaviour change.
 */
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import corpus from "./fixtures/golden/corpus.json";

// help text/usage formatting is intentionally not byte-compatible with argparse (design §17.12)
const LOOSE = new Set(["help_root", "help_skills_scan", "no_args_noninteractive"]);
// These shape-mode exit classes depend on the runner's installed tools, file
// permissions and disk state (design §17.12). The normalised JSON shape already
// catches crashes and usage errors; a WARN/OK flip on another machine is not a
// TS regression.
const ENV_EXIT = new Set([
  "network_proxy",
  "security_permissions",
  "mac_doctor",
  "postgres_doctor",
  "agent_list",
  "package_list",
]);
// corpus.json is key-sorted; cases are order-dependent (legacy-py tests/golden/generate.py CASES order).
const ORDER = [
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
const ARGV_OVERRIDE: Record<string, string[]> = {
  storage_backup: ["storage", "backup", "--db-path", "{H}/d.db", "--json"],
};
const PORTED = new Set(ORDER);

const TS = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g;
const STAMP = /\d{8}-\d{6}(?:-[0-9a-f]{4,8})?/g;
const norm = (t: string, home: string) =>
  t.replaceAll(home, "<HOME>").replace(TS, "<TS>").replace(STAMP, "<STAMP>");

function setup() {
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

async function run(argv: string[], home: string) {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), ...argv], {
    env: {
      HOME: home,
      DEVKIT_HOME: home,
      PATH: "/usr/bin:/bin",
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

const shape = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.length
      ? [shape(v[0])]
      : []
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, shape(x)]),
        )
      : v === null
        ? "NoneType"
        : typeof v === "boolean"
          ? "bool"
          : typeof v === "number"
            ? Number.isInteger(v)
              ? "int"
              : "float"
            : "str";

const home = setup();
// Cases are order-dependent (the database is created by an earlier case).
const results: Record<string, { exit: number; stdout: string; stderr: string }> = {};
test("replay corpus", async () => {
  const ran: string[] = [];
  const cases = corpus.cases as Record<string, any>;
  expect([...ORDER].sort()).toEqual(Object.keys(cases).sort());
  for (const name of ORDER) {
    const c = cases[name];
    const argv: string[] = (ARGV_OVERRIDE[name] ?? (c.argv as string[])).map((a) =>
      a.replaceAll("{H}", home),
    );
    const r = await run(argv, home);
    results[name] = r;
    if (!PORTED.has(name)) continue;
    ran.push(name);
    if (c.mode === "shape") {
      if (!ENV_EXIT.has(name)) expect(Math.min(r.exit, 1), name).toBe(c.exit_class);
      let out: unknown = "not-json";
      try {
        out = shape(JSON.parse(r.stdout));
      } catch {}
      expect(out, name).toEqual(c.stdout_shape);
    } else if (LOOSE.has(name)) {
      expect(r.exit, name).toBe(c.exit);
    } else {
      expect(r.exit, name).toBe(c.exit);
      expect(norm(r.stdout, home), name).toBe(c.stdout);
      expect(norm(r.stderr, home), name).toBe(c.stderr);
    }
  }
  expect(ran.length).toBeGreaterThan(0);
}, 120_000);
