import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseNetstatListen, parseSsListen } from "../src/adapters/ports.ts";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { parseIcaclsOutput } from "../src/core/acl.ts";
import { Database } from "../src/core/db.ts";
import { run } from "../src/core/runner.ts";
import { backupPath, snapshot } from "../src/core/storage.ts";
import { AGENTS, inspectAgentDoctor, inspectPrivacy } from "../src/modules/agent/inspect.ts";
import { listBackups } from "../src/modules/backup/inspect.ts";
import { conflicts } from "../src/modules/git/inspect.ts";
import { inspectLaunchAgents, parseLaunchAgentPlist } from "../src/modules/mac/inspect.ts";
import { dns, parseResolvConf, parseWindowsIpconfigDns } from "../src/modules/network/inspect.ts";
import { projectAudit } from "../src/modules/project/inspect.ts";
import { findHistoryMatches } from "../src/workbench/history-search.ts";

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
        PATH: process.env.PATH ?? "",
        HOME: tmp,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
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

test("network dns parses resolv.conf and Windows ipconfig /all offline", async () => {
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

  const winDns = parseWindowsIpconfigDns(
    [
      "Ethernet adapter Ethernet:",
      "   DNS Servers . . . . . . . . . . . : 1.1.1.1",
      "                                       8.8.8.8",
      "   NetBIOS over Tcpip. . . . . . . . : Enabled",
    ].join("\r\n"),
  );
  expect(winDns[0]).toEqual({
    name: "nameservers",
    status: "OK",
    detail: "2 configured (1.1.1.1, 8.8.8.8)",
  });
  expect(parseWindowsIpconfigDns("no dns here")[0]?.status).toBe("WARN");

  if (process.platform !== "win32") {
    const missing = await dns(join(tmp, "no-resolv.conf"));
    expect(missing[0]?.status).toBe("WARN");
  }
});

test("Windows ACL parser distinguishes private, broad, and unparseable icacls output", () => {
  const path = "C:\\Users\\alice\\.config\\devkit";
  const priv = parseIcaclsOutput(
    [
      `${path} NT AUTHORITY\\SYSTEM:(OI)(CI)(F)`,
      "                               BUILTIN\\Administrators:(OI)(CI)(F)",
      "                               DESKTOP\\alice:(OI)(CI)(F)",
      "Successfully processed 1 files; Failed processing 0 files",
    ].join("\r\n"),
    path,
    "alice",
  );
  expect(priv.status).toBe("private");

  const broad = parseIcaclsOutput(
    [
      `${path} NT AUTHORITY\\SYSTEM:(OI)(CI)(F)`,
      "                               BUILTIN\\Users:(OI)(CI)(RX)",
      "                               Everyone:(R)",
    ].join("\r\n"),
    path,
    "alice",
  );
  expect(broad.status).toBe("broad");
  expect(broad.broadPrincipals).toEqual(["BUILTIN\\Users", "Everyone"]);

  expect(parseIcaclsOutput("", path, "alice").status).toBe("unknown");
});

test("Linux ss and Windows netstat listening port parsers extract ports and exposure", () => {
  const ssOut = [
    "State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process",
    'LISTEN 0      128    0.0.0.0:5432       0.0.0.0:*         users:(("postgres",pid=42,fd=5))',
    'LISTEN 0      128    127.0.0.1:8080     0.0.0.0:*         users:(("java",pid=99,fd=9))',
  ].join("\n");
  const ssPorts = parseSsListen(ssOut);
  expect(ssPorts.length).toBe(2);
  expect(ssPorts[0]).toMatchObject({
    port: 5432,
    pid: 42,
    command: "postgres",
    exposed: true,
    serviceHint: "PostgreSQL",
  });
  expect(ssPorts[1]).toMatchObject({ port: 8080, pid: 99, exposed: false });

  const netstatOut = [
    "Active Connections",
    "  Proto  Local Address          Foreign Address        State           PID",
    "  TCP    0.0.0.0:5432           0.0.0.0:0              LISTENING       1234",
    "  TCP    127.0.0.1:6379         0.0.0.0:0              LISTENING       5678",
    "  TCP    127.0.0.1:50000        127.0.0.1:5432         ESTABLISHED     9999",
  ].join("\r\n");
  const winPorts = parseNetstatListen(netstatOut);
  expect(winPorts.length).toBe(2);
  expect(winPorts[0]).toMatchObject({
    port: 5432,
    pid: 1234,
    exposed: true,
    serviceHint: "PostgreSQL",
  });
  expect(winPorts[1]).toMatchObject({
    port: 6379,
    pid: 5678,
    exposed: false,
    serviceHint: "Valkey/Redis",
  });
});

test("Ctrl+R history search returns newest-first deduplicated matches", () => {
  const hist = ["/status", "/doctor", "/skills reports", "/doctor", "/git status"];
  expect(findHistoryMatches(hist, "")).toEqual([
    "/git status",
    "/doctor",
    "/skills reports",
    "/status",
  ]);
  expect(findHistoryMatches(hist, "STAT")).toEqual(["/git status", "/status"]);
  expect(findHistoryMatches(hist, "nonexistent")).toEqual([]);
});

test("agent privacy reports explicit opt-out evidence and never marks unknown as closed", () => {
  const home = join(tmp, "home");
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".gemini"), { recursive: true });
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({ env: { DISABLE_TELEMETRY: "1" } }),
  );
  writeFileSync(
    join(home, ".gemini", "settings.json"),
    JSON.stringify({ telemetry: { enabled: true } }),
  );
  const rows = inspectPrivacy({ DO_NOT_TRACK: "1" }, home);
  expect(rows.find((r) => r.name === "DO_NOT_TRACK")?.status).toBe("OK");
  expect(rows.find((r) => r.name === "DISABLE_TELEMETRY")?.status).toBe("INFO");
  expect(rows.find((r) => r.name === "claude/settings")?.status).toBe("OK");
  expect(rows.find((r) => r.name === "gemini/telemetry")?.status).toBe("WARN");
});

test("agent doctor inspects config directories without crashing", async () => {
  const home = join(tmp, "agent-home");
  mkdirSync(join(home, ".codex"), { recursive: true });
  const rows = await inspectAgentDoctor(home);
  expect(rows.length).toBe(AGENTS.length);
  expect(rows.every((r) => ["OK", "WARN", "SKIP"].includes(r.status))).toBe(true);
});

test("project audit checks .gitignore, .env exposure, manifests, and hygiene", () => {
  const proj = join(tmp, "proj");
  mkdirSync(join(proj, ".github", "workflows"), { recursive: true });
  writeFileSync(join(proj, "package.json"), "{}");
  writeFileSync(join(proj, "bun.lock"), "");
  writeFileSync(join(proj, "README.md"), "# Demo");
  writeFileSync(join(proj, ".env"), "LOCAL_ONLY=1");

  const withoutIgnore = projectAudit({ root: proj });
  expect(withoutIgnore.find((r) => r.name === ".gitignore")?.status).toBe("WARN");
  expect(withoutIgnore.find((r) => r.name === ".env")?.status).toBe("WARN");

  writeFileSync(join(proj, ".gitignore"), ".env*\n*.pem\n*.key\n");
  const withIgnore = projectAudit({ root: proj });
  expect(withIgnore.find((r) => r.name === ".gitignore")?.status).toBe("OK");
  expect(withIgnore.find((r) => r.name === ".env")?.status).toBe("INFO");
  expect(withIgnore.find((r) => r.name === "package.json")?.status).toBe("OK");
  expect(withIgnore.find((r) => r.name === "hygiene")?.status).toBe("OK");
});
