/**
 * Explicit discriminated-union input mode state machine for the inline Ink workbench.
 *
 * Pure functions with zero React/Ink/terminal I/O so every mode transition
 * (`editing` / `suggesting` / `searching` / `quick` / `confirming`) can be
 * exhaustively unit-tested without PTY timing races.
 */

export type InputMode =
  | { kind: "confirming"; operation: string }
  | { kind: "searching"; query: string; selected: number }
  | { kind: "suggesting"; selected: number; count: number }
  | { kind: "quick"; selected: number }
  | { kind: "editing" };

export interface ModeSnapshot {
  pendingConfirmSummary: string | null;
  searchMode: boolean;
  searchQuery: string;
  searchIdx: number;
  suggestionCount: number;
  selectedSuggestion: number;
  dismissed: boolean;
  quickIdx: number;
  bufLen: number;
}

/** Derive the single active InputMode with strict precedence (confirming > searching > suggesting > quick > editing). */
export function deriveInputMode(s: ModeSnapshot): InputMode {
  if (s.pendingConfirmSummary !== null) {
    return { kind: "confirming", operation: s.pendingConfirmSummary };
  }
  if (s.searchMode) {
    return { kind: "searching", query: s.searchQuery, selected: s.searchIdx };
  }
  if (s.suggestionCount > 0 && !s.dismissed) {
    return { kind: "suggesting", selected: s.selectedSuggestion, count: s.suggestionCount };
  }
  if (s.bufLen === 0 && s.quickIdx >= 0) {
    return { kind: "quick", selected: s.quickIdx };
  }
  return { kind: "editing" };
}

export type EscapeAction =
  | "cancel_confirm"
  | "exit_search"
  | "dismiss_suggestions"
  | "clear_input"
  | "cancel_task"
  | "arm_exit"
  | "exit";

/** Deterministic Escape key transition across all InputModes. */
export function planEscapeAction(params: {
  mode: InputMode;
  bufLen: number;
  histPos: number;
  quickIdx: number;
  runningTaskCount: number;
  lastEscAt: number;
  now: number;
  doubleEscWindowMs?: number;
}): EscapeAction {
  const { mode, bufLen, histPos, quickIdx, runningTaskCount, lastEscAt, now } = params;
  const windowMs = params.doubleEscWindowMs ?? 1500;
  switch (mode.kind) {
    case "confirming":
      return "cancel_confirm";
    case "searching":
      return "exit_search";
    case "suggesting":
      return "dismiss_suggestions";
    case "quick":
      return "clear_input";
    case "editing":
      if (bufLen > 0 || histPos >= 0 || quickIdx >= 0) return "clear_input";
      if (runningTaskCount > 0) return "cancel_task";
      return now - lastEscAt < windowMs ? "exit" : "arm_exit";
  }
}
