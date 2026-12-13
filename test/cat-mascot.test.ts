import { expect, test } from "bun:test";
import { buildCatFrame, CAT_STAGE_WIDTH, type CatMood } from "../src/workbench/cat-mascot.tsx";

test("all CatMascot moods and animation ticks stay strictly within CAT_STAGE_WIDTH", () => {
  const moods: CatMood[] = ["idle", "typing", "working", "happy", "warn", "error"];
  for (const mood of moods) {
    for (let tick = 0; tick < 30; tick++) {
      const f = buildCatFrame(mood, tick);
      const top = `${" ".repeat(f.leftPad)}${f.topPrefix ?? ""}${f.ears}${f.topSuffix ?? ""}`;
      const bot = `${" ".repeat(f.leftPad)}${f.botPrefix ?? ""}${f.faceLeft}${f.eyeL}${f.nose}${f.eyeR}${f.faceRight}${f.botSuffix ?? ""}`;
      expect(Bun.stringWidth(top), `${mood}@${tick} top: ${top}`).toBeLessThanOrEqual(
        CAT_STAGE_WIDTH,
      );
      expect(Bun.stringWidth(bot), `${mood}@${tick} bot: ${bot}`).toBeLessThanOrEqual(
        CAT_STAGE_WIDTH,
      );
    }
  }
});
