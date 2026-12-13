import { expect, test } from "bun:test";
import {
  buildCatFrame,
  CAT_STAGE_WIDTH,
  type CatMood,
  rowPlainText,
} from "../src/workbench/cat-mascot.tsx";

test("all 3 rows + ground of CatMascot across all moods and ticks stay within CAT_STAGE_WIDTH", () => {
  const moods: CatMood[] = [
    "idle",
    "resting",
    "typing",
    "working",
    "happy",
    "warn",
    "error",
    "purring",
  ];
  for (const mood of moods) {
    for (let tick = 0; tick < 40; tick++) {
      const f = buildCatFrame(mood, tick);
      f.rows.forEach((row, idx) => {
        const text = rowPlainText(row);
        expect(Bun.stringWidth(text), `${mood}@${tick} row${idx}: ${text}`).toBeLessThanOrEqual(
          CAT_STAGE_WIDTH,
        );
      });
      expect(Bun.stringWidth(f.ground.text), `${mood}@${tick} ground`).toBe(CAT_STAGE_WIDTH);
    }
  }
});

test("distinct silhouettes for sitting (idle), curled loaf (resting), and horizontal sprint (working)", () => {
  const idle = buildCatFrame("idle", 0).rows.map(rowPlainText).join("\n");
  const resting = buildCatFrame("resting", 0).rows.map(rowPlainText).join("\n");
  const runRight = buildCatFrame("working", 2).rows.map(rowPlainText).join("\n");
  const runLeft = buildCatFrame("working", 8).rows.map(rowPlainText).join("\n");

  expect(idle).toContain("╱  u u  ╲__╯");
  expect(resting).toContain("╭( -ᴥ- )───╮");
  expect(runRight).toContain("╰───( ◑ᴥ◑ )»");
  expect(runLeft).toContain("«( ◐ᴥ◐ )───╯");
});
