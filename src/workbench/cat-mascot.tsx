/**
 * Clean, chubby 3-line companion cat mascot (`/\___/\` / `( ◕ ᴥ ◕ )` / `╰─═══─╯`).
 *
 * Keeps spacious, symmetrical proportions (no cramped symbols) while adding
 * smooth, restrained micro-animations for idle, typing, working, happy, warn,
 * and error states. Strictly bounded within CAT_STAGE_WIDTH (20 cells).
 */
import { Box, Text } from "ink";

export type CatMood = "idle" | "resting" | "typing" | "working" | "happy" | "warn" | "error";

export const CAT_STAGE_WIDTH = 20;

export interface CatFrame {
  leftPad: number;
  furColor: string;
  eyeColor: string;
  noseColor: string;
  accentColor: string;
  topPrefix?: string;
  ears: string;
  topSuffix?: string;
  midPrefix?: string;
  faceLeft: string;
  eyeL: string;
  nose: string;
  eyeR: string;
  faceRight: string;
  midSuffix?: string;
  botPrefix?: string;
  pawsLeft: string;
  pawsCenter: string;
  pawsRight: string;
  botSuffix?: string;
}

/** Deterministic 3-line frame generator (exported for width/layout tests). */
export function buildCatFrame(mood: CatMood, tick: number): CatFrame {
  if (mood === "working") {
    // Smooth glide left & right across the stage with glowing tapping keyboard
    const phase = tick % 12;
    const pos = phase < 6 ? phase + 1 : 12 - phase;
    const alt = tick % 2 === 0;
    return {
      leftPad: pos,
      furColor: "#F59E0B",
      eyeColor: "#38BDF8",
      noseColor: "#FB7185",
      accentColor: "#38BDF8",
      topPrefix: " ",
      ears: alt ? "/\\___/\\" : "╱\\___/╲",
      faceLeft: "( ",
      eyeL: phase < 6 ? "◑" : "◐",
      nose: " ᴥ ",
      eyeR: phase < 6 ? "◑" : "◐",
      faceRight: " )",
      botPrefix: "",
      pawsLeft: "( ",
      pawsCenter: alt ? "u   u" : " u u ",
      pawsRight: " )",
      botSuffix: alt ? "~" : "∿",
    };
  }

  if (mood === "typing") {
    const alt = tick % 2 === 0;
    return {
      leftPad: 5,
      furColor: "#F59E0B",
      eyeColor: "#67E8F9",
      noseColor: "#FB7185",
      accentColor: "#38BDF8",
      topPrefix: " ",
      ears: "/\\___/\\",
      faceLeft: "( ",
      eyeL: "◐",
      nose: " ᴥ ",
      eyeR: "◐",
      faceRight: " )",
      botPrefix: "",
      pawsLeft: "( ",
      pawsCenter: alt ? "u ▪ u" : "u ═ u",
      pawsRight: " )",
      botSuffix: alt ? "~" : "∿",
    };
  }

  if (mood === "happy") {
    const sp = tick % 2 === 0 ? "✦" : "·";
    return {
      leftPad: 4,
      furColor: "#34D399",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#34D399",
      topPrefix: `${sp} `,
      ears: "/\\___/\\",
      topSuffix: ` ${sp}`,
      midPrefix: " ",
      faceLeft: "( ",
      eyeL: "^",
      nose: " ᴥ ",
      eyeR: "^",
      faceRight: " )",
      botPrefix: " ",
      pawsLeft: "( ",
      pawsCenter: "u ✓ u",
      pawsRight: " )",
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
      ears: "╱\\___/╲",
      topSuffix: ` ${pulse}`,
      midPrefix: " ",
      faceLeft: "( ",
      eyeL: "◉",
      nose: " ᴥ ",
      eyeR: "◉",
      faceRight: " )",
      botPrefix: " ",
      pawsLeft: "( ",
      pawsCenter: "u ! u",
      pawsRight: " )",
      botSuffix: "~",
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
      ears: "/\\___/\\",
      faceLeft: "( ",
      eyeL: "×",
      nose: " ᴥ ",
      eyeR: "×",
      faceRight: " )",
      botPrefix: "",
      pawsLeft: "( ",
      pawsCenter: "u ✕ u",
      pawsRight: " )",
    };
  }

  if (mood === "resting") {
    // Cozy nap when no input & no running task for > 8s (occasional ear twitch)
    const phase = tick % 12;
    const z = phase % 4 < 2 ? "z" : "Z";
    const drift = phase % 3 === 0 ? ` ${z}` : `  ${z}`;
    return {
      leftPad: 5,
      furColor: "#D97706",
      eyeColor: "#94A3B8",
      noseColor: "#FB7185",
      accentColor: "#818CF8",
      topPrefix: " ",
      ears: phase === 9 ? "╱\\___/\\" : "/\\___/\\",
      topSuffix: drift,
      faceLeft: "( ",
      eyeL: "-",
      nose: " ᴥ ",
      eyeR: "-",
      faceRight: " )",
      botPrefix: "",
      pawsLeft: "( ",
      pawsCenter: "_   _",
      pawsRight: " )",
      botSuffix: "~",
    };
  }

  // Awake lively idle cycle on launch / right after activity:
  // sit -> ear twitch -> blink -> curious glance left/right
  const phase = tick % 16;
  const tail = phase % 2 === 0 ? "∿" : "~";
  if (phase === 6 || phase === 14) {
    return {
      leftPad: 5,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#F59E0B",
      topPrefix: " ",
      ears: "/\\___/\\",
      faceLeft: "( ",
      eyeL: "-",
      nose: " ᴥ ",
      eyeR: "-",
      faceRight: " )",
      botPrefix: "",
      pawsLeft: "( ",
      pawsCenter: "u   u",
      pawsRight: " )",
      botSuffix: tail,
    };
  }

  if (phase >= 9 && phase <= 12) {
    const lookLeft = phase < 11;
    return {
      leftPad: 5,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#F59E0B",
      topPrefix: " ",
      ears: lookLeft ? "╱\\___/\\" : "/\\___/╲",
      faceLeft: "( ",
      eyeL: lookLeft ? "◐" : "◑",
      nose: " ᴥ ",
      eyeR: lookLeft ? "◐" : "◑",
      faceRight: " )",
      botPrefix: "",
      pawsLeft: "( ",
      pawsCenter: "u   u",
      pawsRight: " )",
      botSuffix: tail,
    };
  }

  return {
    leftPad: 5,
    furColor: "#F59E0B",
    eyeColor: "#FEF3C7",
    noseColor: "#FB7185",
    accentColor: "#F59E0B",
    topPrefix: " ",
    ears: phase === 3 ? "╱\\___/╲" : "/\\___/\\",
    faceLeft: "( ",
    eyeL: "◕",
    nose: " ᴥ ",
    eyeR: "◕",
    faceRight: " )",
    botPrefix: "",
    pawsLeft: "( ",
    pawsCenter: "u   u",
    pawsRight: " )",
    botSuffix: tail,
  };
}

function groundTrack(mood: CatMood, tick: number): string {
  if (mood === "working") {
    // Subtle scrolling ground pebbles while sprinting (strictly CAT_STAGE_WIDTH chars)
    const offset = tick % 4;
    let out = "";
    for (let i = 0; i < CAT_STAGE_WIDTH; i++) {
      out += (i + offset) % 4 === 0 ? "·" : "─";
    }
    return out;
  }
  return `──${"─".repeat(CAT_STAGE_WIDTH - 4)}──`;
}

export function CatMascot({ mood, tick }: { mood: CatMood; tick: number }) {
  const f = buildCatFrame(mood, tick);
  const pad = " ".repeat(Math.max(0, f.leftPad));
  const ground = groundTrack(mood, tick);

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
        {f.midPrefix ? <Text color={f.accentColor}>{f.midPrefix}</Text> : null}
        <Text color={f.furColor} bold>
          {f.faceLeft}
        </Text>
        <Text color={f.eyeColor} bold>
          {f.eyeL}
        </Text>
        <Text color={f.noseColor}>{f.nose}</Text>
        <Text color={f.eyeColor} bold>
          {f.eyeR}
        </Text>
        <Text color={f.furColor} bold>
          {f.faceRight}
        </Text>
        {f.midSuffix ? <Text color={f.accentColor}>{f.midSuffix}</Text> : null}
      </Text>
      <Text wrap="truncate-end">
        {pad}
        {f.botPrefix ? <Text color={f.accentColor}>{f.botPrefix}</Text> : null}
        <Text color={f.furColor} bold>
          {f.pawsLeft}
        </Text>
        <Text color={f.accentColor} bold>
          {f.pawsCenter}
        </Text>
        <Text color={f.furColor} bold>
          {f.pawsRight}
        </Text>
        {f.botSuffix ? <Text color={f.accentColor}>{f.botSuffix}</Text> : null}
      </Text>
      <Text color="#334155">{ground}</Text>
    </Box>
  );
}
