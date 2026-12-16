import { expect, test } from "bun:test";
import { normalizeGolden } from "../scripts/golden-cases.ts";
import {
  currentPlatform,
  dirSymlinkType,
  isAbsolutePath,
  killTreeCommand,
  nullDevice,
  openCommand,
  pathDelimiter,
} from "../src/core/platform.ts";

test("platform helpers return accurate values for darwin, linux, and win32", () => {
  expect(currentPlatform("darwin")).toBe("darwin");
  expect(currentPlatform("win32")).toBe("win32");
  expect(currentPlatform("linux")).toBe("linux");

  expect(nullDevice("darwin")).toBe("/dev/null");
  expect(nullDevice("linux")).toBe("/dev/null");
  expect(nullDevice("win32")).toBe("NUL");

  expect(pathDelimiter("darwin")).toBe(":");
  expect(pathDelimiter("win32")).toBe(";");

  expect(dirSymlinkType("darwin")).toBe("dir");
  expect(dirSymlinkType("linux")).toBe("dir");
  expect(dirSymlinkType("win32")).toBe("junction");

  expect(openCommand("/tmp/r.html", "darwin")).toEqual(["open", "/tmp/r.html"]);
  expect(openCommand("/tmp/r.html", "linux")).toEqual(["xdg-open", "/tmp/r.html"]);
  expect(openCommand("C:\\r.html", "win32")).toEqual(["cmd", "/c", "start", "", "C:\\r.html"]);

  expect(killTreeCommand(1234, "darwin")).toBeNull();
  expect(killTreeCommand(1234, "linux")).toBeNull();
  expect(killTreeCommand(1234, "win32")).toEqual(["taskkill", "/PID", "1234", "/T", "/F"]);

  expect(isAbsolutePath("/tmp/a")).toBe(true);
  expect(isAbsolutePath("C:\\Users\\a")).toBe(true);
  expect(isAbsolutePath("C:/Users/a")).toBe(true);
  expect(isAbsolutePath("\\\\server\\share")).toBe(true);
  expect(isAbsolutePath("relative/path")).toBe(false);
});

test("normalizeGolden handles Windows raw, JSON-escaped, and CRLF outputs", () => {
  const winHome = "C:\\Users\\runner\\AppData\\Local\\Temp\\devkit-golden-abc";
  const raw = `{"backup": "${winHome.replaceAll("\\", "\\\\")}\\\\backups\\\\d.db-20261216-120000-dead.db"}\r\n`;
  expect(normalizeGolden(raw, winHome)).toBe('{"backup": "<HOME>/backups/d.db-<STAMP>.db"}\n');
  const plain = `${winHome}\\rep\\devkit-skills-20261216-120000-abcd\\index.html\r\n`;
  expect(normalizeGolden(plain, winHome)).toBe("<HOME>/rep/devkit-skills-<STAMP>/index.html\n");
  const mixed = `["${winHome.replaceAll("\\", "\\\\")}/rep\\\\devkit-skills-20261216-120000-abcd\\\\index.html"]\r\n`;
  expect(normalizeGolden(mixed, winHome)).toBe('["<HOME>/rep/devkit-skills-<STAMP>/index.html"]\n');
});
