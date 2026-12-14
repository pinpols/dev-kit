/**
 * Deterministic cat frames: 4 body silhouettes x 7 hats x 8 moods.
 *
 * Pure data and pure functions (`buildCatFrame`, `buildCompactFace`); the React
 * components live in cat-mascot.tsx. Every row across all styles/hats/moods is
 * strictly <= CAT_STAGE_WIDTH (20 cells), enforced by cat-mascot.test.ts.
 */

export type CatMood =
  "idle" | "resting" | "typing" | "working" | "happy" | "warn" | "error" | "purring";

export const CAT_STYLES = ["chibi", "drape", "sit", "classic"] as const;
export type CatStyle = (typeof CAT_STYLES)[number];

export const CAT_HATS = [
  "none",
  "crown",
  "tophat",
  "halo",
  "wizard",
  "beanie",
  "propeller",
] as const;
export type CatHat = (typeof CAT_HATS)[number];

const HAT_ART: Record<Exclude<CatHat, "none">, { text: string; color: string }> = {
  crown: { text: " \\^^^/ ", color: "#FBBF24" },
  tophat: { text: " [___] ", color: "#94A3B8" },
  halo: { text: " (   ) ", color: "#7DD3FC" },
  wizard: { text: "  /^\\  ", color: "#818CF8" },
  beanie: { text: " (___) ", color: "#FB7185" },
  propeller: { text: "  -+-  ", color: "#38BDF8" },
};

// 5-frame rising heart burst above the sprite on `pet`.
const PET_HEARTS = ["  ♥   ♥  ", " ♥ ♥   ♥ ", "♥  ♥  ♥  ", "♥ ♥     ♥", "·   ·  · "] as const;

export const CAT_STAGE_WIDTH = 20;

const TAIL_WAVE = ["~", "∿", "∽", "∿"] as const;
const SIT_TAIL_SWAY = ["╭", "│", "╮", "│"] as const;
const SOLID_GROUND = "─".repeat(CAT_STAGE_WIDTH);

export interface CatSpan {
  text: string;
  color: string;
  bold?: boolean;
}

export interface CatFrame {
  rows: CatSpan[][];
  ground: CatSpan;
}

export interface MascotSettings {
  enabled: boolean;
  style: CatStyle;
  hat: CatHat;
  sleepMs: number;
}

const sp = (text: string, color: string, bold = false): CatSpan => ({ text, color, bold });
const blank = (n: number): CatSpan => ({ text: " ".repeat(Math.max(0, n)), color: "#F59E0B" });

/** Join spans of a row into plain text (used by layout width tests). */
export function rowPlainText(spans: CatSpan[]): string {
  return spans.map((s) => s.text).join("");
}

function parallaxGround(offset: number, reverse = false): string {
  let out = "";
  for (let i = 0; i < CAT_STAGE_WIDTH; i++) {
    const idx = reverse ? (i - offset + 40) % 4 : (i + offset) % 4;
    out += idx === 0 ? "·" : "─";
  }
  return out;
}

interface HeadState {
  leftPad: number;
  furColor: string;
  eyeColor: string;
  noseColor: string;
  accentColor: string;
  groundColor: string;
  topPrefix: string;
  ears: string;
  topSuffix: string;
  midPrefix: string;
  eyeL: string;
  nose: string;
  eyeR: string;
  midSuffix: string;
  tail: string;
  goingRight: boolean;
  alt: boolean;
  grooming: boolean;
  ground: string;
}

function resolveHead(mood: CatMood, tick: number): HeadState {
  const tail = TAIL_WAVE[tick % TAIL_WAVE.length]!;
  const alt = tick % 2 === 0;

  if (mood === "working") {
    const phase = tick % 12;
    const goingRight = phase < 6;
    const pos = goingRight ? phase + 1 : 12 - phase;
    return {
      leftPad: Math.min(pos, 5),
      furColor: "#F59E0B",
      eyeColor: "#38BDF8",
      noseColor: "#FB7185",
      accentColor: "#38BDF8",
      groundColor: "#475569",
      topPrefix: " ",
      ears: alt ? "/\\___/\\" : goingRight ? "╱\\___/\\" : "/\\___/╲",
      topSuffix: "",
      midPrefix: "",
      eyeL: goingRight ? "◑" : "◐",
      nose: " ᴥ ",
      eyeR: goingRight ? "◑" : "◐",
      midSuffix: "",
      tail: goingRight ? (alt ? "─" : "~") : "",
      goingRight,
      alt,
      grooming: false,
      ground: parallaxGround(tick, !goingRight),
    };
  }

  if (mood === "purring") {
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
      eyeL: "^",
      nose: " ω ",
      eyeR: "^",
      midSuffix: alt ? "♥" : "",
      tail,
      goingRight: true,
      alt,
      grooming: false,
      ground: SOLID_GROUND,
    };
  }

  if (mood === "typing") {
    const step = tick % 4;
    return {
      leftPad: 5,
      furColor: "#F59E0B",
      eyeColor: "#67E8F9",
      noseColor: "#FB7185",
      accentColor: "#38BDF8",
      groundColor: "#334155",
      topPrefix: " ",
      ears: step === 2 ? "╱\\___/\\" : "/\\___/\\",
      topSuffix: "",
      midPrefix: "",
      eyeL: "◐",
      nose: " ᴥ ",
      eyeR: "◐",
      midSuffix: "",
      tail,
      goingRight: false,
      alt: step % 2 === 0,
      grooming: false,
      ground: SOLID_GROUND,
    };
  }

  if (mood === "happy") {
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
      eyeL: "^",
      nose: " ᴥ ",
      eyeR: "^",
      midSuffix: "",
      tail: alt ? "♪" : "~",
      goingRight: true,
      alt,
      grooming: false,
      ground: SOLID_GROUND,
    };
  }

  if (mood === "warn") {
    const pulse = alt ? "!" : " ";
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
      eyeL: "◉",
      nose: " ᴥ ",
      eyeR: "◉",
      midSuffix: "",
      tail: "~",
      goingRight: true,
      alt,
      grooming: false,
      ground: SOLID_GROUND,
    };
  }

  if (mood === "error") {
    return {
      leftPad: 5,
      furColor: "#F43F5E",
      eyeColor: "#FDA4AF",
      noseColor: "#FB7185",
      accentColor: "#F43F5E",
      groundColor: "#475569",
      topPrefix: " ",
      ears: "/\\___/\\",
      topSuffix: alt ? "'" : "",
      midPrefix: "",
      eyeL: "×",
      nose: " ᴥ ",
      eyeR: "×",
      midSuffix: "",
      tail: "",
      goingRight: true,
      alt,
      grooming: false,
      ground: SOLID_GROUND,
    };
  }

  if (mood === "resting") {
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
      midPrefix: "",
      eyeL: "-",
      nose: " ᴥ ",
      eyeR: "-",
      midSuffix: "",
      tail: phase % 8 < 4 ? "~" : "─",
      goingRight: true,
      alt,
      grooming: false,
      ground: SOLID_GROUND,
    };
  }

  // Awake lively idle cycle (24 ticks)
  const phase = tick % 24;
  if (phase === 7 || phase === 8 || phase === 19) {
    return {
      leftPad: 5,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#F59E0B",
      groundColor: "#334155",
      topPrefix: " ",
      ears: "/\\___/\\",
      topSuffix: "",
      midPrefix: "",
      eyeL: "-",
      nose: " ᴥ ",
      eyeR: "-",
      midSuffix: "",
      tail,
      goingRight: true,
      alt,
      grooming: false,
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
      topSuffix: "",
      midPrefix: "",
      eyeL: lookLeft ? "◐" : "◑",
      nose: " ᴥ ",
      eyeR: lookLeft ? "◐" : "◑",
      midSuffix: "",
      tail,
      goingRight: !lookLeft,
      alt,
      grooming: false,
      ground: SOLID_GROUND,
    };
  }
  if (phase === 16 || phase === 17) {
    return {
      leftPad: 5,
      furColor: "#F59E0B",
      eyeColor: "#FEF3C7",
      noseColor: "#FB7185",
      accentColor: "#FDBA74",
      groundColor: "#334155",
      topPrefix: " ",
      ears: "/\\___/\\",
      topSuffix: "",
      midPrefix: "",
      eyeL: "^",
      nose: " ω ",
      eyeR: "^",
      midSuffix: "",
      tail,
      goingRight: true,
      alt,
      grooming: true,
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
    topSuffix: "",
    midPrefix: "",
    eyeL: "◕",
    nose: " ᴥ ",
    eyeR: "◕",
    midSuffix: "",
    tail,
    goingRight: true,
    alt,
    grooming: false,
    ground: SOLID_GROUND,
  };
}

function buildHeadRows(h: HeadState, extraMidSuffix?: CatSpan): [CatSpan[], CatSpan[]] {
  const r1: CatSpan[] = [blank(h.leftPad)];
  if (h.topPrefix) r1.push(sp(h.topPrefix, h.accentColor, true));
  r1.push(sp(h.ears, h.furColor, true));
  if (h.topSuffix) r1.push(sp(h.topSuffix, h.accentColor, true));

  const r2: CatSpan[] = [blank(h.leftPad)];
  if (h.midPrefix) r2.push(sp(h.midPrefix, h.accentColor));
  r2.push(
    sp("( ", h.furColor, true),
    sp(h.eyeL, h.eyeColor, true),
    sp(h.nose, h.noseColor),
    sp(h.eyeR, h.eyeColor, true),
    sp(" )", h.furColor, true),
  );
  if (extraMidSuffix) {
    r2.push(extraMidSuffix);
  } else if (h.midSuffix) {
    r2.push(sp(h.midSuffix, h.accentColor, true));
  }

  return [r1, r2];
}

function buildBodyRows(style: CatStyle, mood: CatMood, h: HeadState): CatSpan[][] {
  const pad = h.leftPad + (h.midPrefix ? h.midPrefix.length : 0);
  const pawCol =
    mood === "idle" || mood === "resting"
      ? "#FDE68A"
      : mood === "working" || mood === "typing"
        ? h.accentColor
        : h.accentColor;

  if (style === "chibi") {
    let mid = "_";
    let left = '(")';
    let right = '(")';
    if (mood === "resting") {
      left = "(_)";
      right = "(_)";
    } else if (mood === "typing") {
      mid = h.alt ? "▪" : "═";
    } else if (mood === "working") {
      mid = h.alt ? " " : "_";
    } else if (mood === "happy") {
      mid = "✓";
    } else if (mood === "warn") {
      mid = "!";
    } else if (mood === "error") {
      left = "(_)";
      right = "(_)";
      mid = "✕";
    } else if (mood === "purring") {
      mid = "♥";
    } else if (h.grooming) {
      left = "(^)";
    }
    const r3: CatSpan[] = [
      blank(pad + 1),
      sp(left, pawCol, true),
      sp(mid, h.accentColor, true),
      sp(right, pawCol, true),
    ];
    if (h.tail) r3.push(sp(h.tail, h.furColor, true));
    return [r3];
  }

  if (style === "drape") {
    let center = "u   u";
    if (mood === "resting") center = "_   _";
    else if (mood === "typing") center = h.alt ? "u ▪ u" : "u ═ u";
    else if (mood === "working") center = h.alt ? "u   u" : " u u ";
    else if (mood === "happy") center = "u ✓ u";
    else if (mood === "warn") center = "u ! u";
    else if (mood === "error") center = "_ ✕ _";
    else if (mood === "purring") center = "u ♥ u";
    else if (h.grooming) center = "^   u";

    const r3: CatSpan[] = [
      blank(pad),
      sp("/ ", h.furColor, true),
      sp(center, pawCol, true),
      sp(" \\", h.furColor, true),
    ];
    if (h.tail) r3.push(sp(h.tail, h.furColor, true));
    return [r3];
  }

  if (style === "sit") {
    let chest = "     ";
    let feet = '(")___(")';
    let tailBase = "__╯";
    if (mood === "resting") {
      chest = "  _  ";
      feet = "(_)___(_)";
      tailBase = "___";
    } else if (mood === "typing") {
      chest = h.alt ? " ▪═▪ " : " ═▪═ ";
    } else if (mood === "working") {
      feet = h.alt ? '(")___(")' : ' (")_(") ';
      tailBase = h.alt ? "__╯" : "__~";
    } else if (mood === "happy") {
      chest = "  ✓  ";
    } else if (mood === "warn") {
      chest = "  !  ";
    } else if (mood === "error") {
      chest = "  ✕  ";
      feet = "(_)___(_)";
      tailBase = "___";
    } else if (mood === "purring") {
      chest = "  ♥  ";
    } else if (h.grooming) {
      chest = " ^   ";
    }

    const r3: CatSpan[] = [
      blank(pad + 1),
      sp("/", h.furColor, true),
      sp(chest, mood === "idle" || mood === "working" ? pawCol : h.accentColor, true),
      sp(`\\${tailBase}`, h.furColor, true),
    ];
    const r4: CatSpan[] = [blank(pad), sp(feet, pawCol, true)];
    return [r3, r4];
  }

  // `classic` — original round loaf `( u   u )~`
  let center = "u   u";
  if (mood === "resting") center = "_   _";
  else if (mood === "typing") center = h.alt ? "u ▪ u" : "u ═ u";
  else if (mood === "working") center = h.alt ? "u   u" : " u u ";
  else if (mood === "happy") center = "u ✓ u";
  else if (mood === "warn") center = "u ! u";
  else if (mood === "error") center = "_ ✕ _";
  else if (mood === "purring") center = "u ♥ u";
  else if (h.grooming) center = "^   u";

  const r3: CatSpan[] = [
    blank(pad),
    sp("( ", h.furColor, true),
    sp(center, h.accentColor, true),
    sp(" )", h.furColor, true),
  ];
  if (h.tail) r3.push(sp(h.tail, h.accentColor, true));
  return [r3];
}

/** Deterministic frame generator (exported for layout & config tests). */
export function buildCatFrame(
  mood: CatMood,
  tick: number,
  style: CatStyle = "classic",
  hat: CatHat = "none",
  petFrame?: number,
): CatFrame {
  const h = resolveHead(mood, tick);
  const sitTail =
    style === "sit" && mood !== "resting" && mood !== "error"
      ? sp(` ${SIT_TAIL_SWAY[tick % SIT_TAIL_SWAY.length]!}`, h.furColor, true)
      : undefined;
  const [r1, r2] = buildHeadRows(h, sitTail);
  const body = buildBodyRows(style, mood, h);
  const rows: CatSpan[][] = [];

  // Optional row 0: 5-frame pet heart burst takes precedence over static hat;
  // when neither is active, row 0 is omitted so zero vertical space is wasted.
  const earPad = h.leftPad + h.topPrefix.length;
  if (petFrame !== undefined && petFrame >= 0 && petFrame < PET_HEARTS.length) {
    rows.push([blank(Math.max(0, earPad - 1)), sp(PET_HEARTS[petFrame]!, "#F472B6", true)]);
  } else if (hat !== "none") {
    const art = HAT_ART[hat];
    rows.push([blank(earPad), sp(art.text, art.color, true)]);
  }

  rows.push(r1, r2, ...body);
  return {
    rows,
    ground: sp(h.ground, h.groundColor),
  };
}

/** Compact 1-line face for narrow terminals (< 78 cols). */
export function buildCompactFace(mood: CatMood, tick: number): { text: string; color: string } {
  const alt = tick % 2 === 0;
  if (mood === "working") return { text: alt ? "=◑ᴥ◑=»" : "=◐ᴥ◐=›", color: "#38BDF8" };
  if (mood === "purring") return { text: alt ? "♥ =^ω^=" : "· =^ω^=", color: "#F472B6" };
  if (mood === "typing") return { text: "=◐ᴥ◐=", color: "#67E8F9" };
  if (mood === "happy") return { text: "✦ =^ᴥ^=", color: "#34D399" };
  if (mood === "warn") return { text: "! =◉ᴥ◉=", color: "#FBBF24" };
  if (mood === "error") return { text: "=×ᴥ×=", color: "#F43F5E" };
  if (mood === "resting") return { text: alt ? "=-ᴥ-= z" : "=-ᴥ-= Z", color: "#D97706" };
  return { text: tick % 16 === 7 ? "=-ᴥ-=" : "=◕ᴥ◕=", color: "#F59E0B" };
}
