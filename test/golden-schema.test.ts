/** DB schema contract baseline frozen from the Python V1.4 corpus (corpus.schema, migration_sha256). */
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import corpus from "./fixtures/golden/corpus.json";
import { isolatedHome } from "./helpers/platform.ts";

test("skills scan creates the same schema as Python", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "devkit-schema-")));
  mkdirSync(join(home, "sk", "alpha"), { recursive: true });
  writeFileSync(join(home, "sk", "alpha", "SKILL.md"), "---\nname: alpha\n---\n\n# alpha\n");
  const proc = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "../src/main.ts"),
      "skills",
      "scan",
      "--inventory-only",
      "--json",
      "--db-path",
      join(home, "d.db"),
      "--extra",
      join(home, "sk"),
      "--output-dir",
      join(home, "rep"),
    ],
    {
      env: isolatedHome(home, { PATH: "/usr/bin:/bin" }),
      cwd: home,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  await new Response(proc.stdout).text();
  expect(await proc.exited).toBe(0);

  const db = new Database(join(home, "d.db"), { readonly: true });
  const rows = db
    .query("select type,name,sql from sqlite_master where name not like 'sqlite_%' order by 1,2")
    .all() as { type: string; name: string; sql: string }[];
  const mig = db.query("select version,checksum from schema_migrations order by 1").all() as {
    version: number;
    checksum: string;
  }[];
  db.close();
  const dump = [
    ...rows.map((r) => [r.type, r.name, String(r.sql)]),
    ...mig.map((m) => ["migration", String(m.version), m.checksum]),
  ];
  // V3+ migrations are additive: every baseline V1/V2 schema row must remain intact.
  const dumpSet = new Set(dump.map((r) => JSON.stringify(r)));
  for (const row of corpus.schema) {
    expect(dumpSet.has(JSON.stringify(row)), `missing baseline row ${JSON.stringify(row)}`).toBe(
      true,
    );
  }
  expect(rows.some((r) => r.type === "table" && r.name === "command_usage")).toBe(true);
  expect(
    readdirSync(join(home, "rep")).map((n) =>
      n.replace(/\d{8}-\d{6}(?:-[0-9a-f]{4,8})?/, "<STAMP>"),
    ),
  ).toEqual(corpus.report_file_kinds);
});

test("embedded migrations match the corpus checksums", () => {
  const dir = join(import.meta.dir, "../src/migrations");
  const actual = Object.fromEntries(
    readdirSync(dir)
      .filter((n) => n.endsWith(".sql"))
      .sort()
      .map((n) => [
        n,
        createHash("sha256")
          .update(readFileSync(join(dir, n)))
          .digest("hex"),
      ]),
  );
  for (const [name, sha] of Object.entries(corpus.migration_sha256)) {
    expect(actual[name], name).toBe(sha);
  }
  expect(actual["003_command_usage.sql"]).toBeTruthy();
});
