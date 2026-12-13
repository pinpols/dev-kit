import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseCisco, parseNvidia } from "../src/modules/skills/parsers.ts";

export const FIXTURES = join(import.meta.dir, "..", "legacy-py", "tests", "fixtures", "scans");

export const EXIT_CODES: Record<string, number> = {
  "cisco_info.json": 0,
  "cisco_low_info.json": 0,
  "cisco_clean.json": 0,
  "cisco_truncated.json": 0,
  "nvidia_critical_partial.json": 1,
  "nvidia_medium_high.json": 0,
  "nvidia_low_high.json": 0,
  "nvidia_clean.json": 0,
};

export const fixtureBytes = (name: string): Uint8Array => readFileSync(join(FIXTURES, name));
export const fixtureJson = (name: string): any =>
  JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));

export function parseFixture(engine: "cisco" | "nvidia", name: string) {
  const parser = engine === "cisco" ? parseCisco : parseNvidia;
  return parser(fixtureBytes(name), EXIT_CODES[name] as number, {
    content_hash: `content-${name}`,
  });
}

export function makeSkillTree(root: string, name: string, body = "# Demo\n"): string {
  const skill = join(root, name);
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), `---\nname: ${name}\nlicense: MIT\n---\n\n${body}`);
  writeFileSync(join(skill, "notes.txt"), body);
  return skill;
}

export const enc = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));
