import { expect, test } from "bun:test";
import {
  pyBasename,
  pyIsAbsolute,
  pyIsUnder,
  pyJoin,
  pyNormPath,
  pyParts,
  pyRelative,
} from "../src/modules/skills/pyutil.ts";

test("posix path semantics are unchanged", () => {
  expect(pyNormPath("/a//b/./c")).toBe("/a/b/c");
  expect(pyNormPath("/")).toBe("/");
  expect(pyNormPath("")).toBe(".");
  expect(pyIsAbsolute("/a")).toBe(true);
  expect(pyJoin("/a", "b")).toBe("/a/b");
  expect(pyJoin("/a", "/b")).toBe("/b");
  expect(pyIsUnder("/a/b", "/a")).toBe(true);
  expect(pyIsUnder("/ab", "/a")).toBe(false);
  expect(pyRelative("/a/b", "/a")).toBe("b");
  expect(pyParts("/a/b")).toEqual(["/", "a", "b"]);
});

test("windows-style input is normalised to one separator with the drive intact", () => {
  expect(pyNormPath("C:\\Users\\me\\skills\\alpha")).toBe("C:/Users/me/skills/alpha");
  expect(pyNormPath("C:\\Users\\me\\..\\x")).toBe("C:/Users/me/../x");
  expect(pyNormPath("C:\\")).toBe("C:/");
  expect(pyIsAbsolute("C:\\x")).toBe(true);
  expect(pyIsAbsolute("skills\\x")).toBe(false);
  expect(pyJoin("C:\\Users\\me", "skills")).toBe("C:/Users/me/skills");
  expect(pyIsUnder("C:/Users/me/skills/a", "C:\\Users\\me")).toBe(true);
  expect(pyIsUnder("C:/Users/me2", "C:\\Users\\me")).toBe(false);
  expect(pyRelative("C:/Users/me/skills/a", "C:\\Users\\me")).toBe("skills/a");
  expect(pyParts("C:\\Users\\me")).toEqual(["C:", "Users", "me"]);
  expect(pyBasename("C:\\Users\\me\\SKILL.md")).toBe("SKILL.md");
});

test("a backslash is a literal file-name character on posix", () => {
  // On Windows `\` is the separator, so this guarantee is POSIX-only.
  if (process.platform === "win32") return;
  expect(pyNormPath("/a\\b")).toBe("/a\\b");
  expect(pyBasename("/a\\b/c")).toBe("c");
});
