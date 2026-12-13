import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Node } from "../src/cli/registry.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { assertSafeWritePath, authorize, type MutationDescriptor } from "../src/core/policy.ts";
import { UsageError } from "../src/core/result.ts";
import { stripAnsi } from "../src/ui/theme.ts";
import { formatConfirmationPreview } from "../src/workbench/confirm.ts";

function collectLeafSpecs(node: Node): Array<NonNullable<Node["spec"]>> {
  const out: Array<NonNullable<Node["spec"]>> = [];
  if (node.spec) out.push(node.spec);
  for (const child of node.children.values()) out.push(...collectLeafSpecs(child));
  return out;
}

test("every mutating command in Registry declares requiresYes, --yes option, and describeMutation", () => {
  const reg = buildRegistry();
  const mutating = collectLeafSpecs(reg.root).filter((s) => s.mutates);
  expect(mutating.length).toBeGreaterThanOrEqual(4);
  for (const spec of mutating) {
    const name = spec.path.join(" ");
    expect(spec.requiresYes, `${name} must declare requiresYes: true`).toBe(true);
    expect(
      (spec.options ?? []).some((o) => o.flags.includes("--yes")),
      `${name} must declare --yes option`,
    ).toBe(true);
    expect(typeof spec.describeMutation, `${name} must declare describeMutation()`).toBe(
      "function",
    );
  }
});

test("assertSafeWritePath blocks OS roots, $HOME, credential vaults, and symlink escapes", () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "devkit-policy-home-"));
  try {
    mkdirSync(join(fakeHome, ".ssh"), { recursive: true });
    mkdirSync(join(fakeHome, "Projects", "demo"), { recursive: true });
    // Symlink inside Projects pointing back into ~/.ssh
    const sneakyLink = join(fakeHome, "Projects", "demo", "escape");
    symlinkSync(join(fakeHome, ".ssh"), sneakyLink);

    for (const bad of [
      "/",
      fakeHome,
      join(fakeHome, ".ssh"),
      join(fakeHome, ".ssh", "authorized_keys"),
      join(fakeHome, ".aws", "credentials"),
      join(fakeHome, ".gnupg", "secring.gpg"),
      join(fakeHome, ".kube", "config"),
      join(fakeHome, "Library", "Keychains", "login.keychain-db"),
      join(sneakyLink, "id_ed25519"),
      ...(process.platform !== "win32" ? ["/System/Library", "/etc/hosts", "/usr/bin/devctl"] : []),
    ]) {
      expect(() => assertSafeWritePath(bad, { home: fakeHome }), `should block ${bad}`).toThrow(
        UsageError,
      );
    }

    // Normal paths under user workspace are allowed
    const good = join(fakeHome, "Projects", "demo", "report.md");
    expect(assertSafeWritePath(good, { home: fakeHome })).toContain("report.md");

    // allowedRoots containment check
    expect(() =>
      assertSafeWritePath(join(fakeHome, "other.txt"), {
        home: fakeHome,
        allowedRoots: [join(fakeHome, "Projects")],
      }),
    ).toThrow(UsageError);
    expect(
      assertSafeWritePath(good, {
        home: fakeHome,
        allowedRoots: [join(fakeHome, "Projects")],
      }),
    ).toContain("report.md");
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("authorize fails closed, validates targets before confirm, and sanitizes descriptor", async () => {
  // Missing requiresYes on a mutating spec is rejected
  await expect(authorize({ yes: true }, undefined, { mutates: true })).rejects.toThrow(UsageError);

  // Missing --yes is rejected without invoking confirm
  let called = 0;
  await expect(
    authorize(
      { yes: false },
      () => {
        called++;
        return true;
      },
      { mutates: true, requiresYes: true },
    ),
  ).rejects.toThrow(UsageError);
  expect(called).toBe(0);

  // Forbidden target fails BEFORE confirm is invoked
  await expect(
    authorize(
      { yes: true },
      () => {
        called++;
        return true;
      },
      {
        mutates: true,
        requiresYes: true,
        describeMutation: () => ({
          summary: "bad write",
          risk: "high",
          targets: ["~/.ssh/id_rsa"],
        }),
      },
    ),
  ).rejects.toThrow(UsageError);
  expect(called).toBe(0);

  // Valid target passes sanitized descriptor to confirm & strips control chars / secrets
  let seen: MutationDescriptor | undefined;
  const approved = await authorize(
    { yes: true },
    (_op, desc) => {
      called++;
      seen = desc;
      return true;
    },
    {
      mutates: true,
      requiresYes: true,
      describeMutation: () => ({
        summary: "写入配置\x1b[31m Bearer abcdefghijklmnop1234",
        risk: "low",
        targets: [join(tmpdir(), "devkit-safe-target.toml")],
        backup: join(tmpdir(), "devkit-safe-backup.toml"),
        rollback: "可从备份恢复",
      }),
    },
  );
  expect(called).toBe(1);
  expect(seen?.summary).not.toContain("\x1b");
  expect(seen?.summary).not.toContain("abcdefghijklmnop1234");
  expect(seen?.summary).toContain("Bearer [REDACTED]");
  expect(approved?.risk).toBe("low");

  const card = stripAnsi(formatConfirmationPreview(seen!.summary, seen));
  expect(card).toContain("低风险变更");
  expect(card).toContain("目标");
  expect(card).toContain("备份");
  expect(card).toContain("回滚");
});
