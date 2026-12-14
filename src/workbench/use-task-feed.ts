/**
 * React binding for the in-memory TaskManager.
 *
 * Keeps the running-task snapshot and the finish callback out of the large
 * workbench component so input handling and task lifecycle can change
 * independently. The callback is read through a ref, so callers do not have to
 * memoize it and the subscription survives re-renders.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { TaskManager, TaskRecord } from "./tasks.ts";

export interface TaskFeedOptions {
  manager: TaskManager;
  onFinish: (task: TaskRecord) => void;
}

export interface TaskFeed {
  runningTasks: TaskRecord[];
  /** Re-read the manager snapshot after starting a task outside the listener. */
  refresh: () => void;
}

export function useTaskFeed({ manager, onFinish }: TaskFeedOptions): TaskFeed {
  const [runningTasks, setRunningTasks] = useState<TaskRecord[]>([]);
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  const refresh = useCallback(() => {
    setRunningTasks([...manager.running()]);
  }, [manager]);

  useEffect(() => {
    const unsub = manager.subscribe((task, event) => {
      setRunningTasks([...manager.running()]);
      if (event === "finish") onFinishRef.current(task);
    });
    return () => {
      unsub();
      manager.cancelAll();
    };
  }, [manager]);

  return { runningTasks, refresh };
}
