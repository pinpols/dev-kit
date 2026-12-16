import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { Database } from "../src/core/db.ts";
import { run } from "../src/core/runner.ts";
import { backupPath, snapshot } from "../src/core/storage.ts";
import { listBackups } from "../src/modules/backup/inspect.ts";
import { conflicts } from "../src/modules/git/inspect.ts";
import { inspectLaunchAgents, parseLaunchAgentPlist } from "../src/modules/mac/inspect.ts";
import { dns, parseResolvConf } from "../src/modules/network/inspect.ts";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "devkit-new-checks-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

test("backup list reports empty, verified snapshot, and corrupt snapshot", () => {
  const dbPath = join(tmp, "devkit.db");
  const emptyRows = listBackups({ dbPath });
  expect(emptyRows[0]?.status).toBe("INFO");

  const db = new Database(dbPath).open();
  snapshot(db.conn, backupPath(dbPath));
  db.close();
  writeFileSync(join(tmp, "backups", "devkit.db-corrupt.db"), "not-a-sqlite-db");

  const rows = listBackups({ dbPath });
  expect(rows.length).toBe(2);
  expect(rows.some((r) => r.status === "OK" && r.detail.includes("schema verified"))).toBe(true);
  expect(rows.some((r) => r.status === "WARN" && r.name === "devkit.db-corrupt.db")).toBe(true);
});

test("backup list works via CLI dispatch with --json", async () => {
  const dbPath = join(tmp, "devkit.db");
  const res = await executeCaptured(buildRegistry(), [
    "backup",
    "list",
    "--db-path",
    dbPath,
    "--json",
  ]);
  expect(res.code).toBe(0);
  const parsed = JSON.parse(res.stdout);
  expect(parsed.checks[0].status).toBe("INFO");
});

test("git conflicts detects clean repo, merge conflict, and non-git dir", async () => {
  const notGit = await conflicts({ root: tmp });
  expect(notGit[0]?.status).toBe("ERROR");

  const repo = join(tmp, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    run(["git", "-C", repo, ...args], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });
  expect((await git("init", "-b", "main")).code).toBe(0);
  writeFileSync(join(repo, "f.txt"), "base\n");
  expect((await git("add", "f.txt")).code).toBe(0);
  expect((await git("commit", "-m", "base")).code).toBe(0);

  const clean = await conflicts({ root: repo });
  expect(clean).toEqual([
    { name: "conflicts", status: "OK", detail: "无进行中合并/变基，无未解决冲突文件" },
  ]);

  expect((await git("checkout", "-b", "feat")).code).toBe(0);
  writeFileSync(join(repo, "f.txt"), "feat\n");
  expect((await git("commit", "-am", "feat")).code).toBe(0);
  expect((await git("checkout", "main")).code).toBe(0);
  writeFileSync(join(repo, "f.txt"), "main\n");
  expect((await git("commit", "-am", "main")).code).toBe(0);
  // Intentional merge conflict.
  await git("merge", "feat");

  const conflicted = await conflicts({ root: repo });
  expect(conflicted.some((r) => r.name === "in-progress" && r.status === "WARN")).toBe(true);
  expect(
    conflicted.some(
      (r) => r.name === "conflict" && r.status === "WARN" && r.detail.includes("f.txt"),
    ),
  ).toBe(true);
});

test("mac startup inspects XML plists, missing targets, disabled items, and binary plists", () => {
  const dir = join(tmp, "LaunchAgents");
  mkdirSync(dir);
  const existingBin = join(tmp, "ok-bin");
  writeFileSync(existingBin, "bin");
  const missingBin = join(tmp, "gone-bin");

  writeFileSync(
    join(dir, "com.example.ok.plist"),
    `<?xml version="1.0"?><plist><dict><key>Label</key><string>com.example.ok</string><key>Program</key><string>${existingBin}</string></dict></plist>`,
  );
  writeFileSync(
    join(dir, "com.example.missing.plist"),
    `<?xml version="1.0"?><plist><dict><key>Label</key><string>com.example.missing</string><key>ProgramArguments</key><array><string>${missingBin}</string></array></dict></plist>`,
  );
  writeFileSync(
    join(dir, "com.example.disabled.plist"),
    `<?xml version="1.0"?><plist><dict><key>Label</key><string>com.example.disabled</string><key>Disabled</key><true/><key>Program</key><string>${missingBin}</string></dict></plist>`,
  );
  writeFileSync(join(dir, "com.example.bin.plist"), Buffer.from("bplist00\x00\x01"));

  expect(parseLaunchAgentPlist(Buffer.from("bplist00")).binary).toBe(true);
  const rows = inspectLaunchAgents([dir]);
  expect(rows.find((r) => r.name === "com.example.ok")?.status).toBe("OK");
  expect(rows.find((r) => r.name === "com.example.missing")?.status).toBe("WARN");
  expect(rows.find((r) => r.name === "com.example.disabled")?.status).toBe("INFO");
  expect(rows.find((r) => r.name === "com.example.bin")?.status).toBe("INFO");
  expect(inspectLaunchAgents([join(tmp, "empty")])[0]?.status).toBe("INFO");
});

test("network dns parses resolv.conf offline and handles missing/empty configs", () => {
  const parsed = parseResolvConf(
    "# comment\nsearch corp.local dev.local\ndomain corp.local\nnameserver 1.1.1.1\nnameserver 8.8.8.8 # inline\n",
  );
  expect(parsed[0]).toEqual({
    name: "nameservers",
    status: "OK",
    detail: "2 configured (1.1.1.1, 8.8.8.8)",
  });
  expect(parsed.find((r) => r.name === "search")?.detail).toBe("corp.local dev.local");
  expect(parsed.find((r) => r.name === "domain")?.detail).toBe("corp.local");

  const empty = parseResolvConf("# only comments\n");
  expect(empty[0]?.status).toBe("WARN");

  if (process.platform !== "win32") {
    const missing = dns(join(tmp, "no-resolv.conf"));
    expect(missing[0]?.status).toBe("WARN");
  }
});
