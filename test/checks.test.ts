import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { checksum, MIGRATIONS } from "../src/core/db.ts";
import { writeReport } from "../src/core/report.ts";
import { isolatedHome, posixModes, windows } from "./helpers/platform.ts";

const MAIN = join(import.meta.dir, "../src/main.ts");
const BASE_PATH = process.platform === "win32" ? (process.env.PATH ?? "") : "/usr/bin:/bin";
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "devkit-checks-")));

async function devctl(argv: string[], env: Record<string, string> = {}, home = tmp()) {
  const p = Bun.spawn([process.execPath, MAIN, ...argv], {
    env: isolatedHome(home, { PATH: BASE_PATH, ...env }),
    cwd: home,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
  ]);
  return { code: await p.exited, out, err, home };
}

test("path alias, shim and distinct targets", async () => {
  const t = tmp();
  const folders = ["a", "b", "shims", "c"].map((n) => {
    mkdirSync(join(t, n));
    return join(t, n);
  });
  // Windows resolves `codex` through PATHEXT, so the fixture must be named
  // like an installed executable there.
  const tool = windows ? "codex.exe" : "codex";
  for (const i of [0, 2, 3]) {
    writeFileSync(join(folders[i]!, tool), "must not run");
    chmodSync(join(folders[i]!, tool), 0o700);
  }
  symlinkSync(join(folders[0]!, tool), join(folders[1]!, tool));
  const r = await devctl(["agent", "duplicates", "--json"], { PATH: folders.join(delimiter) });
  expect(r.code).toBe(1);
  const row = JSON.parse(r.out).checks.find((c: any) => c.name === "codex");
  expect(row.detail).toContain("targets=2, shims=1");
  // The leaf must still run after the agent check; WARN (exit 1) is allowed
  // because the runner's own PATH may contain duplicate/shimmed tools.
  const list = await devctl(["package", "list", "--plain"]);
  expect([0, 1]).toContain(list.code);
  expect(list.out).toContain("git");
});

test("local git and permissions", async () => {
  const t = tmp();
  Bun.spawnSync(["git", "init", "-q", t]);
  const env = { PATH: BASE_PATH };
  let r = await devctl(["git", "status", "--root", t, "--json"], env);
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out).checks[0].detail).toBe("1");
  if (posixModes) {
    const dir = join(t, ".config/devkit");
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o755);
    writeFileSync(join(dir, "secret"), "private-marker");
    r = await devctl(["security", "permissions", "--json"], {}, t);
    expect(r.code).toBe(1);
    expect(r.out).not.toContain("private-marker");
  } else {
    // Windows inspects real ACL via icacls (OK when private, WARN when broad, INFO when unavailable).
    const dir = join(t, ".config/devkit");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "secret"), "private-marker");
    r = await devctl(["security", "permissions", "--json"], {}, t);
    expect([0, 1]).toContain(r.code);
    expect(r.out).toContain("ACL");
    expect(r.out).not.toContain("private-marker");
  }
});

test("jar, mac, proxy", async () => {
  const t = tmp();
  const jar = join(t, "app.jar");
  // minimal ZIP with two stored entries
  const entry = (name: string, off: number) => {
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(n.length, 28);
    cd.writeUInt32LE(off, 42);
    return { l: Buffer.concat([local, n]), c: Buffer.concat([cd, n]) };
  };
  const e1 = entry("META-INF/MANIFEST.MF", 0);
  const e2 = entry("a.class", e1.l.length);
  const cd = Buffer.concat([e1.c, e2.c]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(2, 8);
  eocd.writeUInt16LE(2, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(e1.l.length + e2.l.length, 16);
  writeFileSync(jar, Buffer.concat([e1.l, e2.l, cd, eocd]));
  expect((await devctl(["java", "jar-check", jar, "--json"], {}, t)).code).toBe(0);
  expect([0, 1]).toContain((await devctl(["mac", "doctor", "--json"], {}, t)).code);
  const r = await devctl(["network", "proxy", "--json"], { HTTPS_PROXY: "private-marker" }, t);
  expect(r.code).toBe(0);
  expect(r.out).not.toContain("private-marker");
});

test("project, postgres and backup", async () => {
  const t = tmp();
  const db = join(t, "test.db");
  const conn = new Database(db);
  conn.run("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT)");
  MIGRATIONS.forEach((m, i) => {
    conn.run("INSERT INTO schema_migrations VALUES (?, ?)", [i + 1, checksum(m)]);
  });
  conn.close();
  chmodSync(db, 0o600);
  let r = await devctl(["backup", "verify", db, "--json"], {}, t);
  if (posixModes) {
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).checks[1].detail).toBe("0o600");
  } else {
    expect([0, 1]).toContain(r.code);
    expect(["OK", "WARN", "INFO"]).toContain(JSON.parse(r.out).checks[1].status);
    expect(JSON.parse(r.out).checks[1].detail).toContain("ACL");
  }
  const bad = join(t, "bad.db");
  const c2 = new Database(bad);
  c2.run("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT)");
  c2.run("INSERT INTO schema_migrations VALUES (1, 'x')");
  c2.close();
  expect((await devctl(["backup", "verify", bad, "--json"], {}, t)).code).not.toBe(0);
  expect((await devctl(["backup", "verify", join(t, "none.db"), "--json"], {}, t)).code).toBe(3);
  expect([0, 1]).toContain((await devctl(["postgres", "doctor", "--json"], {}, t)).code);
  writeFileSync(join(t, "pom.xml"), "");
  r = await devctl(["project", "doctor", "--root", t, "--report", "--output-dir", t], {}, t);
  expect(r.code).toBe(1);
  expect(readdirSync(t).some((n) => n.startsWith("devkit-project-"))).toBe(true);
});

test("report escapes and neutralises formulas", () => {
  const t = tmp();
  const p = writeReport([{ name: "<script>", status: "WARN", detail: "=1+1" }], t);
  expect(readFileSync(join(p, "index.html"), "utf8")).toContain("&lt;script&gt;");
  expect(readFileSync(join(p, "results.csv"), "utf8")).toContain("'=1+1");
});

test("doctor --json lists 9 checks", async () => {
  const r = await devctl(["doctor", "--json"]);
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out).checks.length).toBe(9);
});

test("modules lists the full business module surface", async () => {
  const r = await devctl(["modules"]);
  expect(r.code).toBe(0);
  expect(r.out).toContain(
    [
      "skills: scan/review/isolate/reports/unify/diff/verify/collisions",
      "backup: verify/list",
      "postgres: doctor",
      "project: doctor/audit",
      "java: doctor/jar-check",
      "mac: doctor/disk/startup/containers/clean-preview/clean",
      "network: proxy/dns",
      "git: status/worktrees/branches/conflicts/overview",
      "security: permissions/ports/secrets/staged/dotfiles",
      "agent: list/duplicates/doctor/privacy/mcp/rules/context/drift/auth/workspaces",
      "package: list/duplicates/runtimes",
    ].join("\n"),
  );
});

test("every check leaf has --help", async () => {
  for (const argv of [
    ["backup", "verify"],
    ["java", "jar-check"],
    ["git", "status"],
    ["agent", "list"],
  ]) {
    const r = await devctl([...argv, "--help"]);
    expect(r.code).toBe(0);
    expect(r.out.length).toBeGreaterThan(0);
  }
});
