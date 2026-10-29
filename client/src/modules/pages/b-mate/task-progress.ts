import { useEffect, useRef, useState } from "react";
import { httpClient } from "../../../core/api/httpClient";

/** A B Mate background task as the server reports it (GET bmate/tasks/:id). */
export interface BmateTask {
  id: number;
  title: string | null;
  status: "planned" | "running" | "waiting" | "done" | "failed" | "cancelled";
  steps_total: number;
  steps_done: number;
  error: string | null;
  summary?: string | null;
  created_at: number;
  finished_at: number | null;
}

/** How often a task still moving is asked about; slower after errors, never faster. */
export const POLL_MS = 3000;
export const POLL_MAX_MS = 30000;

/** Waiting for a card is not finished, but it only moves when the admin decides the card. */
export const isFinished = (s: BmateTask["status"]) => s === "done" || s === "failed" || s === "cancelled";
export const isMoving = (s: BmateTask["status"]) => s === "planned" || s === "running";

/** Delay before the next poll: 3 s, doubled after each failed poll, at most 30 s. */
export const nextPollDelay = (failures: number) => Math.min(POLL_MAX_MS, POLL_MS * 2 ** Math.max(0, failures));

/** One plain line for the progress card. Never claims more than the server said. */
export function progressLine(t: BmateTask): string {
  const steps = t.steps_total ? ` (${Math.min(t.steps_done, t.steps_total)} of ${t.steps_total} steps)` : "";
  switch (t.status) {
    case "planned": return `Queued${steps}`;
    case "running": return `Working${steps}`;
    case "waiting": return `Waiting for you to confirm or cancel a change card${steps}`;
    case "done": return "Finished. The result is in this chat.";
    case "failed": return `Stopped: ${t.error || "something went wrong"}`;
    case "cancelled": return t.error || "Cancelled.";
  }
}

/**
 * Keeps the chat's tasks up to date. Polls each planned/running task (one request at a time per
 * task, backing off on errors) and stops when it is finished, waiting, or the component goes
 * away. When a task it watched finishes, `onFinished` runs once (the page reloads the chat so
 * the result message shows). The server's rows stay authoritative: this only reads them.
 */
export function useTaskPolling(initial: BmateTask[], onFinished: (t: BmateTask) => void): BmateTask[] {
  const [tasks, setTasks] = useState<BmateTask[]>(initial);
  const reported = useRef(new Set<number>());
  const finishedCb = useRef(onFinished);
  finishedCb.current = onFinished;

  useEffect(() => { setTasks(initial); }, [initial]);

  const movingIds = tasks.filter((t) => isMoving(t.status)).map((t) => t.id).join(",");

  useEffect(() => {
    if (!movingIds) return;
    let stopped = false;
    const timers = new Map<number, ReturnType<typeof setTimeout>>();

    const poll = (id: number, failures: number) => {
      timers.set(id, setTimeout(async () => {
        if (stopped) return;
        let res: any;
        try { res = await httpClient.get<any>(`bmate/tasks/${id}`, {}, true); } catch { res = null; }
        if (stopped) return;
        const task: BmateTask | undefined = res?.status ? (res.data as any)?.data : undefined;
        if (!task) { poll(id, failures + 1); return; }
        setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...task } : t)));
        if (isMoving(task.status)) { poll(id, 0); return; }
        if (isFinished(task.status) && !reported.current.has(id)) {
          reported.current.add(id);
          finishedCb.current(task);
        }
      }, nextPollDelay(failures)));
    };

    for (const id of movingIds.split(",").map(Number)) poll(id, 0);
    return () => { stopped = true; timers.forEach(clearTimeout); };
  }, [movingIds]);

  return tasks;
}
