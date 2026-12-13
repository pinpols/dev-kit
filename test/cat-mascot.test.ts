import { expect, test } from "bun:test";
import { buildCatFrame, CAT_STAGE_WIDTH, type CatMood } from "../src/workbench/cat-mascot.tsx";

test("all 3 rows of CatMascot across all moods and ticks stay within CAT_STAGE_WIDTH", () => {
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
      const pad = " ".repeat(f.leftPad);
      const top = `${pad}${f.topPrefix ?? ""}${f.ears}${f.topSuffix ?? ""}`;
      const mid = `${pad}${f.midPrefix ?? ""}${f.faceLeft}${f.eyeL}${f.nose}${f.eyeR}${f.faceRight}${f.midSuffix ?? ""}`;
      const bot = `${pad}${f.botPrefix ?? ""}${f.pawsLeft}${f.pawsCenter}${f.pawsRight}${f.botSuffix ?? ""}`;
      expect(Bun.stringWidth(top), `${mood}@${tick} top: ${top}`).toBeLessThanOrEqual(
        CAT_STAGE_WIDTH,
      );
      expect(Bun.stringWidth(mid), `${mood}@${tick} mid: ${mid}`).toBeLessThanOrEqual(
        CAT_STAGE_WIDTH,
      );
      expect(Bun.stringWidth(bot), `${mood}@${tick} bot: ${bot}`).toBeLessThanOrEqual(
        CAT_STAGE_WIDTH,
      );
      expect(Bun.stringWidth(f.ground), `${mood}@${tick} ground`).toBe(CAT_STAGE_WIDTH);
    }
  }
});
