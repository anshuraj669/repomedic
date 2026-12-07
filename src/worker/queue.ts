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

/**
 * Turns due schedules into queued runs. Safe to call from several workers at once: due rows are
 * locked with SKIP LOCKED inside one transaction, so each due schedule produces at most one run.
 * A schedule whose repository already has a queued or running run is just moved forward.
 */
export async function enqueueDueSchedules(): Promise<string[]> {
  return sql.begin(async (tx) => {
    const due = await tx<
      { id: string; repo_url: string; owner: string; repo: string; branch: string | null; options: unknown; interval_hours: number }[]
    >`
      SELECT id, repo_url, owner, repo, branch, options, interval_hours FROM schedules
      WHERE enabled AND next_run_at <= now()
      ORDER BY next_run_at
      FOR UPDATE SKIP LOCKED
      LIMIT 20`;
    const created: string[] = [];
    for (const s of due) {
      const busy = await tx`
        SELECT 1 FROM runs WHERE owner = ${s.owner} AND repo = ${s.repo} AND status IN ('queued', 'running') LIMIT 1`;
      let runId: string | null = null;
      if (!busy.length) {
        const [row] = await tx<{ id: string }[]>`
          INSERT INTO runs (repo_url, owner, repo, branch, options, schedule_id)
          VALUES (${s.repo_url}, ${s.owner}, ${s.repo}, ${s.branch}, ${JSON.stringify(s.options)}::jsonb, ${s.id})
          RETURNING id`;
        runId = row.id;
        created.push(runId);
      }
      await tx`
        UPDATE schedules
        SET next_run_at = now() + make_interval(hours => ${s.interval_hours}),
            last_run_id = coalesce(${runId}::uuid, last_run_id)
        WHERE id = ${s.id}`;
    }
    return created;
  });
}
