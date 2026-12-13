/**
 * Studio-crafted 3-posture + ground-track companion cat mascot (`CatMascot`).
 *
 * Distinct silhouettes per behavioral posture so head and body never look
 * like identical stacked parentheses:
 *   - Sitting (`idle` / `typing` / `happy` / `warn` / `error` / `purring`):
 *       compact pointed ears `╱╲_╱╲`, round face `( ◕ᴥ◕ )`, flared pear-shaped
 *       body `╱  u u  ╲__╯` with white-paw mittens and a connected swaying tail.
 *   - Resting (`resting`, after 8s idle):
 *       sinks 1 row down into a curled-up sleeping loaf `╭( -ᴥ- )───╮` with
 *       drifting indigo `z`/`Z` and rare dreamy ear twitches.
 *   - Running (`working`, active background tasks):
 *       stretches horizontally into a side-profile bounding cat with streaming
 *       tail, 2-phase alternating legs (`╱ ╲  ╱ ╲` ↔ `╲ ╱ ╲ ╱`), and
 *       direction-synced parallax ground pebbles.
 *
 * Every row across all 8 moods is strictly <= CAT_STAGE_WIDTH (20 cells).
 */
import { Box, Text } from "ink";

export type CatMood =
  "idle" | "resting" | "typing" | "working" | "happy" | "warn" | "error" | "purring";

export const CAT_STAGE_WIDTH = 20;

export interface CatSpan {
  text: string;
  color: string;
  bold?: boolean;
}

export interface CatFrame {
  rows: [CatSpan[], CatSpan[], CatSpan[]];
  ground: CatSpan;
}

const SOLID_GROUND = "─".repeat(CAT_STAGE_WIDTH);
const TAIL_SWAY = ["╭", "│", "╮", "│"] as const;

const sp = (text: string, color: string, bold = false): CatSpan => ({ text, color, bold });
const blank = (n: number): CatSpan => ({ text: " ".repeat(Math.max(0, n)), color: "#F59E0B" });

function parallaxGround(offset: number, reverse = false): string {
  let out = "";
  for (let i = 0; i < CAT_STAGE_WIDTH; i++) {
    const idx = reverse ? (i - offset + 40) % 4 : (i + offset) % 4;
    out += idx === 0 ? "·" : "─";
  }
  return out;
}

/** Join spans of a row into plain text (used by layout width tests). */
export function rowPlainText(spans: CatSpan[]): string {
  return spans.map((s) => s.text).join("");
}

interface SittingOptions {
  leftPad?: number;
  fur?: string;
  eyeColor?: string;
  noseColor?: string;
  pawColor?: string;
  accentColor?: string;
  groundColor?: string;
  ears?: string;
  topLeft?: string;
  topRight?: string;
  eyeL?: string;
  nose?: string;
  eyeR?: string;
  tailTip?: string;
  tailTipColor?: string;
  paws?: string;
  tailBase?: string;
}

/**
 * Sitting 3/4 silhouette (all centered strictly on col +4, tail column at col +11):
 *   Row 1:  `  ╱╲_╱╲`         (cols 2..6)
 *   Row 2:  ` ( ◕ᴥ◕ )   ╭`    (face cols 1..7, tail tip col 11)
 *   Row 3:  `╱  u u  ╲__╯`    (flared body cols 0..8, paws cols 2..6, tail cols 9..11)
 */
function sittingFrame(o: SittingOptions = {}): CatFrame {
  const pad = o.leftPad ?? 4;
  const fur = o.fur ?? "#F59E0B";
  const eyeColor = o.eyeColor ?? "#FEF3C7";
  const noseColor = o.noseColor ?? "#FB7185";
  const pawColor = o.pawColor ?? "#FDE68A";
  const accent = o.accentColor ?? fur;
  const groundColor = o.groundColor ?? "#334155";
  const ears = o.ears ?? "╱╲_╱╲";
  const topLeft = o.topLeft ?? "  ";
  const topRight = o.topRight ?? "";
  const eyeL = o.eyeL ?? "◕";
  const nose = o.nose ?? "ᴥ";
  const eyeR = o.eyeR ?? "◕";
  const paws = o.paws ?? " u u ";
  const tailBase = o.tailBase ?? "__╯";
  const tailTip = o.tailTip ?? "╭";
  const tailTipColor = o.tailTipColor ?? fur;

  const r1: CatSpan[] = [blank(pad)];
  if (topLeft) r1.push(sp(topLeft, accent, true));
  r1.push(sp(ears, fur, true));
  if (topRight) r1.push(sp(topRight, accent, true));

  const r2: CatSpan[] = [
    blank(pad + 1),
    sp("( ", fur, true),
    sp(eyeL, eyeColor, true),
    sp(nose, noseColor),
    sp(eyeR, eyeColor, true),
    sp(" )", fur, true),
  ];
  if (tailTip) {
    r2.push(blank(3), sp(tailTip, tailTipColor, true));
  }

  const r3: CatSpan[] = [
    blank(pad),
    sp("╱ ", fur, true),
    sp(paws, pawColor, true),
    sp(` ╲${tailBase}`, fur, true),
  ];

  return {
    rows: [r1, r2, r3],
    ground: sp(SOLID_GROUND, groundColor),
  };
}

/** Curled-up sleeping loaf silhouette (sinks 1 row down onto the ground). */
function restingFrame(tick: number): CatFrame {
  const phase = tick % 16;
  const fur = "#D97706";
  const zBig = phase % 4 < 2 ? "Z" : "z";
  const zSmall = phase % 4 < 2 ? "z" : "·";
  const zShift = phase % 6 < 3 ? 0 : 1;
  const ears = phase === 11 ? "/╲_╱╲" : "╱╲_╱╲";

  const r1: CatSpan[] = [blank(13 + zShift), sp(zBig, "#818CF8", true)];
  const r2: CatSpan[] = [
    blank(6),
    sp(ears, fur, true),
    blank(2 + (zShift === 0 ? 0 : 1)),
    sp(zSmall, "#6366F1"),
  ];
  const r3: CatSpan[] = [
    blank(4),
    sp("╭( ", fur, true),
    sp("-", "#94A3B8", true),
    sp("ᴥ", "#FB7185"),
    sp("-", "#94A3B8", true),
    sp(" )───╮", fur, true),
  ];

  return {
    rows: [r1, r2, r3],
    ground: sp(SOLID_GROUND, "#334155"),
  };
}

/** Stretched horizontal running cat with 2-phase bounding legs & parallax ground. */
function runningFrame(tick: number): CatFrame {
  const phase = tick % 14;
  const goingRight = phase < 7;
  const pad = goingRight ? phase : 13 - phase;
  const alt = tick % 2 === 0;
  const fur = "#F59E0B";
  const paws = "#FDE68A";
  const eye = "#38BDF8";
  const nose = "#FB7185";
  const speed = "#38BDF8";

  if (goingRight) {
    const r1: CatSpan[] = [
      blank(pad),
      sp(alt ? "╭" : "~", fur, true),
      blank(4),
      sp(alt ? "╱╲_╱╲" : "/╲_╱╲", fur, true),
    ];
    const r2: CatSpan[] = [
      blank(pad),
      sp("╰───( ", fur, true),
      sp("◑", eye, true),
      sp("ᴥ", nose),
      sp("◑", eye, true),
      sp(" )", fur, true),
      sp(alt ? "»" : "›", speed, true),
    ];
    const r3: CatSpan[] = [blank(pad), sp(alt ? " ╱ ╲  ╱ ╲" : "  ╲ ╱ ╲ ╱", paws, true)];
    return {
      rows: [r1, r2, r3],
      ground: sp(parallaxGround(tick, false), "#475569"),
    };
  }

  const r1: CatSpan[] = [
    blank(pad + 2),
    sp(alt ? "╱╲_╱╲" : "╱╲_╱\\", fur, true),
    blank(4),
    sp(alt ? "╮" : "~", fur, true),
  ];
  const r2: CatSpan[] = [
    blank(pad),
    sp(alt ? "«" : "‹", speed, true),
    sp("( ", fur, true),
    sp("◐", eye, true),
    sp("ᴥ", nose),
    sp("◐", eye, true),
    sp(" )───╯", fur, true),
  ];
  const r3: CatSpan[] = [blank(pad), sp(alt ? "  ╱ ╲  ╱ ╲" : "   ╲ ╱ ╲ ╱", paws, true)];
  return {
    rows: [r1, r2, r3],
    ground: sp(parallaxGround(tick, true), "#475569"),
  };
}

/** Deterministic 3-line + ground frame generator (exported for layout tests). */
export function buildCatFrame(mood: CatMood, tick: number): CatFrame {
  const tail = TAIL_SWAY[tick % TAIL_SWAY.length]!;

  if (mood === "working") {
    return runningFrame(tick);
  }
  if (mood === "resting") {
    return restingFrame(tick);
  }

  if (mood === "typing") {
    const step = tick % 4;
    return sittingFrame({
      eyeColor: "#67E8F9",
      eyeL: "◐",
      eyeR: "◐",
      ears: step === 2 ? "/╲_╱╲" : "╱╲_╱╲",
      pawColor: "#38BDF8",
      paws: step % 2 === 0 ? "▪ ═ ▪" : "═ ▪ ═",
      tailTip: tail,
    });
  }

  if (mood === "purring") {
    const alt = tick % 2 === 0;
    return sittingFrame({
      accentColor: "#F472B6",
      noseColor: "#F472B6",
      pawColor: "#F472B6",
      topLeft: alt ? "♥ " : "· ",
      topRight: alt ? " ·" : " ♥",
      eyeL: "^",
      nose: "ω",
      eyeR: "^",
      paws: "u ♥ u",
      tailTip: tail,
    });
  }

  if (mood === "happy") {
    const alt = tick % 2 === 0;
    return sittingFrame({
      fur: "#34D399",
      accentColor: "#34D399",
      pawColor: "#A7F3D0",
      groundColor: "#10B981",
      topLeft: alt ? "✦ " : "♪ ",
      topRight: alt ? " ♪" : " ✦",
      eyeL: "^",
      eyeR: "^",
      paws: "u ✓ u",
      tailTip: tail,
    });
  }

  if (mood === "warn") {
    const pulse = tick % 2 === 0;
    return sittingFrame({
      fur: "#FBBF24",
      accentColor: "#FBBF24",
      pawColor: "#FEF3C7",
      topLeft: pulse ? "! " : "  ",
      topRight: pulse ? " !" : "",
      ears: "/╲_╱\\",
      eyeL: "◉",
      eyeR: "◉",
      paws: "u ! u",
      tailTip: "│",
    });
  }

  if (mood === "error") {
    const sweat = tick % 2 === 0 ? " '" : "";
    return sittingFrame({
      fur: "#F43F5E",
      eyeColor: "#FDA4AF",
      accentColor: "#FDA4AF",
      pawColor: "#FDA4AF",
      topRight: sweat,
      eyeL: "×",
      eyeR: "×",
      paws: "_ ✕ _",
      tailTip: "",
      tailBase: "___",
    });
  }

  // Awake lively idle cycle (24 ticks):
  //   sit & tail sway -> single-ear twitch -> slow blink -> glance L/R -> paw-lift
  const phase = tick % 24;
  if (phase === 7 || phase === 8 || phase === 19) {
    return sittingFrame({ eyeL: "-", eyeR: "-", tailTip: tail });
  }
  if (phase >= 11 && phase <= 14) {
    const lookLeft = phase < 13;
    return sittingFrame({
      ears: lookLeft ? "/╲_╱╲" : "╱╲_╱\\",
      eyeL: lookLeft ? "◐" : "◑",
      eyeR: lookLeft ? "◐" : "◑",
      tailTip: tail,
    });
  }
  if (phase === 16 || phase === 17) {
    return sittingFrame({
      eyeL: "^",
      nose: "ω",
      eyeR: "^",
      paws: " ^ u ",
      tailTip: tail,
    });
  }

  return sittingFrame({
    ears: phase === 3 ? "/╲_╱╲" : phase === 22 ? "╱╲_╱\\" : "╱╲_╱╲",
    tailTip: tail,
  });
}

function renderSpans(spans: CatSpan[], rowTag: string) {
  let col = 0;
  return spans.map((s) => {
    const key = `${rowTag}-${col}-${s.color}-${s.text}`;
    col += s.text.length;
    return (
      <Text key={key} color={s.color} bold={s.bold}>
        {s.text}
      </Text>
    );
  });
}

export function CatMascot({ mood, tick }: { mood: CatMood; tick: number }) {
  const f = buildCatFrame(mood, tick);

  return (
    <Box flexDirection="column" width={CAT_STAGE_WIDTH}>
      <Text wrap="truncate-end">{renderSpans(f.rows[0], "r0")}</Text>
      <Text wrap="truncate-end">{renderSpans(f.rows[1], "r1")}</Text>
      <Text wrap="truncate-end">{renderSpans(f.rows[2], "r2")}</Text>
      <Text color={f.ground.color}>{f.ground.text}</Text>
    </Box>
  );
}
