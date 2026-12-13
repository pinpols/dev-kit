import { expect, test } from "bun:test";
import {
  currentPlatform,
  dirSymlinkType,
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
});
