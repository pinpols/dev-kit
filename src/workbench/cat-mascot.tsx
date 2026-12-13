/**
 * Multi-color 2-line animated companion cat mascot (bottom-right stage).
 *
 * Pure Ink component with per-part TrueColor styling (amber fur, pink nose,
 * cream/sky eyes, coral yarn ball, indigo sleep Zs, cyan sprint dust).
 * Every frame is strictly clamped to STAGE_WIDTH (18 cells) so the layout
 * never shifts by even 1 column.
 */
import { Box, Text } from "ink";

export type CatMood = "idle" | "typing" | "working" | "happy" | "warn" | "error";

export const CAT_STAGE_WIDTH = 18;

export interface CatFrame {
  leftPad: number;
  furColor: string;
  eyeColor: string;
  noseColor: string;
  accentColor: string;
  topPrefix?: string;
  ears: string;
  topSuffix?: string;
  botPrefix?: string;
  faceLeft: string;
  eyeL: string;
  nose: string;
  eyeR: string;
  faceRight: string;
  botSuffix?: string;
}

/** Deterministic frame generator (exported for unit tests). */
export function buildCatFrame(mood: CatMood, tick: number): CatFrame {
  if (mood === "working") {
    // 14-step ping-pong sprint across the 18-cell track with cyan dust trail
    const phase = tick % 14;
    const right = phase < 7;
    const pos = right ? phase : 13 - phase;
    const dust = tick % 2 === 0 ? "∘" : "·";
    return right
      ? {
          leftPad: pos,
          furColor: "#F59E0B",
          eyeColor: "#38BDF8",
          noseColor: "#FB7185",
          accentColor: "#38BDF8",
          topPrefix: `${dust} `,
          ears: "/\\_/\\",
          botPrefix: `${dust}`,
          faceLeft: "(= ",
          eyeL: "◕",
          nose: "ᴥ",
          eyeR: "◕",
          faceRight: "=)",
          botSuffix: "»",
        }
      : {
          leftPad: pos,
          furColor: "#F59E0B",
          eyeColor: "#38BDF8",
          noseColor: "#FB7185",
          accentColor: "#38BDF8",
          ears: "/\\_/\\",
          topSuffix: ` ${dust}`,
          botPrefix: "«",
          faceLeft: "(=",
          eyeL: "◕",
          nose: "ᴥ",
          eyeR: "◕",
          faceRight: " =)",
          botSuffix: dust,
        };
  }

  if (mood === "typing") {
    // Perked ears, looking curiously left toward the user's cursor + gentle tail wag
    const wag = tick % 2 === 0 ? "~" : "∿";
    return {
      leftPad: 4,
      furColor: "#F59E0B",
      eyeColor: "#67E8F9",
      noseColor: "#FB7185",
      accentColor: "#F59E0B",
      topPrefix: "  ",
      ears: "/\\_/\\",
      faceLeft: "(=",
      eyeL: "◐",
      nose: "ᴥ",
      eyeR: "◐",
      faceRight: "=)",
      botSuffix: wag,
    };
  }

  if (mood === "happy") {
    const sp = tick % 2 === 0 ? "✦" : "·";
    return {
      leftPad: 3,
      furColor: "#34D399",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#34D399",
      topPrefix: `${sp} `,
      ears: "/\\_/\\",
      topSuffix: ` ${sp}`,
      botPrefix: " ",
      faceLeft: "(=",
      eyeL: "^",
      nose: "ᴥ",
      eyeR: "^",
      faceRight: "=)",
      botSuffix: "♪",
    };
  }

  if (mood === "warn") {
    const pulse = tick % 2 === 0 ? "!" : " ";
    return {
      leftPad: 4,
      furColor: "#FBBF24",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#FBBF24",
      topPrefix: `${pulse} `,
      ears: "╱\\_/╲",
      topSuffix: ` ${pulse}`,
      botPrefix: " ",
      faceLeft: "(=",
      eyeL: "◉",
      nose: "ᴥ",
      eyeR: "◉",
      faceRight: "=)",
    };
  }

  if (mood === "error") {
    return {
      leftPad: 5,
      furColor: "#F43F5E",
      eyeColor: "#FDA4AF",
      noseColor: "#FB7185",
      accentColor: "#F43F5E",
      topPrefix: " ",
      ears: "/\\_/\\",
      faceLeft: "(=",
      eyeL: "×",
      nose: "ᴥ",
      eyeR: "×",
      faceRight: "=)",
    };
  }

  // Idle 28-tick storybook cycle: sit -> blink -> bat pink yarn ball -> stroll -> cozy nap
  const phase = tick % 28;
  if (phase === 5 || phase === 17) {
    return {
      leftPad: 6,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#F59E0B",
      topPrefix: " ",
      ears: "/\\_/\\",
      faceLeft: "(=",
      eyeL: "-",
      nose: "ᴥ",
      eyeR: "-",
      faceRight: "=)",
    };
  }
  if (phase >= 8 && phase <= 12) {
    const roll = phase % 2 === 0;
    return {
      leftPad: 3,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#F472B6",
      topPrefix: "   ",
      ears: roll ? "/\\_/\\" : "╱\\_/╲",
      botPrefix: roll ? "● " : " ●",
      faceLeft: "(=",
      eyeL: "^",
      nose: "ω",
      eyeR: "^",
      faceRight: "=)",
    };
  }
  if (phase === 14 || phase === 15) {
    // Little casual stroll step
    return {
      leftPad: phase === 14 ? 4 : 7,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#94A3B8",
      topPrefix: " ",
      ears: "/\\_/\\",
      faceLeft: "(=",
      eyeL: "◕",
      nose: "ᴥ",
      eyeR: "◕",
      faceRight: "=)",
      botSuffix: "~",
    };
  }
  if (phase >= 21 && phase <= 25) {
    const z = phase % 2 === 0 ? "z" : "Z";
    return {
      leftPad: 5,
      furColor: "#D97706",
      eyeColor: "#94A3B8",
      noseColor: "#FB7185",
      accentColor: "#818CF8",
      topPrefix: " ",
      ears: "/\\_/\\",
      topSuffix: ` ${z}`,
      faceLeft: "( ",
      eyeL: "-",
      nose: ".",
      eyeR: "-",
      faceRight: " )",
      botSuffix: "~",
    };
  }

  return {
    leftPad: 6,
    furColor: "#F59E0B",
    eyeColor: "#FEF3C7",
    noseColor: "#FB7185",
    accentColor: "#F59E0B",
    topPrefix: " ",
    ears: "/\\_/\\",
    faceLeft: "(=",
    eyeL: "◕",
    nose: "ᴥ",
    eyeR: "◕",
    faceRight: "=)",
  };
}

export function CatMascot({ mood, tick }: { mood: CatMood; tick: number }) {
  const f = buildCatFrame(mood, tick);
  const pad = " ".repeat(Math.max(0, f.leftPad));

  return (
    <Box flexDirection="column" width={CAT_STAGE_WIDTH}>
      <Text wrap="truncate-end">
        {pad}
        {f.topPrefix ? <Text color={f.accentColor}>{f.topPrefix}</Text> : null}
        <Text color={f.furColor} bold>
          {f.ears}
        </Text>
        {f.topSuffix ? <Text color={f.accentColor}>{f.topSuffix}</Text> : null}
      </Text>
      <Text wrap="truncate-end">
        {pad}
        {f.botPrefix ? <Text color={f.accentColor}>{f.botPrefix}</Text> : null}
        <Text color={f.furColor}>{f.faceLeft}</Text>
        <Text color={f.eyeColor} bold>
          {f.eyeL}
        </Text>
        <Text color={f.noseColor}>{f.nose}</Text>
        <Text color={f.eyeColor} bold>
          {f.eyeR}
        </Text>
        <Text color={f.furColor}>{f.faceRight}</Text>
        {f.botSuffix ? <Text color={f.accentColor}>{f.botSuffix}</Text> : null}
      </Text>
    </Box>
  );
}
