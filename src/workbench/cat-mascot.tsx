/**
 * Studio-crafted 3-line + ground-track companion cat mascot (`CatMascot`).
 *
 * Keeps the beloved chubby silhouette (`/\___/\` / `( ◕ ᴥ ◕ )` / `( u   u )~`)
 * while adding subtle life-like craft:
 *   - 4-phase rhythmic tail sway (`~` / `∿` / `∽`)
 *   - Asymmetric ear twitches, slow blinks, left/right glances, paw-lick
 *   - Parallax-scrolling ground pebbles synced to sprint direction (`working`)
 *   - Cozy breathing nap with drifting indigo `z`/`Z` (`resting` after 8s idle)
 *   - Curiously tracks user typing with glowing mini keys (`typing`)
 *   - Expressive task feedback (`happy` / `warn` / `error`) + `pet` purring hearts
 *
 * Every row across all 8 moods is strictly <= CAT_STAGE_WIDTH (20 cells).
 */
import { Box, Text } from "ink";

export type CatMood =
  "idle" | "resting" | "typing" | "working" | "happy" | "warn" | "error" | "purring";

export const CAT_STAGE_WIDTH = 20;

const TAIL_WAVE = ["~", "∿", "∽", "∿"] as const;

export interface CatFrame {
  leftPad: number;
  furColor: string;
  eyeColor: string;
  noseColor: string;
  accentColor: string;
  groundColor: string;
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
  ground: string;
}

function parallaxGround(offset: number, reverse = false): string {
  let out = "";
  for (let i = 0; i < CAT_STAGE_WIDTH; i++) {
    const idx = reverse ? (i - offset + 40) % 4 : (i + offset) % 4;
    out += idx === 0 ? "·" : "─";
  }
  return out;
}

const SOLID_GROUND = "─".repeat(CAT_STAGE_WIDTH);

/** Deterministic 3-line + ground frame generator (exported for layout tests). */
export function buildCatFrame(mood: CatMood, tick: number): CatFrame {
  const tail = TAIL_WAVE[tick % TAIL_WAVE.length]!;

  if (mood === "working") {
    // 12-step smooth ping-pong trot with direction-synced parallax ground
    const phase = tick % 12;
    const goingRight = phase < 6;
    const pos = goingRight ? phase + 1 : 12 - phase;
    const alt = tick % 2 === 0;
    return {
      leftPad: pos,
      furColor: "#F59E0B",
      eyeColor: "#38BDF8",
      noseColor: "#FB7185",
      accentColor: "#38BDF8",
      groundColor: "#475569",
      topPrefix: " ",
      ears: alt ? "/\\___/\\" : goingRight ? "╱\\___/\\" : "/\\___/╲",
      faceLeft: "( ",
      eyeL: goingRight ? "◑" : "◐",
      nose: " ᴥ ",
      eyeR: goingRight ? "◑" : "◐",
      faceRight: " )",
      botPrefix: goingRight ? "" : " ",
      pawsLeft: "( ",
      pawsCenter: alt ? "u   u" : " u u ",
      pawsRight: " )",
      botSuffix: goingRight ? (alt ? "─" : "~") : "",
      ground: parallaxGround(tick, !goingRight),
    };
  }

  if (mood === "purring") {
    // Easter egg (`pet`): rosy cheeks, floating pink hearts, blissful closed eyes
    const alt = tick % 2 === 0;
    return {
      leftPad: 4,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#F472B6",
      accentColor: "#F472B6",
      groundColor: "#475569",
      topPrefix: alt ? "♥ " : "· ",
      ears: "/\\___/\\",
      topSuffix: alt ? " ·" : " ♥",
      midPrefix: " ",
      faceLeft: "( ",
      eyeL: "^",
      nose: " ω ",
      eyeR: "^",
      faceRight: " )",
      midSuffix: alt ? "♥" : " ",
      botPrefix: " ",
      pawsLeft: "( ",
      pawsCenter: "u ♥ u",
      pawsRight: " )",
      botSuffix: tail,
      ground: SOLID_GROUND,
    };
  }

  if (mood === "typing") {
    // Watches left curiously toward the cursor while paws tap glowing mini keys
    const step = tick % 4;
    const keys = step % 2 === 0 ? "u ▪ u" : "u ═ u";
    return {
      leftPad: 5,
      furColor: "#F59E0B",
      eyeColor: "#67E8F9",
      noseColor: "#FB7185",
      accentColor: "#38BDF8",
      groundColor: "#334155",
      topPrefix: " ",
      ears: step === 2 ? "╱\\___/\\" : "/\\___/\\",
      faceLeft: "( ",
      eyeL: "◐",
      nose: " ᴥ ",
      eyeR: "◐",
      faceRight: " )",
      botPrefix: "",
      pawsLeft: "( ",
      pawsCenter: keys,
      pawsRight: " )",
      botSuffix: tail,
      ground: SOLID_GROUND,
    };
  }

  if (mood === "happy") {
    const alt = tick % 2 === 0;
    return {
      leftPad: 4,
      furColor: "#34D399",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#34D399",
      groundColor: "#10B981",
      topPrefix: alt ? "✦ " : "♪ ",
      ears: "/\\___/\\",
      topSuffix: alt ? " ♪" : " ✦",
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
      botSuffix: alt ? "♪" : "~",
      ground: SOLID_GROUND,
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
      groundColor: "#475569",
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
      ground: SOLID_GROUND,
    };
  }

  if (mood === "error") {
    const sweat = tick % 2 === 0 ? "'" : " ";
    return {
      leftPad: 5,
      furColor: "#F43F5E",
      eyeColor: "#FDA4AF",
      noseColor: "#FB7185",
      accentColor: "#F43F5E",
      groundColor: "#475569",
      topPrefix: " ",
      ears: "/\\___/\\",
      topSuffix: sweat,
      faceLeft: "( ",
      eyeL: "×",
      nose: " ᴥ ",
      eyeR: "×",
      faceRight: " )",
      botPrefix: "",
      pawsLeft: "( ",
      pawsCenter: "_ ✕ _",
      pawsRight: " )",
      ground: SOLID_GROUND,
    };
  }

  if (mood === "resting") {
    // Cozy sleeping rhythm with drifting indigo z/Z and rare dream ear twitch
    const phase = tick % 16;
    const zGlyph = phase % 4 < 2 ? "z" : "Z";
    const drift = phase % 6 < 3 ? ` ${zGlyph}` : `  ${zGlyph}`;
    return {
      leftPad: 5,
      furColor: "#D97706",
      eyeColor: "#94A3B8",
      noseColor: "#FB7185",
      accentColor: "#818CF8",
      groundColor: "#334155",
      topPrefix: " ",
      ears: phase === 11 ? "╱\\___/\\" : "/\\___/\\",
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
      botSuffix: phase % 8 < 4 ? "~" : "─",
      ground: SOLID_GROUND,
    };
  }

  // Awake lively idle cycle (24 ticks):
  //   sit & tail sway -> single-ear twitch -> slow blink -> glance L/R -> cute paw-lick
  const phase = tick % 24;
  if (phase === 7 || phase === 8 || phase === 19) {
    // Natural slow blink
    return {
      leftPad: 5,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#F59E0B",
      groundColor: "#334155",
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
      ground: SOLID_GROUND,
    };
  }

  if (phase >= 11 && phase <= 14) {
    const lookLeft = phase < 13;
    return {
      leftPad: 5,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#F59E0B",
      groundColor: "#334155",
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
      ground: SOLID_GROUND,
    };
  }

  if (phase === 16 || phase === 17) {
    // Cute paw-lift grooming gesture
    return {
      leftPad: 5,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#FDBA74",
      groundColor: "#334155",
      topPrefix: " ",
      ears: "/\\___/\\",
      faceLeft: "( ",
      eyeL: "^",
      nose: " ω ",
      eyeR: "^",
      faceRight: " )",
      botPrefix: "",
      pawsLeft: "( ",
      pawsCenter: "づ  u",
      pawsRight: " )",
      botSuffix: tail,
      ground: SOLID_GROUND,
    };
  }

  return {
    leftPad: 5,
    furColor: "#F59E0B",
    eyeColor: "#FEF3C7",
    noseColor: "#FB7185",
    accentColor: "#F59E0B",
    groundColor: "#334155",
    topPrefix: " ",
    ears: phase === 3 ? "╱\\___/\\" : phase === 22 ? "/\\___/╲" : "/\\___/\\",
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
    ground: SOLID_GROUND,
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
      <Text color={f.groundColor}>{f.ground}</Text>
    </Box>
  );
}
