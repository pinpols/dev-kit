/**
 * Responsive terminal width layout tiers for the inline workbench.
 *
 * Replaces macOS window auto-resizing with pure width-driven adaptation so
 * user window dimensions are always respected and business content keeps
 * priority over decorative chrome.
 */

export type LayoutTier = "wide" | "standard" | "compact" | "narrow" | "minimal";

export interface LayoutPolicy {
  tier: LayoutTier;
  showFullMascot: boolean;
  showMiniMascot: boolean;
  showDescriptions: boolean;
  showQuickBar: boolean;
}

export function deriveLayoutTier(cols: number): LayoutPolicy {
  if (cols >= 120) {
    return {
      tier: "wide",
      showFullMascot: true,
      showMiniMascot: false,
      showDescriptions: true,
      showQuickBar: true,
    };
  }
  if (cols >= 100) {
    return {
      tier: "standard",
      showFullMascot: true,
      showMiniMascot: false,
      showDescriptions: true,
      showQuickBar: true,
    };
  }
  if (cols >= 80) {
    return {
      tier: "compact",
      showFullMascot: false,
      showMiniMascot: true,
      showDescriptions: true,
      showQuickBar: true,
    };
  }
  if (cols >= 60) {
    return {
      tier: "narrow",
      showFullMascot: false,
      showMiniMascot: false,
      showDescriptions: false,
      showQuickBar: false,
    };
  }
  return {
    tier: "minimal",
    showFullMascot: false,
    showMiniMascot: false,
    showDescriptions: false,
    showQuickBar: false,
  };
}
