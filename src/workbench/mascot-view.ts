/**
 * Cat stage layout: which sprite to show, in which mood, and how wide the
 * command column becomes. Pure function of view inputs so the workbench render
 * tree and the layout rules stay independently testable.
 */
import { CAT_STAGE_WIDTH, type CatMood } from "./cat-frames.ts";
import { deriveLayoutTier } from "./layout-tier.ts";

export interface CatStage {
  mood: CatMood;
  showCat: boolean;
  showMiniCat: boolean;
  mainWidth: number;
  boxWidth: number;
}

export function deriveCatStage(opts: {
  cols: number;
  pendingConfirm: boolean;
  /** Number of running background tasks (>0 wins over every other mood). */
  runningTasks: number;
  bufEmpty: boolean;
  isCatPicker: boolean;
  isSleeping: boolean;
  moodOverride: CatMood | null;
  mascotEnabled: boolean;
  /** Number of rows currently visible in the candidate dropdown. */
  visibleCount: number;
}): CatStage {
  const mood: CatMood = opts.pendingConfirm
    ? "warn"
    : opts.runningTasks > 0
      ? "working"
      : opts.isCatPicker
        ? "idle"
        : (opts.moodOverride ??
          (opts.bufEmpty ? (opts.isSleeping ? "resting" : "idle") : "typing"));
  const layout = deriveLayoutTier(opts.cols);
  const showCat =
    (opts.mascotEnabled || opts.isCatPicker) &&
    (layout.showFullMascot || (opts.isCatPicker && opts.cols >= 78)) &&
    (opts.visibleCount === 0 || opts.isCatPicker || opts.pendingConfirm);
  const showMiniCat =
    opts.mascotEnabled && layout.showMiniMascot && opts.visibleCount === 0 && !opts.pendingConfirm;
  const boxWidth = CAT_STAGE_WIDTH + 2;
  return {
    mood,
    showCat,
    showMiniCat,
    mainWidth: showCat ? opts.cols - boxWidth : opts.cols,
    boxWidth,
  };
}
