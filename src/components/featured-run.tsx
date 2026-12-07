import Link from "next/link";
import { asc, desc, eq, sql as dsql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { formatDuration } from "@/lib/format";

/** Picks the pinned run, or else the recent successful run with the most verified changes. */
async function pickRun() {
  const pinned = process.env.FEATURED_RUN_ID;
  const passed = dsql<number>`(SELECT count(*)::int FROM tasks t WHERE t.run_id = runs.id AND t.status = 'passed')`;
  const q = db.select({ run: schema.runs, passed }).from(schema.runs);
  const [row] = pinned
    ? await q.where(eq(schema.runs.id, pinned)).limit(1)
    : await q
        .where(eq(schema.runs.status, "succeeded"))
        .orderBy(desc(passed), desc(schema.runs.createdAt))
        .limit(1);
  if (!row || row.passed === 0) return null;
  const tasks = await db
    .select({ title: schema.tasks.title, status: schema.tasks.status, kind: schema.tasks.kind, attempts: schema.tasks.attempts })
    .from(schema.tasks)
    .where(eq(schema.tasks.runId, row.run.id))
    .orderBy(asc(schema.tasks.position));
  return { run: row.run, tasks };
}

/** A complete run judges and visitors can open instantly, without starting (and paying for) a new one. */
export async function FeaturedRun() {
  const picked = await pickRun().catch(() => null);
  if (!picked) return null;
  const { run, tasks } = picked;
  const verified = tasks.filter((t) => t.status === "passed").length;
  const rejected = tasks.filter((t) => t.status === "failed").length;
  const repaired = tasks.filter((t) => t.status === "passed" && t.attempts > 1).length;
  const duration =
    run.startedAt && run.finishedAt ? formatDuration(new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) : null;

  return (
    <section aria-labelledby="featured-heading" className="rounded-2xl border border-emerald-400/25 bg-gradient-to-br from-emerald-400/[0.07] to-transparent p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium uppercase tracking-wide text-emerald-300">See a complete run</p>
          <h2 id="featured-heading" className="font-mono text-lg font-semibold">
            {run.owner}/{run.repo}
          </h2>
          <p className="text-sm text-zinc-300">
            {verified} of {tasks.length} changes verified
            {rejected ? ` · ${rejected} rejected` : ""}
            {repaired ? ` · ${repaired} repaired after a rejected attempt` : ""}
            {duration ? ` · ${duration}` : ""} · ${run.costUsd.toFixed(2)} model spend
          </p>
        </div>
        <Link
          href={`/runs/${run.id}`}
          className="rounded-lg bg-emerald-400 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-300"
        >
          Open the full run <span aria-hidden>→</span>
        </Link>
      </div>
      <ul className="mt-4 grid gap-2 sm:grid-cols-2">
        {tasks.map((t, i) => (
          <li key={i} className="flex items-start gap-2 text-sm">
            <span
              aria-hidden
              className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full text-[10px] font-bold ${
                t.status === "passed" ? "bg-emerald-400 text-zinc-950" : "bg-rose-400/20 text-rose-300"
              }`}
            >
              {t.status === "passed" ? "✓" : "✕"}
            </span>
            <span className="text-zinc-300">
              <span className="sr-only">{t.status === "passed" ? "Verified: " : "Rejected: "}</span>
              {t.title}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
