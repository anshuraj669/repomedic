import os from "node:os";
import { sql } from "@/lib/db";

export const WORKER_ID = `${os.hostname()}:${process.pid}`;

/**
 * Claims the oldest queued run. FOR UPDATE SKIP LOCKED lets several workers
 * poll the same table without ever picking the same run twice.
 */
export async function claimNextRun(): Promise<string | null> {
  const rows = await sql<{ id: string }[]>`
    UPDATE runs SET status = 'running', phase = 'starting', locked_by = ${WORKER_ID},
                    started_at = now(), heartbeat_at = now()
    WHERE id = (
      SELECT id FROM runs WHERE status = 'queued'
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id`;
  return rows[0]?.id ?? null;
}

export async function heartbeat(runId: string) {
  await sql`UPDATE runs SET heartbeat_at = now() WHERE id = ${runId} AND status = 'running'`;
}

/**
 * Runs whose worker stopped sending heartbeats (crash, redeploy) are marked
 * failed rather than silently left "running" forever.
 */
export async function reapStaleRuns(staleAfterSeconds = 180): Promise<number> {
  const rows = await sql`
    UPDATE runs SET status = 'failed', phase = 'failed', finished_at = now(),
                    error = 'The worker processing this run stopped responding (restart or crash). Start a new run.'
    WHERE status = 'running' AND heartbeat_at < now() - make_interval(secs => ${staleAfterSeconds})
    RETURNING id`;
  return rows.length;
}
