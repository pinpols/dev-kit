import { expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { createCombinedAbortSignal } from "../src/core/abort.ts";
import { CircularBuffer, TailByteBuffer } from "../src/core/buffer.ts";
import { cleanupCount, registerCleanup, runCleanups } from "../src/core/cleanup.ts";
import { printable } from "../src/core/result.ts";
import { run } from "../src/core/runner.ts";
import { check } from "../src/core/status.ts";
import { showChecks } from "../src/ui/console.ts";
import { fileLink } from "../src/ui/theme.ts";

test("cleanupRegistry registers, unregisters, and runs all cleanups isolating errors", async () => {
  const ran: string[] = [];
  const offA = registerCleanup(() => {
    ran.push("a");
  });
  registerCleanup(() => {
    ran.push("b");
    throw new Error("boom");
  });
  registerCleanup(async () => {
    await Bun.sleep(5);
    ran.push("c");
  });
  offA();
  expect(cleanupCount()).toBeGreaterThanOrEqual(2);
  await runCleanups();
  expect(ran).toContain("b");
  expect(ran).toContain("c");
  expect(ran).not.toContain("a");
  expect(cleanupCount()).toBe(0);
});

test("createCombinedAbortSignal aborts on parent signal or timeout and cleans up", async () => {
  const parent = new AbortController();
  const c1 = createCombinedAbortSignal(parent.signal, { timeoutMs: 5000 });
  expect(c1.signal.aborted).toBe(false);
  parent.abort();
  expect(c1.signal.aborted).toBe(true);
  expect(c1.isTimedOut()).toBe(false);
  c1.cleanup();

  const c2 = createCombinedAbortSignal(undefined, { timeoutMs: 25 });
  await Bun.sleep(60);
  expect(c2.signal.aborted).toBe(true);
  expect(c2.isTimedOut()).toBe(true);
  c2.cleanup();
});

test("CircularBuffer and TailByteBuffer preserve the latest items / tail bytes on overflow", () => {
  const ring = new CircularBuffer<number>(3);
  for (const n of [1, 2, 3, 4, 5]) ring.push(n);
  expect(ring.size).toBe(3);
  expect(ring.toArray()).toEqual([3, 4, 5]);

  const tail = new TailByteBuffer(10);
  tail.push(Buffer.from("0123456"));
  tail.push(Buffer.from("789ABCDEF"));
  expect(tail.truncated).toBe(true);
  expect(tail.toBuffer().toString("utf8")).toBe("6789ABCDEF");
});

test("runner preserves stderr tail when capped", async () => {
  const res = await run(
    [process.execPath, "-e", "process.stderr.write('HEAD_NOISE_0123456789_FINAL_ERROR')"],
    { maxOutput: 11 },
  );
  expect(res.truncated).toBe(true);
  expect(res.stderr).toBe("FINAL_ERROR");
});

test("fileLink emits OSC 8 sequence preserved by printable()", () => {
  const target = "/tmp/demo/index.html";
  const linked = fileLink(target, "~/demo/index.html", { force: true });
  expect(linked).toContain(`\x1b]8;;${pathToFileURL(target).href}\x07`);
  expect(printable(linked)).toBe(linked);
});

test("showChecks renders remediation hint for WARN/ERROR items in non-plain mode", () => {
  const out = showChecks([check("uv", "WARN", "missing", "brew install uv")], false);
  expect(out).toContain("建议: brew install uv");
});
