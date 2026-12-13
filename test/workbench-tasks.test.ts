import { expect, test } from "bun:test";
import { TaskManager } from "../src/workbench/tasks.ts";

test("TaskManager runs concurrent tasks, tracks progress, and finishes cleanly", async () => {
  const tm = new TaskManager();
  const events: string[] = [];
  tm.subscribe((t, ev) => events.push(`${t.id}:${ev}:${t.state}`));

  const t1 = tm.start("/doctor", ["doctor"], async ({ progress }) => {
    progress("\r\x1b[2K扫描中 1/2");
    await Bun.sleep(20);
    return { code: 0, stdout: "ok-1\n", stderr: "" };
  });
  const t2 = tm.start("/status", ["status"], async () => {
    await Bun.sleep(10);
    return { code: 0, stdout: "ok-2\n", stderr: "" };
  });

  expect(tm.running().length).toBe(2);
  await Bun.sleep(60);

  expect(tm.running().length).toBe(0);
  expect(t1.state).toBe("done");
  expect(t1.stdout).toBe("ok-1\n");
  expect(t1.progress).toBe("扫描中 1/2");
  expect(t2.state).toBe("done");
  expect(events).toContain("t1:progress:running");
  expect(events).toContain("t1:finish:done");
});

test("TaskManager cancels running task via AbortSignal", async () => {
  const tm = new TaskManager();
  let aborted = false;
  const t = tm.start("/skills scan", ["skills", "scan"], ({ signal }) => {
    return new Promise((resolve) => {
      signal.addEventListener("abort", () => {
        aborted = true;
        resolve({ code: 130, stdout: "", stderr: "cancelled\n" });
      });
    });
  });

  expect(tm.running().length).toBe(1);
  const cancelled = tm.cancel();
  expect(cancelled?.id).toBe(t.id);
  await Bun.sleep(20);

  expect(aborted).toBe(true);
  expect(t.state).toBe("cancelled");
  expect(tm.running().length).toBe(0);
});
