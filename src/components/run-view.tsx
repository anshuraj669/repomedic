"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Run, RunEvent, Task } from "@/lib/types-db";
import { StatusBadge } from "./status-badge";
import { BaselinePanel } from "./baseline-panel";
import { TaskCard } from "./task-card";
import { ActivityFeed } from "./activity-feed";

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

  if (notFound) return <p className="text-zinc-400">Run not found.</p>;
  if (!run) return <p className="text-zinc-400" role="status">Loading run…</p>;

  const active = ACTIVE.has(run.status);
  const verified = tasks.filter((t) => t.status === "passed").length;
  const prs = tasks.filter((t) => t.prUrl).length;

  async function cancel() {
    await fetch(`/api/runs/${id}/cancel`, { method: "POST" });
    load();
  }

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-mono text-2xl font-semibold">
            <a href={run.repoUrl} className="hover:text-emerald-300">{run.owner}/{run.repo}</a>
          </h1>
          <p className="text-sm text-zinc-400">
            {run.branch ? `branch ${run.branch}` : "default branch"}
            {run.baseSha && <> @ <span className="font-mono">{run.baseSha.slice(0, 7)}</span></>}
            {" · "}started {new Date(run.createdAt).toLocaleString()}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <StatusBadge status={run.status} label={active ? run.phase : run.status} />
          {active && (
            <button onClick={cancel} className="rounded-lg border border-zinc-700 px-3 py-1.5 text-sm hover:border-rose-400 hover:text-rose-200">
              Cancel
            </button>
          )}
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Tasks verified" value={`${verified}/${tasks.length || "–"}`} />
        <Stat label="Pull requests" value={String(prs)} />
        <Stat label="Model tokens" value={`${((run.inputTokens + run.outputTokens) / 1000).toFixed(0)}k`} />
        <Stat label="Model spend" value={`$${run.costUsd.toFixed(2)}`} />
      </dl>

      {run.error && (
        <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-100 whitespace-pre-wrap">
          {run.error}
        </p>
      )}

      <div className="grid gap-8 lg:grid-cols-[1fr_380px]">
        <div className="space-y-8 min-w-0">
          {run.baseline ? <BaselinePanel baseline={run.baseline} /> : active && <Placeholder text="Measuring the baseline…" />}
          <section aria-labelledby="tasks-heading" className="space-y-4">
            <h2 id="tasks-heading" className="text-lg font-semibold">Tasks</h2>
            {tasks.length === 0 && (
              <Placeholder text={active ? "Planning starts after the baseline is measured." : "No tasks were needed."} />
            )}
            {tasks.map((t) => (
              <TaskCard key={t.id} task={t} />
            ))}
          </section>
        </div>
        <ActivityFeed events={events} live={active} />
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 px-4 py-3">
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd className="mt-1 font-mono text-xl">{value}</dd>
    </div>
  );
}

function Placeholder({ text }: { text: string }) {
  return <p className="rounded-xl border border-dashed border-zinc-800 px-4 py-6 text-center text-sm text-zinc-400">{text}</p>;
}
