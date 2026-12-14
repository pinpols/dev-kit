/**
 * Configurable companion cat mascot (`CatMascot` + narrow-terminal `CatMiniFace`).
 *
 * Features:
 *   - 4 curated body silhouettes: `chibi`, `drape`, `sit` (4-row), `classic`
 *   - Optional hat slot (row 0, zero wasted height when `none`):
 *       `crown`, `tophat`, `halo`, `wizard`, `beanie`, `propeller`
 *   - 5-frame floating heart burst (`PET_HEARTS`) on `pet`
 *   - 1-line compact face (`=◕ᴥ◕=`) fallback on narrow terminals (< 78 cols)
 *   - Configurable via `~/.config/devkit/config.toml` `[mascot]`, env vars
 *     (`DEVKIT_CAT`, `DEVKIT_CAT_STYLE`, `DEVKIT_CAT_HAT`, `DEVKIT_CAT_SLEEP`),
 *     and live workbench commands (`cat`, `cat <style>`, `cat hat <name>`, `cat on|off`, `pet`).
 *
 * Frame generation lives in cat-frames.ts; this file adds settings parsing and
 * the two Ink components.
 */
import { Box, Text } from "ink";
import type { Config } from "../core/config.ts";
import {
  buildCatFrame,
  buildCompactFace,
  CAT_HATS,
  CAT_STAGE_WIDTH,
  CAT_STYLES,
  type CatHat,
  type CatMood,
  type CatSpan,
  type CatStyle,
  type MascotSettings,
} from "./cat-frames.ts";

export * from "./cat-frames.ts";

export const CAT_STYLE_LABELS: Record<CatStyle, string> = {
  chibi: "Q版收爪",
  drape: "垂肩坐姿",
  sit: "完整坐姿",
  classic: "经典圆团",
};

export const CAT_HAT_LABELS: Record<CatHat, string> = {
  none: "无帽子",
  crown: "小皇冠",
  tophat: "小礼帽",
  halo: "天使光环",
  wizard: "巫师帽",
  beanie: "毛线帽",
  propeller: "竹蜻蜓",
};

/** Resolve a user alias (`1`-`4` or style name) into a `CatStyle`. */
export function parseCatStyle(raw: string | undefined): CatStyle | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === "1" || norm === "chibi") return "chibi";
  if (norm === "2" || norm === "drape") return "drape";
  if (norm === "3" || norm === "sit") return "sit";
  if (norm === "4" || norm === "classic") return "classic";
  return null;
}

/** Resolve a user alias into a `CatHat`. */
export function parseCatHat(raw: string | undefined): CatHat | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === "off") return "none";
  return (CAT_HATS as readonly string[]).includes(norm) ? (norm as CatHat) : null;
}

export function nextCatStyle(current: CatStyle): CatStyle {
  const idx = CAT_STYLES.indexOf(current);
  return CAT_STYLES[(idx + 1) % CAT_STYLES.length]!;
}

export function nextCatHat(current: CatHat): CatHat {
  const idx = CAT_HATS.indexOf(current);
  return CAT_HATS[(idx + 1) % CAT_HATS.length]!;
}

export function pickRandomCatStyle(rng: () => number = Math.random): CatStyle {
  return CAT_STYLES[Math.floor(rng() * CAT_STYLES.length) % CAT_STYLES.length] ?? "classic";
}

export function pickRandomCatHat(rng: () => number = Math.random): CatHat {
  // ~55% clean ears without hat, ~45% surprise hat
  if (rng() < 0.55) return "none";
  const wearables = CAT_HATS.slice(1);
  return wearables[Math.floor(rng() * wearables.length) % wearables.length] ?? "none";
}

/**
 * Resolve mascot settings with precedence: env vars > config.toml `[mascot]` > built-in defaults.
 * Supports `style = "random"` and `hat = "random"` rolled once per launch.
 */
export function resolveMascotSettings(
  config?: Config,
  env: Record<string, string | undefined> = process.env,
  rng: () => number = Math.random,
): MascotSettings {
  const sec = config?.mascot ?? {};

  let enabled = typeof sec.enabled === "boolean" ? sec.enabled : true;
  const envEnabled = env.DEVKIT_CAT?.trim().toLowerCase();
  if (envEnabled === "0" || envEnabled === "false" || envEnabled === "off") enabled = false;
  if (envEnabled === "1" || envEnabled === "true" || envEnabled === "on") enabled = true;

  const rawStyle = env.DEVKIT_CAT_STYLE ?? (typeof sec.style === "string" ? sec.style : "random");
  const style =
    rawStyle.trim().toLowerCase() === "random"
      ? pickRandomCatStyle(rng)
      : (parseCatStyle(rawStyle) ?? pickRandomCatStyle(rng));

  const rawHat = env.DEVKIT_CAT_HAT ?? (typeof sec.hat === "string" ? sec.hat : "random");
  const hat =
    rawHat.trim().toLowerCase() === "random"
      ? pickRandomCatHat(rng)
      : (parseCatHat(rawHat) ?? "none");

  const envSleep = env.DEVKIT_CAT_SLEEP ? Number.parseInt(env.DEVKIT_CAT_SLEEP, 10) : Number.NaN;
  const cfgSleep = typeof sec.sleep_seconds === "number" ? sec.sleep_seconds : 8;
  const sleepSec =
    Number.isFinite(envSleep) && envSleep >= 1 && envSleep <= 600
      ? envSleep
      : Math.max(1, Math.min(600, cfgSleep));

  return { enabled, style, hat, sleepMs: sleepSec * 1000 };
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

export function CatMascot({
  mood,
  tick,
  style = "classic",
  hat = "none",
  petFrame,
}: {
  mood: CatMood;
  tick: number;
  style?: CatStyle;
  hat?: CatHat;
  petFrame?: number;
}) {
  const f = buildCatFrame(mood, tick, style, hat, petFrame);
  const rowKeys = ["hat", "ears", "face", "body", "feet"];

  return (
    <Box flexDirection="column" width={CAT_STAGE_WIDTH}>
      {f.rows.map((spans, idx) => (
        <Text key={rowKeys[idx] ?? `row-${idx}`} wrap="truncate-end">
          {renderSpans(spans, `r${idx}`)}
        </Text>
      ))}
      <Text color={f.ground.color}>{f.ground.text}</Text>
    </Box>
  );
}

export function CatMiniFace({ mood, tick }: { mood: CatMood; tick: number }) {
  const { text, color } = buildCompactFace(mood, tick);
  return (
    <Text color={color} bold>
      {text}
    </Text>
  );
}
