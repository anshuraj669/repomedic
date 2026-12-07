"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { StatusBadge } from "./status-badge";
import { timeAgo } from "@/lib/format";

interface RunRow {
  id: string;
  owner: string;
  repo: string;
  status: string;
  phase: string;
  costUsd: number;
  createdAt: string;
  scheduled?: boolean;
  passed: number;
  total: number;
}

export function RecentRuns() {
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("/api/runs")
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((rows) => alive && setRuns(rows))
        .catch(() => alive && setError(true));
    load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  return (
    <section aria-labelledby="recent-heading" className="space-y-4">
      <div className="flex items-baseline justify-between">
        <h2 id="recent-heading" className="text-lg font-semibold">Recent runs</h2>
        {runs && runs.length > 0 && <span className="text-xs text-zinc-500">Updates every 5 seconds</span>}
      </div>
      {error && !runs && (
        <p className="rounded-xl border border-dashed border-zinc-800 px-4 py-6 text-center text-sm text-zinc-400">
          Could not load runs. Is the database reachable?
        </p>
      )}
      {!runs && !error && (
        <ul className="divide-y divide-zinc-800 overflow-hidden rounded-xl border border-zinc-800" aria-hidden>
          {[0, 1, 2].map((i) => (
            <li key={i} className="space-y-2 px-4 py-3">
              <div className="h-4 w-56 animate-pulse rounded bg-zinc-800" />
              <div className="h-3 w-40 animate-pulse rounded bg-zinc-900" />
            </li>
          ))}
        </ul>
      )}
      {runs && runs.length === 0 && (
        <p className="rounded-xl border border-dashed border-zinc-800 px-4 py-6 text-center text-sm text-zinc-400">
          No runs yet. Start one above and it will show up here.
        </p>
      )}
      {runs && runs.length > 0 && (
        <ul className="divide-y divide-zinc-800 overflow-hidden rounded-xl border border-zinc-800">
          {runs.map((r) => (
            <li key={r.id}>
              <Link href={`/runs/${r.id}`} className="group flex items-center justify-between gap-4 px-4 py-3 hover:bg-zinc-900">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-sm group-hover:text-emerald-300">
                    {r.owner}/{r.repo}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
                    <time dateTime={r.createdAt} title={new Date(r.createdAt).toLocaleString()}>
                      {timeAgo(r.createdAt)}
                    </time>
                    <span aria-hidden>·</span>
                    {r.total > 0 ? (
                      <span className="inline-flex items-center gap-2">
                        <span aria-hidden className="flex h-1.5 w-16 overflow-hidden rounded-full bg-zinc-800">
                          <span className="bg-emerald-400" style={{ width: `${(r.passed / r.total) * 100}%` }} />
                        </span>
                        {r.passed}/{r.total} verified
                      </span>
                    ) : (
                      <span>no tasks</span>
                    )}
                    <span aria-hidden>·</span>
                    <span>${r.costUsd.toFixed(2)}</span>
                    {r.scheduled && (
                      <span className="rounded border border-zinc-700 px-1.5 text-[10px] uppercase tracking-wide text-zinc-400">scheduled</span>
                    )}
                  </span>
                </span>
                <StatusBadge status={r.status} label={r.status === "running" ? r.phase : undefined} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
