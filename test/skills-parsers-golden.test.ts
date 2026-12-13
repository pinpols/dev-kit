import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import corpus from "../legacy-py/tests/golden/corpus/corpus.json";
import { parseCisco, parseNvidia } from "../src/modules/skills/parsers.ts";
import { fixtureBytes } from "./skills-helpers.ts";

// Mirrors tests/golden/generate.py parser_corpus() ser(): dataclass fields in
// order, enums as .value (already plain strings here), sets sorted.
function ser(o: unknown): unknown {
  if (Array.isArray(o)) return o.map(ser);
  if (o && typeof o === "object") {
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, ser(v)]));
  }
  return o;
}

const parsers = (
  corpus as unknown as {
    parsers: Record<string, { exit: number; sha256: string; parsed: unknown }>;
  }
).parsers;

for (const [name, expected] of Object.entries(parsers)) {
  test(`parser corpus: ${name}`, () => {
    const raw = fixtureBytes(name);
    expect(createHash("sha256").update(raw).digest("hex")).toBe(expected.sha256);
    const fn = name.startsWith("cisco") ? parseCisco : parseNvidia;
    const parsed = ser(fn(raw, expected.exit, { content_hash: `content-${name}` }));
    expect(parsed).toEqual(expected.parsed);
    // dataclass field order (corpus keys are stored sorted)
    expect(Object.keys(parsed as object).slice(0, 4)).toEqual([
      "engine",
      "display_name",
      "engine_version",
      "rules_fingerprint",
    ]);
  });
}
