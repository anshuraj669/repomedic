import { db, schema } from "@/lib/db";
import { redact } from "@/lib/github";

export type Level = "info" | "warn" | "error" | "success";

/** Append-only run log; the UI streams it live. */
export async function logEvent(
  runId: string,
  agent: string,
  message: string,
  opts: { level?: Level; taskId?: string | null; data?: unknown } = {},
) {
  const safe = redact(message).slice(0, 4000);
  await db.insert(schema.events).values({
    runId,
    taskId: opts.taskId ?? null,
    agent,
    level: opts.level ?? "info",
    message: safe,
    data: opts.data === undefined ? null : (opts.data as object),
  });
  if (process.env.REPOMEDIC_LOG_STDOUT !== "0") {
    console.log(`[${runId.slice(0, 8)}] ${agent}: ${safe}`);
  }
}
