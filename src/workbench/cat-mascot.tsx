/**
 * Animated bottom-right companion cat mascot (Claude Code Buddy aesthetic).
 * Pure presentational Ink component driven by `mood` and a 500ms `tick`.
 */
import { Box, Text } from "ink";
import type React from "react";

export type CatMood = "idle" | "working" | "happy" | "warn" | "error";

const IDLE_SEQ = [0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0] as const;

export function CatMascot({ mood, tick }: { mood: CatMood; tick: number }) {
  let ears = " /\\___/\\ ";
  let face: React.ReactNode = (
    <Text>
      <Text color="#F59E0B">(</Text> <Text color="#FEF3C7">◕</Text> <Text color="#FB7185">ᴥ</Text>{" "}
      <Text color="#FEF3C7">◕</Text> <Text color="#F59E0B">)</Text>
    </Text>
  );
  let paws: React.ReactNode = (
    <Text>
      <Text color="#F59E0B"> ╰─</Text>
      <Text color="#38BDF8">═══</Text>
      <Text color="#F59E0B">─╯ </Text>
    </Text>
  );
  let earColor = "#F59E0B";

  if (mood === "working") {
    const step = tick % 4;
    ears = step % 2 === 0 ? " /\\___/\\ " : " ╱\\___/╲ ";
    const eye = step === 1 ? "◐" : step === 3 ? "◑" : "◕";
    face = (
      <Text>
        <Text color="#F59E0B">(</Text> <Text color="#38BDF8">{eye}</Text>{" "}
        <Text color="#FB7185">ᴥ</Text> <Text color="#38BDF8">{eye}</Text>{" "}
        <Text color="#F59E0B">)</Text>
      </Text>
    );
    const keys = step % 2 === 0 ? "▪═▪" : "═▪═";
    paws = (
      <Text>
        <Text color="#F59E0B"> ╰─</Text>
        <Text color="#38BDF8" bold>
          {keys}
        </Text>
        <Text color="#F59E0B">─╯ </Text>
      </Text>
    );
  } else if (mood === "happy") {
    earColor = "#34D399";
    face = (
      <Text>
        <Text color="#34D399">(</Text> <Text color="#FEF3C7">^</Text> <Text color="#FB7185">ᴥ</Text>{" "}
        <Text color="#FEF3C7">^</Text> <Text color="#34D399">)</Text>
      </Text>
    );
    paws = (
      <Text>
        <Text color="#34D399"> ╰─✦✓✦─╯ </Text>
      </Text>
    );
  } else if (mood === "warn") {
    earColor = "#FBBF24";
    ears = " ╱\\___/╲ ";
    face = (
      <Text>
        <Text color="#FBBF24">(</Text> <Text color="#FBBF24">◉</Text> <Text color="#FB7185">ᴥ</Text>{" "}
        <Text color="#FBBF24">◉</Text> <Text color="#FBBF24">)</Text>
      </Text>
    );
    paws = (
      <Text>
        <Text color="#FBBF24"> ╰─═!═─╯ </Text>
      </Text>
    );
  } else if (mood === "error") {
    earColor = "#F43F5E";
    face = (
      <Text>
        <Text color="#F43F5E">(</Text> <Text color="#F43F5E">×</Text> <Text color="#FB7185">ᴥ</Text>{" "}
        <Text color="#F43F5E">×</Text> <Text color="#F43F5E">)</Text>
      </Text>
    );
    paws = (
      <Text>
        <Text color="#F43F5E"> ╰─═✕═─╯ </Text>
      </Text>
    );
  } else {
    const frame = IDLE_SEQ[tick % IDLE_SEQ.length]!;
    if (frame === 1) ears = " ╱\\___/╲ ";
    if (frame === 2) {
      face = (
        <Text>
          <Text color="#F59E0B">(</Text> <Text color="#FEF3C7">-</Text>{" "}
          <Text color="#FB7185">ᴥ</Text> <Text color="#FEF3C7">-</Text>{" "}
          <Text color="#F59E0B">)</Text>
        </Text>
      );
    }
  }

  return (
    <Box flexDirection="column" alignItems="flex-end">
      <Text color={earColor} bold>
        {ears}
      </Text>
      {face}
      {paws}
    </Box>
  );
}
