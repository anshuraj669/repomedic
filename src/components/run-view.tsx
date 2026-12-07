"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Run, RunEvent, Task } from "@/lib/types-db";
import { StatusBadge } from "./status-badge";
import { BaselinePanel } from "./baseline-panel";
import { TaskCard } from "./task-card";
import { ActivityFeed } from "./activity-feed";
import { RunProgress } from "./run-progress";
import { formatDuration } from "@/lib/format";

type Json<T> = { [K in keyof T]: T[K] extends Date ? string : T[K] extends Date | null ? string | null : T[K] };
export type RunJson = Json<Run>;
export type TaskJson = Json<Task>;
export type EventJson = Json<RunEvent>;

const ACTIVE = new Set(["queued", "running"]);

export function RunView({ id }: { id: string }) {
  const [run, setRun] = useState<RunJson | null>(null);
  const [tasks, setTasks] = useState<TaskJson[]>([]);
  const [events, setEvents] = useState<EventJson[]>([]);
  const [notFound, setNotFound] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const lastEvent = useRef(0);

  const load = useCallback(async () => {
    const res = await fetch(`/api/runs/${id}`, { cache: "no-store" });
    if (res.status === 404) return setNotFound(true);
    if (!res.ok) return;
    const body = (await res.json()) as { run: RunJson; tasks: TaskJson[] };
    setRun(body.run);
    setTasks(body.tasks);
    const ev = await fetch(`/api/runs/${id}/events?after=${lastEvent.current}`, { cache: "no-store" });
    if (ev.ok) {
      const rows = (await ev.json()) as EventJson[];
      if (rows.length) {
        lastEvent.current = Math.max(lastEvent.current, rows[rows.length - 1].id);
        // Overlapping polls (or React's dev double-effects) can return the same rows twice.
        setEvents((prev) => {
          const last = prev.length ? prev[prev.length - 1].id : 0;
          return [...prev, ...rows.filter((r) => r.id > last)];
        });
      }
    }
    return body.run.status;
  }, [id]);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const status = await load().catch(() => undefined);
      if (alive && (!status || ACTIVE.has(status))) timer = setTimeout(tick, 2000);
    };
    tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [load]);

  const status = run?.status;
  const isActive = !!status && ACTIVE.has(status);

  // Tick a clock while the run is active so the elapsed time stays current.
  useEffect(() => {
    if (!isActive) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [isActive]);

  // Put the repo and state in the tab title, so a backgrounded tab shows progress.
  useEffect(() => {
    if (!run) return;
    const state = ACTIVE.has(run.status) ? run.phase : run.status;
    document.title = `${state} · ${run.owner}/${run.repo} · RepoMedic`;
  }, [run]);

  if (notFound)
    return (
      <div className="space-y-3 py-16 text-center">
        <p className="text-lg font-medium">Run not found</p>
        <p className="text-sm text-zinc-400">It may have been deleted, or the link is wrong.</p>
        <Link href="/" className="inline-block text-sm text-emerald-300 underline-offset-4 hover:underline">
          Start a new run
        </Link>
      </div>
    );
  if (!run) return <RunSkeleton />;

  const active = ACTIVE.has(run.status);
  const verified = tasks.filter((t) => t.status === "passed").length;
  const rejected = tasks.filter((t) => t.status === "failed").length;
  const prs = tasks.filter((t) => t.prUrl).length;
  const start = run.startedAt ?? run.createdAt;
  const end = run.finishedAt ? new Date(run.finishedAt).getTime() : active ? now : null;
  const elapsed = run.startedAt && end ? formatDuration(end - new Date(start).getTime()) : "–";
  const tokens = run.inputTokens + run.outputTokens;

  async function cancel() {
    if (!window.confirm("Cancel this run? The worker stops after its current step, and no further PRs are opened.")) return;
    setCancelling(true);
    await fetch(`/api/runs/${id}/cancel`, { method: "POST" }).catch(() => undefined);
    await load().catch(() => undefined);
    setCancelling(false);
  }

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <Link href="/" className="inline-flex items-center gap-1 text-sm text-zinc-400 hover:text-zinc-100">
          <span aria-hidden>←</span> All runs
        </Link>
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <h1 className="break-all font-mono text-2xl font-semibold">
              <a href={run.repoUrl} className="hover:text-emerald-300">
                {run.owner}/{run.repo}
              </a>
            </h1>
            <p className="text-sm text-zinc-400">
              {run.branch ? `branch ${run.branch}` : "default branch"}
              {run.baseSha && (
                <>
                  {" "}@ <span className="font-mono">{run.baseSha.slice(0, 7)}</span>
                </>
              )}
              {" · "}started <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString()}</time>
              {run.scheduleId && " by a schedule"}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <StatusBadge status={run.status} label={active ? run.phase : run.status} />
            {active && (
              <button
                onClick={cancel}
                disabled={cancelling}
                className="rounded-lg border border-zinc-700 px-3 py-1.5 text-sm hover:border-rose-400 hover:text-rose-200 disabled:opacity-60"
              >
                {cancelling ? "Cancelling…" : "Cancel run"}
              </button>
            )}
          </div>
        </header>
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3">
          <RunProgress
            status={run.status}
            phase={run.phase}
            hasBaseline={!!run.baseline}
            taskCount={tasks.length}
            startedBaseline={events.some((e) => e.agent === "verifier")}
          />
        </div>
      </div>

      {!active && tasks.length > 0 && (
        <Outcome status={run.status} verified={verified} rejected={rejected} total={tasks.length} prs={prs} openPrs={run.options.openPullRequests} elapsed={elapsed} cost={run.costUsd} />
      )}

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          label="Verified changes"
          value={tasks.length ? `${verified}/${tasks.length}` : "–"}
          hint={rejected ? `${rejected} rejected` : tasks.length ? "none rejected" : active ? "planning…" : undefined}
          tone={verified ? "good" : rejected ? "warn" : undefined}
        />
        <Stat label="Pull requests" value={String(prs)} hint={run.options.openPullRequests ? undefined : "PRs turned off"} />
        <Stat label={active ? "Elapsed" : "Duration"} value={elapsed} />
        <Stat label="Model spend" value={`$${run.costUsd.toFixed(2)}`} hint={`${(tokens / 1000).toFixed(0)}k tokens`} />
      </dl>

      {run.error && (
        <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-100">
          <p className="font-medium">{run.status === "cancelled" ? "Run cancelled" : "The run stopped with an error"}</p>
          <p className="mt-1 whitespace-pre-wrap text-rose-200/90">{run.error}</p>
        </div>
      )}

      <div className="grid gap-8 lg:grid-cols-[1fr_380px]">
        <div className="min-w-0 space-y-8">
          {run.baseline ? (
            <BaselinePanel baseline={run.baseline} />
          ) : (
            active && <Placeholder text="Measuring the baseline: build, tests, accessibility audit and docs drift…" busy />
          )}
          <section aria-labelledby="tasks-heading" className="space-y-4">
            <h2 id="tasks-heading" className="flex items-baseline gap-2 text-lg font-semibold">
              Tasks
              {tasks.length > 0 && <span className="text-sm font-normal text-zinc-400">{tasks.length}</span>}
            </h2>
            {tasks.length === 0 && (
              <Placeholder
                text={
                  active
                    ? "Planning starts after the baseline is measured."
                    : run.status === "succeeded"
                      ? "Nothing to fix: no tasks were needed."
                      : "No tasks: the run stopped before planning."
                }
                busy={active && !!run.baseline}
              />
            )}
            {tasks.map((t) => (
              <TaskCard key={t.id} task={t} events={events.filter((e) => e.taskId === t.id)} />
            ))}
          </section>
        </div>
        <ActivityFeed events={events} live={active} traceUrl={`/api/runs/${id}/trace`} />
      </div>
    </div>
  );
}

function Outcome(p: {
  status: string;
  verified: number;
  rejected: number;
  total: number;
  prs: number;
  openPrs: boolean;
  elapsed: string;
  cost: number;
}) {
  const good = p.status === "succeeded" && p.verified > 0;
  const parts = [
    `${p.verified} of ${p.total} change${p.total === 1 ? "" : "s"} verified`,
    p.rejected ? `${p.rejected} rejected (no PR opened)` : null,
    p.openPrs ? `${p.prs} pull request${p.prs === 1 ? "" : "s"} opened` : null,
    `${p.elapsed}`,
    `$${p.cost.toFixed(2)} model spend`,
  ].filter(Boolean);
  return (
    <div
      role="status"
      className={`flex items-start gap-3 rounded-xl border px-4 py-3 text-sm ${good ? "border-emerald-400/30 bg-emerald-400/5" : "border-zinc-700 bg-zinc-900/60"}`}
    >
      <span aria-hidden className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full text-xs font-bold ${good ? "bg-emerald-400 text-zinc-950" : "bg-zinc-700 text-zinc-200"}`}>
        {good ? "✓" : "!"}
      </span>
      <p className="text-zinc-200">
        <span className="font-medium">{good ? "Run complete." : p.status === "cancelled" ? "Run cancelled." : "Run finished."}</span>{" "}
        {parts.join(" · ")}
      </p>
    </div>
  );
}

function RunSkeleton() {
  return (
    <div className="space-y-8" role="status" aria-label="Loading run">
      <div className="h-4 w-20 animate-pulse rounded bg-zinc-800" />
      <div className="h-8 w-80 max-w-full animate-pulse rounded bg-zinc-800" />
      <div className="h-12 animate-pulse rounded-xl bg-zinc-900" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-20 animate-pulse rounded-xl bg-zinc-900" />
        ))}
      </div>
      <span className="sr-only">Loading run…</span>
    </div>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "good" | "warn" }) {
  const color = tone === "good" ? "text-emerald-300" : tone === "warn" ? "text-amber-300" : "text-zinc-100";
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 px-4 py-3">
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd className={`mt-1 font-mono text-xl tabular-nums ${color}`}>{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-zinc-500">{hint}</dd>}
    </div>
  );
}

function Placeholder({ text, busy }: { text: string; busy?: boolean }) {
  return (
    <p className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-800 px-4 py-6 text-center text-sm text-zinc-400">
      {busy && <span aria-hidden className="h-3 w-3 animate-spin rounded-full border-2 border-zinc-600 border-t-sky-400" />}
      {text}
    </p>
  );
}
