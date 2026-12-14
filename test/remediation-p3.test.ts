import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanDirectoryForSecrets } from "../src/adapters/secrets.ts";
import { Database } from "../src/core/db.ts";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";
import {
  applyPlan,
  createPlan,
  IsolationError,
  listRecords,
  restore,
} from "../src/modules/skills/isolation.ts";
import { runUnify, unifyHooks } from "../src/modules/skills/unify.ts";
import { makeSkillTree } from "./skills-helpers.ts";

const dirs: string[] = [];
const origXattr = unifyHooks.xattr;

function tmp(prefix = "devkit-p3-"): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
}

afterEach(() => {
  unifyHooks.xattr = origXattr;
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("phase 3: xattr check failure keeps the original tree", () => {
  function setup() {
    const home = tmp("devkit-xattr-home-");
    const masterDemo = join(home, "master", "demo");
    const extraDemo = join(home, "extra", "demo");
    mkdirSync(masterDemo, { recursive: true });
    mkdirSync(extraDemo, { recursive: true });
    const body = "---\nname: demo\n---\n# Demo\n";
    writeFileSync(join(masterDemo, "SKILL.md"), body);
    writeFileSync(join(extraDemo, "SKILL.md"), body);
    return { home, extraDemo };
  }

  test("unknown (timeout/read failure) is not treated as 'no attributes'", async () => {
    const { home, extraDemo } = setup();
    unifyHooks.xattr = async () => "unknown";
    const res = await runUnify({
      apply: true,
      master: join(home, "master"),
      roots: [join(home, "extra")],
      backupBase: join(home, "bak"),
      home,
      checkXattr: true,
    });
    expect(res.counts.KEEP).toBe(1);
    expect(res.counts.OK ?? 0).toBe(0);
    expect(statSync(extraDemo).isDirectory()).toBe(true);
    expect(existsSync(join(extraDemo, "SKILL.md"))).toBe(true);
    expect(readFileSync(join(extraDemo, "SKILL.md"), "utf8")).toContain("# Demo");
  });

  test("present attributes also keep the original; absent allows the normal apply", async () => {
    const { home, extraDemo } = setup();
    unifyHooks.xattr = async () => "present";
    const blocked = await runUnify({
      apply: true,
      master: join(home, "master"),
      roots: [join(home, "extra")],
      backupBase: join(home, "bak"),
      home,
      checkXattr: true,
    });
    expect(blocked.counts.KEEP).toBe(1);
    expect(statSync(extraDemo).isDirectory()).toBe(true);

    unifyHooks.xattr = async () => "absent";
    const ok = await runUnify({
      apply: true,
      master: join(home, "master"),
      roots: [join(home, "extra")],
      backupBase: join(home, "bak"),
      home,
      checkXattr: true,
    });
    expect(ok.counts.OK).toBe(1);
    expect(lstatSync(extraDemo).isSymbolicLink()).toBe(true);
  });
});

describe("phase 3: isolation integrity keeps originals on collision and path change", () => {
  function setup(body = "payload\n") {
    const root = join(tmp("devkit-iso-"), "root");
    const skill = makeSkillTree(root, "demo", body);
    const db = new Database(join(tmp("devkit-db-"), "db.sqlite")).open();
    const [digest, status] = fingerprintTree(skill);
    db.run(
      "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash," +
        " fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
      ["asset-1", skill, "demo", digest, status, "VERIFIED_LOCAL", "now"],
    );
    db.run(
      "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)",
      ["asset-1", "A", skill, "用户目录候选", "now"],
    );
    const base = dirs[dirs.length - 1]!;
    const plan = createPlan(db, {
      asset_id: "asset-1",
      reason: "review",
      operator: "tester",
      roots: [root],
      quarantine_root: join(base, "q"),
      plans_dir: join(base, "plans"),
    });
    return {
      base,
      db,
      skill,
      plan,
      planFile: join(base, "plans", `${plan.plan_id}.json`),
    };
  }

  test("existing quarantine destination refuses to move and preserves the original", () => {
    const { db, skill, plan, planFile } = setup();
    mkdirSync(join(plan.quarantine_root, plan.isolation_id), { recursive: true });
    expect(() => applyPlan(db, planFile)).toThrow(IsolationError);
    expect(statSync(skill).isDirectory()).toBe(true);
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toContain("demo");
    expect(listRecords(db)[0]?.status).toBe("PLANNED");
    db.close();
  });

  test("a path swapped for a symlink after planning is refused", () => {
    const { base, db, skill, planFile } = setup();
    const moved = join(base, "moved-demo");
    renameSync(skill, moved);
    symlinkSync(moved, skill);
    expect(() => applyPlan(db, planFile)).toThrow(/no longer exists/);
    expect(statSync(moved).isDirectory()).toBe(true);
    expect(existsSync(join(moved, "SKILL.md"))).toBe(true);
    db.close();
  });

  test("restore keeps a health check on the original path before moving", () => {
    const { db, skill, plan, planFile } = setup();
    applyPlan(db, planFile);
    mkdirSync(skill);
    writeFileSync(join(skill, "occupied.txt"), "keep me\n");
    expect(() => restore(db, plan.isolation_id, { operator: "tester" })).toThrow(/already exists/);
    expect(readFileSync(join(skill, "occupied.txt"), "utf8")).toBe("keep me\n");
    db.close();
  });
});

describe("phase 3: secrets scan reports every skip/limit reason", () => {
  test("depth, size, binary, long-line and placeholder skips are counted", () => {
    const dir = tmp();
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "deep.txt"), "clean\n");
    writeFileSync(join(dir, "big.txt"), "a".repeat(512 * 1024 + 1));
    writeFileSync(join(dir, "image.png"), Buffer.from([0, 1, 2, 3]));
    writeFileSync(join(dir, "long.env"), `${"x".repeat(4001)} sk-abcdefghijklmnopqrstuvwxyz\n`);
    writeFileSync(
      join(dir, "placeholder.env"),
      "OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz REDACTED\n",
    );
    writeFileSync(join(dir, "empty.txt"), "");

    const result = scanDirectoryForSecrets(dir, { maxDepth: 0 });
    expect(result.rootError).toBeUndefined();
    expect(result.skipped.depthLimit).toBe(1);
    expect(result.skipped.tooLarge).toBe(1);
    expect(result.skipped.binary).toBe(1);
    expect(result.skipped.longLines).toBe(1);
    expect(result.skipped.placeholders).toBe(1);
    expect(result.skipped.empty).toBe(1);
    expect(result.findings).toEqual([]);
  });

  test("finding cap marks the scan truncated at exactly the limit", () => {
    const dir = tmp();
    for (let i = 0; i < 105; i++) {
      writeFileSync(join(dir, `key-${i}.txt`), `token=sk-${String(i).padStart(24, "0")}\n`);
    }
    const result = scanDirectoryForSecrets(dir);
    expect(result.findings.length).toBe(100);
    expect(result.truncated).toBe(true);
    // Scanning stops at the cap, so filesScanned must not claim more work than done.
    expect(result.filesScanned).toBe(100);
  });
});
