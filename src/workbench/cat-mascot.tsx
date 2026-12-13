/**
 * Studio-grade 3-line animated companion cat mascot (bottom-right stage).
 *
 * Features per-part TrueColor styling and rich micro-behaviors:
 *   - idle:    asymmetric ear twitches, blinks, left/right glances, rolling pink
 *              yarn ball play, casual stroll, and cozy nap with drifting z/Z
 *   - typing:  perks up, watches left toward your cursor, paws tap mini keys
 *   - working: 2-phase running legs + ping-pong sprint + cyan speed dust trail
 *   - happy:   joyful hop with emerald sparkles & music note
 *   - warn:    pinned ears + pulsing amber alert
 *   - error:   droopy ears + crimson dizzy eyes + sweat drop
 *
 * Every frame is strictly bounded to CAT_STAGE_WIDTH (20 cells) so the
 * terminal layout never shifts or wraps.
 */
import { Box, Text } from "ink";

export type CatMood = "idle" | "typing" | "working" | "happy" | "warn" | "error";

export const CAT_STAGE_WIDTH = 20;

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
  paws: string;
  botSuffix?: string;
}

/** Deterministic 3-line frame generator (exported for width/layout tests). */
export function buildCatFrame(mood: CatMood, tick: number): CatFrame {
  if (mood === "working") {
    // 16-step ping-pong sprint (positions 0..7..0) with alternating stride & dust
    const phase = tick % 16;
    const right = phase < 8;
    const pos = right ? phase : 15 - phase;
    const stride = tick % 2 === 0;
    const dust = stride ? "∘·" : "· ";
    return right
      ? {
          leftPad: pos,
          furColor: "#F59E0B",
          eyeColor: "#38BDF8",
          noseColor: "#FB7185",
          accentColor: "#38BDF8",
          groundColor: "#334155",
          topPrefix: "  ",
          ears: stride ? "/\\_/\\" : "╱\\_/\\",
          midPrefix: dust,
          faceLeft: "(= ",
          eyeL: "◕",
          nose: "ᴥ",
          eyeR: "◕",
          faceRight: "=)",
          midSuffix: stride ? "»" : "›",
          botPrefix: "  ",
          paws: stride ? "╰〃 〃╯" : "╰,, ,,╯",
        }
      : {
          leftPad: pos,
          furColor: "#F59E0B",
          eyeColor: "#38BDF8",
          noseColor: "#FB7185",
          accentColor: "#38BDF8",
          groundColor: "#334155",
          topPrefix: " ",
          ears: stride ? "/\\_/\\" : "/\\_/╲",
          midPrefix: stride ? "«" : "‹",
          faceLeft: "(=",
          eyeL: "◕",
          nose: "ᴥ",
          eyeR: "◕",
          faceRight: " =)",
          midSuffix: dust,
          botPrefix: " ",
          paws: stride ? "╰〃 〃╯" : "╰,, ,,╯",
        };
  }

  if (mood === "typing") {
    // Watches left curiously toward user input while tapping mini keyboard
    const step = tick % 4;
    const keys = step % 2 === 0 ? "▪═▪" : "═▪═";
    const wag = step === 1 || step === 2 ? "∿" : "~";
    return {
      leftPad: 5,
      furColor: "#F59E0B",
      eyeColor: "#67E8F9",
      noseColor: "#FB7185",
      accentColor: "#38BDF8",
      groundColor: "#475569",
      topPrefix: " ",
      ears: step === 2 ? "╱\\_/\\" : "/\\_/\\",
      faceLeft: "(=",
      eyeL: "◐",
      nose: "ᴥ",
      eyeR: "◐",
      faceRight: "=)",
      midSuffix: wag,
      botPrefix: " ",
      paws: `╰${keys}╯`,
    };
  }

  if (mood === "happy") {
    const hop = tick % 2 === 0;
    return {
      leftPad: 4,
      furColor: "#34D399",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#34D399",
      groundColor: "#34D399",
      topPrefix: hop ? "✦ " : "♪ ",
      ears: "/\\_/\\",
      topSuffix: hop ? " ♪" : " ✦",
      midPrefix: " ",
      faceLeft: "(=",
      eyeL: "^",
      nose: "ᴥ",
      eyeR: "^",
      faceRight: "=)",
      midSuffix: hop ? "♥" : " ",
      botPrefix: "  ",
      paws: hop ? "╰^ ^╯" : "╰─✓─╯",
    };
  }

  if (mood === "warn") {
    const pulse = tick % 2 === 0;
    return {
      leftPad: 4,
      furColor: "#FBBF24",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#FBBF24",
      groundColor: "#475569",
      topPrefix: pulse ? "! " : "  ",
      ears: "╱\\_/╲",
      topSuffix: pulse ? " !" : "  ",
      midPrefix: " ",
      faceLeft: "(=",
      eyeL: "◉",
      nose: "ᴥ",
      eyeR: "◉",
      faceRight: "=)",
      botPrefix: "  ",
      paws: "╰═!═╯",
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
      ears: "╲\\_/╱",
      topSuffix: sweat,
      faceLeft: "(=",
      eyeL: "×",
      nose: "ᴥ",
      eyeR: "×",
      faceRight: "=)",
      botPrefix: " ",
      paws: "╰═✕═╯",
    };
  }

  // Idle 36-tick rich storybook loop:
  //   0..5   calm sit + asymmetric ear twitch
  //   6..7   smooth blink
  //   8..11  curious glance left / right
  //   12..18 playful pink yarn ball batting
  //   19..22 casual 2-step stroll
  //   23..29 cozy curl-up nap with floating z/Z
  //   30..35 stretch & settle back
  const phase = tick % 36;

  if (phase === 6 || phase === 7) {
    return {
      leftPad: 6,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#F59E0B",
      groundColor: "#334155",
      topPrefix: " ",
      ears: "/\\_/\\",
      faceLeft: "(=",
      eyeL: "-",
      nose: "ᴥ",
      eyeR: "-",
      faceRight: "=)",
      botPrefix: " ",
      paws: "╰─═─╯",
    };
  }

  if (phase >= 8 && phase <= 11) {
    const lookLeft = phase < 10;
    const eye = lookLeft ? "◐" : "◑";
    return {
      leftPad: 6,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#F59E0B",
      groundColor: "#334155",
      topPrefix: " ",
      ears: lookLeft ? "╱\\_/\\" : "/\\_/╲",
      faceLeft: "(=",
      eyeL: eye,
      nose: "ᴥ",
      eyeR: eye,
      faceRight: "=)",
      midSuffix: "~",
      botPrefix: " ",
      paws: "╰─═─╯",
    };
  }

  if (phase >= 12 && phase <= 18) {
    // Batting a pink yarn ball back and forth
    const sub = phase - 12;
    const ball = sub % 3 === 0 ? "●  " : sub % 3 === 1 ? " ● " : "  ●";
    return {
      leftPad: 3,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#F472B6",
      groundColor: "#334155",
      topPrefix: "    ",
      ears: sub % 2 === 0 ? "/\\_/\\" : "╱\\_/╲",
      midPrefix: "   ",
      faceLeft: "(=",
      eyeL: "^",
      nose: "ω",
      eyeR: "^",
      faceRight: "=)",
      botPrefix: ball,
      paws: sub % 2 === 0 ? "っ─═╯" : "╰─═─╯",
    };
  }

  if (phase >= 19 && phase <= 22) {
    // Leisurely stroll left & back
    const offsets = [5, 3, 5, 7];
    const x = offsets[phase - 19]!;
    const step = phase % 2 === 0;
    return {
      leftPad: x,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#94A3B8",
      groundColor: "#334155",
      topPrefix: " ",
      ears: "/\\_/\\",
      faceLeft: "(=",
      eyeL: "◕",
      nose: "ᴥ",
      eyeR: "◕",
      faceRight: "=)",
      midSuffix: step ? "~" : "∿",
      botPrefix: " ",
      paws: step ? "╰· ·╯" : "╰ · ╯",
    };
  }

  if (phase >= 23 && phase <= 29) {
    // Cozy nap with drifting indigo z -> Z
    const z = phase % 2 === 0 ? "z" : "Z";
    const drift = phase % 3 === 0 ? ` ${z}` : `  ${z}`;
    return {
      leftPad: 5,
      furColor: "#D97706",
      eyeColor: "#94A3B8",
      noseColor: "#FB7185",
      accentColor: "#818CF8",
      groundColor: "#334155",
      topPrefix: " ",
      ears: "/\\_/\\",
      topSuffix: drift,
      faceLeft: "( ",
      eyeL: "-",
      nose: ".",
      eyeR: "-",
      faceRight: " )",
      midSuffix: "~",
      botPrefix: " ",
      paws: "╰───╯",
    };
  }

  // Calm sit with occasional single-ear twitch
  const twitch = phase === 3 ? "╱\\_/\\" : phase === 33 ? "/\\_/╲" : "/\\_/\\";
  return {
    leftPad: 6,
    furColor: "#F59E0B",
    eyeColor: "#FEF3C7",
    noseColor: "#FB7185",
    accentColor: "#F59E0B",
    groundColor: "#334155",
    topPrefix: " ",
    ears: twitch,
    faceLeft: "(=",
    eyeL: "◕",
    nose: "ᴥ",
    eyeR: "◕",
    faceRight: "=)",
    midSuffix: phase % 4 === 0 ? "∿" : "~",
    botPrefix: " ",
    paws: "╰─═─╯",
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
        <Text color={f.furColor}>{f.faceLeft}</Text>
        <Text color={f.eyeColor} bold>
          {f.eyeL}
        </Text>
        <Text color={f.noseColor}>{f.nose}</Text>
        <Text color={f.eyeColor} bold>
          {f.eyeR}
        </Text>
        <Text color={f.furColor}>{f.faceRight}</Text>
        {f.midSuffix ? <Text color={f.accentColor}>{f.midSuffix}</Text> : null}
      </Text>
      <Text wrap="truncate-end">
        {pad}
        {f.botPrefix ? <Text color={f.accentColor}>{f.botPrefix}</Text> : null}
        <Text color={mood === "working" || mood === "typing" ? f.accentColor : f.furColor}>
          {f.paws}
        </Text>
        {f.botSuffix ? <Text color={f.groundColor}>{f.botSuffix}</Text> : null}
      </Text>
    </Box>
  );
}
