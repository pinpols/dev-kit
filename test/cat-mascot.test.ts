import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRegistry } from "../src/commands/index.ts";
import { loadConfig } from "../src/core/config.ts";
import { workbenchSuggestions } from "../src/workbench/candidates.ts";
import {
  buildCatFrame,
  buildCompactFace,
  CAT_HATS,
  CAT_STAGE_WIDTH,
  CAT_STYLES,
  type CatMood,
  nextCatHat,
  nextCatStyle,
  parseCatHat,
  parseCatStyle,
  resolveMascotSettings,
  rowPlainText,
} from "../src/workbench/cat-mascot.tsx";

const ALL_MOODS: CatMood[] = [
  "idle",
  "resting",
  "typing",
  "working",
  "happy",
  "warn",
  "error",
  "purring",
];

test("all 4 styles x 7 hats x 8 moods stay strictly within CAT_STAGE_WIDTH", () => {
  for (const style of CAT_STYLES) {
    for (const hat of CAT_HATS) {
      for (const mood of ALL_MOODS) {
        for (let tick = 0; tick < 24; tick++) {
          const f = buildCatFrame(mood, tick, style, hat);
          f.rows.forEach((row, idx) => {
            const text = rowPlainText(row);
            expect(
              Bun.stringWidth(text),
              `${style}/${hat}/${mood}@${tick} row${idx}: ${text}`,
            ).toBeLessThanOrEqual(CAT_STAGE_WIDTH);
          });
          expect(Bun.stringWidth(f.ground.text)).toBe(CAT_STAGE_WIDTH);
        }
      }
    }
  }
});

test("pet 5-frame floating hearts and hat slot only occupy row 0 when active", () => {
  const bare = buildCatFrame("idle", 0, "chibi", "none");
  const hatted = buildCatFrame("idle", 0, "chibi", "crown");
  const petted = buildCatFrame("purring", 0, "chibi", "none", 0);

  expect(bare.rows.length).toBe(3);
  expect(hatted.rows.length).toBe(4);
  expect(rowPlainText(hatted.rows[0]!)).toContain("\\^^^/");
  expect(petted.rows.length).toBe(4);
  expect(rowPlainText(petted.rows[0]!)).toContain("♥");
  // Sit style has 4 body rows without hat and 5 with hat
  expect(buildCatFrame("idle", 0, "sit", "none").rows.length).toBe(4);
  expect(buildCatFrame("idle", 0, "sit", "wizard").rows.length).toBe(5);
});

test("config.toml [mascot] validation and env precedence work cleanly", () => {
  const dir = mkdtempSync(join(tmpdir(), "devkit-mascot-"));
  try {
    mkdirSync(join(dir, ".config/devkit"), { recursive: true });
    writeFileSync(
      join(dir, ".config/devkit/config.toml"),
      `[mascot]\nenabled = true\nstyle = "sit"\nhat = "crown"\nsleep_seconds = 15\n`,
    );
    const cfg = loadConfig(dir);
    const fromCfg = resolveMascotSettings(cfg, {});
    expect(fromCfg).toEqual({ enabled: true, style: "sit", hat: "crown", sleepMs: 15000 });

    const fromEnv = resolveMascotSettings(cfg, {
      DEVKIT_CAT: "off",
      DEVKIT_CAT_STYLE: "1",
      DEVKIT_CAT_HAT: "halo",
      DEVKIT_CAT_SLEEP: "30",
    });
    expect(fromEnv).toEqual({ enabled: false, style: "chibi", hat: "halo", sleepMs: 30000 });

    // Random rolls respect deterministic RNG
    const rand = resolveMascotSettings(undefined, {}, () => 0.99);
    expect(CAT_STYLES).toContain(rand.style);
    expect(rand.hat).not.toBe("none");

    // Invalid enum rejected by loadConfig
    writeFileSync(join(dir, ".config/devkit/config.toml"), `[mascot]\nstyle = "dragon"\n`);
    expect(() => loadConfig(dir)).toThrow("invalid mascot style");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("style/hat parsers, cyclers and narrow-terminal compact face work for all moods", () => {
  expect(parseCatStyle("1")).toBe("chibi");
  expect(parseCatStyle("sit")).toBe("sit");
  expect(parseCatHat("off")).toBe("none");
  expect(nextCatStyle("classic")).toBe("chibi");
  expect(nextCatHat("propeller")).toBe("none");

  for (const mood of ALL_MOODS) {
    const face = buildCompactFace(mood, 0);
    expect(face.text.length).toBeGreaterThan(0);
    expect(Bun.stringWidth(face.text)).toBeLessThanOrEqual(10);
  }
});

test("workbenchSuggestions surfaces cat, pet, skins and hats and closes once complete", () => {
  const reg = buildRegistry();
  const [, rootCat] = workbenchSuggestions(reg, [], "ca");
  expect([...rootCat.keys()]).toContain("cat");
  expect([...rootCat.keys()]).toContain("cat hat");

  const [, cnSearch] = workbenchSuggestions(reg, [], "猫");
  expect([...cnSearch.keys()]).toContain("cat");
  expect([...cnSearch.keys()]).toContain("pet");

  const [, skins] = workbenchSuggestions(reg, [], "cat ");
  expect([...skins.keys()]).toEqual([
    "chibi",
    "drape",
    "sit",
    "classic",
    "random",
    "hat",
    "status",
    "on",
    "off",
  ]);
  const [, closedSkin] = workbenchSuggestions(reg, [], "cat sit ");
  expect(closedSkin.size).toBe(0);

  const [, hats] = workbenchSuggestions(reg, [], "cat hat ");
  expect([...hats.keys()]).toContain("crown");
  expect([...hats.keys()]).toContain("wizard");
  const [, closedHat] = workbenchSuggestions(reg, [], "cat hat crown ");
  expect(closedHat.size).toBe(0);
});
