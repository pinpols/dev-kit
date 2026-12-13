/**
 * Compact 2-line animated companion cat mascot (bottom-right stage).
 *
 * States:
 *   - idle:    resting, blinking, wiggling ears, and occasionally batting a yarn ball
 *   - working: sprinting back and forth across a 16-cell mini track with dust trails
 *   - happy:   celebrating with sparkles on clean task completion
 *   - warn:    alert wide eyes on WARN / RISK / PARTIAL
 *   - error:   dizzy eyes on task failure
 */
import { Box, Text } from "ink";

export type CatMood = "idle" | "working" | "happy" | "warn" | "error";

const STAGE_WIDTH = 16;

function padStage(text: string, left: number): string {
  const pre = " ".repeat(Math.max(0, left));
  const raw = `${pre}${text}`;
  const diff = STAGE_WIDTH - Bun.stringWidth(raw);
  return diff >= 0 ? raw + " ".repeat(diff) : raw.slice(0, STAGE_WIDTH);
}

export function CatMascot({ mood, tick }: { mood: CatMood; tick: number }) {
  let top = "";
  let bot = "";
  let color = "#F59E0B";
  let accent = "#38BDF8";

  if (mood === "working") {
    // 12-step ping-pong sprint across the 16-cell stage (positions 0..5..0)
    const phase = tick % 12;
    const right = phase < 6;
    const pos = right ? phase : 11 - phase;
    const dust = tick % 2 === 0 ? "·" : " ";
    if (right) {
      top = padStage(`${dust} /\\_/\\`, pos);
      bot = padStage(` (=◕ᴥ◕)=>`, pos);
    } else {
      top = padStage(`/\\_/\\ ${dust}`, pos);
      bot = padStage(`<=(◕ᴥ◕=)`, pos);
    }
    color = "#38BDF8";
    accent = "#67E8F9";
  } else if (mood === "happy") {
    const bounce = tick % 2 === 0 ? "✦" : "·";
    top = padStage(`${bounce} /\\_/\\ ${bounce}`, 2);
    bot = padStage(`  (=^ᴥ^=)`, 2);
    color = "#34D399";
    accent = "#34D399";
  } else if (mood === "warn") {
    top = padStage(`! /\\_/\\ !`, 3);
    bot = padStage(` (=◉ᴥ◉=)`, 3);
    color = "#FBBF24";
    accent = "#FBBF24";
  } else if (mood === "error") {
    top = padStage(`  /\\_/\\`, 3);
    bot = padStage(` (=×ᴥ×=)`, 3);
    color = "#F43F5E";
    accent = "#F43F5E";
  } else {
    // 24-tick idle cycle: sit -> blink -> play with yarn -> stroll -> nap
    const phase = tick % 24;
    if (phase === 5 || phase === 15) {
      // Blink
      top = padStage(`/\\_/\\`, 6);
      bot = padStage(`(=-ᴥ-=)`, 5);
    } else if (phase >= 8 && phase <= 11) {
      // Playing with rolling ball `o`
      const ballLeft = phase % 2 === 0 ? "o " : " o";
      top = padStage(`  /\\_/\\`, 4);
      bot = padStage(`${ballLeft}(=^ω^=)`, 3);
      accent = "#FB7185";
    } else if (phase >= 18 && phase <= 21) {
      // Cozy nap with floating z
      const z = phase % 2 === 0 ? "z" : "Z";
      top = padStage(`/\\_/\\ ${z}`, 5);
      bot = padStage(`(-.- )_~`, 4);
      color = "#D97706";
    } else if (phase === 12 || phase === 13) {
      // Little step left/right
      const x = phase === 12 ? 4 : 6;
      top = padStage(`/\\_/\\`, x + 1);
      bot = padStage(`(=◕ᴥ◕=)`, x);
    } else {
      // Calm alert sit
      top = padStage(`/\\_/\\`, 6);
      bot = padStage(`(=◕ᴥ◕=)`, 5);
    }
  }

  return (
    <Box flexDirection="column" width={STAGE_WIDTH} alignItems="flex-end">
      <Text color={color} bold>
        {top}
      </Text>
      <Text color={mood === "working" ? accent : color}>{bot}</Text>
    </Box>
  );
}
