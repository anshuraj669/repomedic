import { executeRun } from "@/agents/orchestrator";
import { env } from "@/lib/env";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db, sql } from "@/lib/db";
import { closeBrowser } from "@/verify/a11y";
import { claimNextRun, enqueueDueSchedules, heartbeat, reapStaleRuns, WORKER_ID } from "./queue";

const POLL_MS = 2000;
let stopping = false;
const active = new Set<string>();

async function loop(slot: number) {
  while (!stopping) {
    let runId: string | null = null;
    try {
      runId = await claimNextRun();
    } catch (err) {
      console.error(`[worker ${slot}] claim failed`, err);
    }
    if (!runId) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      continue;
    }
    active.add(runId);
    const beat = setInterval(() => heartbeat(runId!).catch(() => {}), 30_000);
    console.log(`[worker ${slot}] running ${runId}`);
    try {
      await executeRun(runId);
    } catch (err) {
      console.error(`[worker ${slot}] run ${runId} crashed`, err);
    } finally {
      clearInterval(beat);
      active.delete(runId);
    }
  }
}

async function main() {
  const { WORKER_CONCURRENCY } = env();
  if (!process.env.ANTHROPIC_API_KEY) console.warn("ANTHROPIC_API_KEY is not set; model calls will fail.");
  if (!process.env.GITHUB_TOKEN) console.warn("GITHUB_TOKEN is not set; only public repos can be read and no PRs can be opened.");
  await migrate(db, { migrationsFolder: process.env.MIGRATIONS_DIR ?? "drizzle" });
  const reaped = await reapStaleRuns();
  if (reaped) console.log(`marked ${reaped} stale run(s) as failed`);
  setInterval(() => reapStaleRuns().catch(() => {}), 60_000).unref();
  const tickSchedules = () =>
    enqueueDueSchedules()
      .then((ids) => ids.length && console.log(`queued ${ids.length} scheduled run(s)`))
      .catch((err) => console.error("schedule tick failed", err));
  void tickSchedules();
  setInterval(tickSchedules, 60_000).unref();
  console.log(`RepoMedic worker ${WORKER_ID} started with ${WORKER_CONCURRENCY} slot(s)`);
  await Promise.all(Array.from({ length: WORKER_CONCURRENCY }, (_, i) => loop(i)));
}

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: finishing ${active.size} active run(s) is not possible on shutdown; they will be reaped.`);
  await closeBrowser().catch(() => {});
  await sql.end({ timeout: 5 }).catch(() => {});
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
