/**
 * Workbench companion-cat state machine: visibility, skin/hat, mood flashes,
 * notices, the pet animation frame and the clock that drives animation.
 *
 * Extracted from ink-workbench.tsx so the command loop only routes `cat`/`pet`
 * here and the render tree receives plain values.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CAT_HAT_LABELS,
  CAT_STYLE_LABELS,
  type CatHat,
  type CatMood,
  type CatStyle,
  type MascotSettings,
  nextCatHat,
  nextCatStyle,
  parseCatHat,
  parseCatStyle,
  pickRandomCatHat,
  pickRandomCatStyle,
} from "./cat-mascot.tsx";
import type { WorkbenchNotice } from "./workbench-view.tsx";

export interface MascotApi {
  tick: number;
  enabled: boolean;
  style: CatStyle;
  hat: CatHat;
  moodOverride: CatMood | null;
  petFrame: number | undefined;
  notice: WorkbenchNotice | null;
  flashMood: (mood: CatMood) => void;
  showNotice: (tone: WorkbenchNotice["tone"], text: string) => void;
  /** Reset transient feedback while the user types. */
  clearTransient: () => void;
  /** Record user/background activity so the cat does not fall asleep. */
  markActivity: () => void;
  isSleeping: (idle: boolean) => boolean;
  /** Handle `pet` and `cat …`; returns false when the words are not ours. */
  handleCommand: (words: string[]) => boolean;
}

export function useMascot(opts: { initial: MascotSettings; active: boolean }): MascotApi {
  const { initial, active } = opts;
  const [tick, setTick] = useState(0);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [style, setStyle] = useState(initial.style);
  const [hat, setHat] = useState(initial.hat);
  const [moodOverride, setMoodOverride] = useState<CatMood | null>(null);
  const [notice, setNotice] = useState<WorkbenchNotice | null>(null);
  const [petStartTick, setPetStartTick] = useState<number | null>(null);

  const lastActivityAtRef = useRef(Date.now());
  const moodTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const markActivity = useCallback(() => {
    lastActivityAtRef.current = Date.now();
  }, []);

  const flashMood = useCallback((mood: CatMood) => {
    setMoodOverride(mood);
    if (moodTimerRef.current) clearTimeout(moodTimerRef.current);
    moodTimerRef.current = setTimeout(() => setMoodOverride(null), 3500);
  }, []);

  const showNotice = useCallback(
    (tone: WorkbenchNotice["tone"], text: string) => {
      setNotice({ tone, text });
      flashMood(tone === "ok" ? "happy" : tone === "warn" ? "warn" : "error");
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = setTimeout(() => setNotice(null), 4500);
    },
    [flashMood],
  );

  useEffect(
    () => () => {
      if (moodTimerRef.current) clearTimeout(moodTimerRef.current);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    },
    [],
  );

  // Snappy 260ms cadence while tasks sprint, calm 550ms when idle/typing.
  const tickMs = active ? 260 : 550;
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), tickMs);
    return () => clearInterval(id);
  }, [tickMs]);

  const isSleeping = useCallback(
    (idle: boolean) =>
      !active && idle && !moodOverride && Date.now() - lastActivityAtRef.current >= initial.sleepMs,
    [active, moodOverride, initial.sleepMs],
  );

  const petFrame =
    petStartTick !== null && tick - petStartTick >= 0 && tick - petStartTick < 5
      ? tick - petStartTick
      : undefined;

  const handleCommand = useCallback(
    (words: string[]): boolean => {
      if (words[0] === "pet") {
        setPetStartTick(tick);
        flashMood("purring");
        setNotice({ tone: "ok", text: "咪呜~ ♥" });
        if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = setTimeout(() => setNotice(null), 3500);
        return true;
      }
      if (words[0] !== "cat") return false;

      const sub = words[1]?.toLowerCase();
      if (!sub) {
        const next = nextCatStyle(style);
        setEnabled(true);
        setStyle(next);
        showNotice(
          "ok",
          `小猫皮肤：${CAT_STYLE_LABELS[next]} (${next}) · 帽子：${CAT_HAT_LABELS[hat]}`,
        );
        return true;
      }
      if (sub === "off" || sub === "hide") {
        setEnabled(false);
        showNotice(
          "warn",
          "已隐藏小猫（输入 cat on 重新显示，或配置 ~/.config/devkit/config.toml）",
        );
        return true;
      }
      if (sub === "on" || sub === "show") {
        setEnabled(true);
        showNotice("ok", `已显示小猫：${CAT_STYLE_LABELS[style]} (${style})`);
        return true;
      }
      if (sub === "random") {
        const nextS = pickRandomCatStyle();
        const nextH = pickRandomCatHat();
        setEnabled(true);
        setStyle(nextS);
        setHat(nextH);
        showNotice("ok", `已随机抽取：${CAT_STYLE_LABELS[nextS]} + ${CAT_HAT_LABELS[nextH]}`);
        return true;
      }
      if (sub === "hat") {
        const arg = words[2]?.toLowerCase();
        const nextH = !arg
          ? nextCatHat(hat)
          : arg === "random"
            ? pickRandomCatHat()
            : parseCatHat(arg);
        if (!nextH) {
          showNotice(
            "err",
            "未知帽子 · 可选：none · crown · tophat · halo · wizard · beanie · propeller · random",
          );
          return true;
        }
        setEnabled(true);
        setHat(nextH);
        showNotice("ok", `小猫帽子：${CAT_HAT_LABELS[nextH]} (${nextH})`);
        return true;
      }
      if (sub === "status") {
        showNotice(
          "ok",
          `小猫：${enabled ? "开" : "关"} · 皮肤 ${CAT_STYLE_LABELS[style]}(${style}) · 帽子 ${CAT_HAT_LABELS[hat]}(${hat}) · ${Math.round(initial.sleepMs / 1000)}s入睡`,
        );
        return true;
      }
      const parsed = parseCatStyle(sub);
      if (parsed) {
        setEnabled(true);
        setStyle(parsed);
        showNotice("ok", `小猫皮肤：${CAT_STYLE_LABELS[parsed]} (${parsed})`);
        return true;
      }
      showNotice(
        "err",
        "用法：cat [chibi|drape|sit|classic|1-4|random] · cat hat [crown|halo|wizard|none] · cat on|off",
      );
      return true;
    },
    [tick, style, hat, enabled, initial.sleepMs, flashMood, showNotice],
  );

  return {
    tick,
    enabled,
    style,
    hat,
    moodOverride,
    petFrame,
    notice,
    flashMood,
    showNotice,
    clearTransient: () => {
      setNotice(null);
      setMoodOverride(null);
    },
    markActivity,
    isSleeping,
    handleCommand,
  };
}
