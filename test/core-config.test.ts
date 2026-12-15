import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/core/config.ts";

function withConfig(text: string, run: (home: string) => void): void {
  const home = mkdtempSync(join(tmpdir(), "devkit-config-"));
  try {
    mkdirSync(join(home, ".config/devkit"), { recursive: true });
    writeFileSync(join(home, ".config/devkit/config.toml"), text);
    run(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("config accepts absolute paths written in either platform's style", () => {
  // A config authored on Windows must load on any host and vice versa; the
  // path validator is lexical, it does not touch the filesystem.
  const cases = [
    ["/srv/devkit/devkit.db", "/srv/devkit/devkit.db"],
    ["C:/Users/dev/devkit.db", "C:/Users/dev/devkit.db"],
    ["C:\\Users\\dev\\devkit.db", "C:\\Users\\dev\\devkit.db"],
    ["\\\\server\\share\\devkit.db", "\\\\server\\share\\devkit.db"],
    ["~/devkit.db", "~/devkit.db"],
  ] as const;
  for (const [written, expected] of cases) {
    withConfig(`[storage]\ndb_path='${written}'\n`, (home) => {
      expect(loadConfig(home).storage?.db_path).toBe(expected);
    });
  }
});

test("config still rejects relative paths and unknown fields", () => {
  withConfig('[storage]\ndb_path="relative/devkit.db"\n', (home) => {
    expect(() => loadConfig(home)).toThrow("expected absolute path");
  });
  withConfig("[storage]\nunknown_field = 1\n", (home) => {
    expect(() => loadConfig(home)).toThrow("invalid config field");
  });
  withConfig("[nope]\nvalue = 1\n", (home) => {
    expect(() => loadConfig(home)).toThrow("invalid config group");
  });
});
